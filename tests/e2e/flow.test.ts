/**
 * E2E Integration Tests — Full Order Flow
 *
 * Prerequisites: `docker compose up -d` must be running.
 * All requests go through nginx at http://localhost:80.
 *
 * Test flow:
 *   1. Create a product (svc-productos)
 *   2. Initialize stock for that product (svc-stock)
 *   3. Create an order (svc-ordenes) → triggers event chain
 *   4. Wait for orden.confirmada on the SSE stream (svc-obs)
 *   5. Verify the exact stock split (disponible/reservado) after confirmation
 *   6. Verify the event chain filtered by this order id
 */

import http from "node:http";
import https from "node:https";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import supertest from "supertest";

const BASE = process.env.ERP_BASE_URL ?? "https://localhost";
const API_KEY = process.env.ERP_API_KEY ?? "";
// `supertest.agent` permite fijar la CA una vez; las peticiones sueltas de
// supertest envían `ca: undefined` y pisarían el https.globalAgent.
const api = supertest.agent(BASE);

// El Compose local usa una CA propia (certgen). Si ERP_CA_CERT apunta a ella,
// se verifica TLS de verdad; si no existe, el E2E local acepta el certificado
// autofirmado con un warning explícito.
const CA_PATH = resolve(process.cwd(), process.env.ERP_CA_CERT ?? "../../nginx/certs/ca.crt");
let CA: Buffer | undefined;
if (BASE.startsWith("https")) {
  if (existsSync(CA_PATH)) {
    CA = readFileSync(CA_PATH);
    api.ca(CA);
    // El stream SSE usa https.get directamente; comparte la misma CA.
    https.globalAgent.options.ca = CA;
  } else {
    api.disableTLSCerts();
    console.warn(`[e2e] CA no encontrada en ${CA_PATH}; TLS sin verificación (solo local)`);
  }
}

function apiGet(path: string) {
  return api.get(path).set("X-Api-Key", API_KEY);
}

// ── Helpers ────────────────────────────────────────────────────────────────────
// Single-currency deployment: the stack is configured with one ISO-4217 code.
// When the runner exports ERP_CURRENCY we assert the exact configured value;
// otherwise we still require a well-formed code and product/order agreement.
const CONFIGURED_CURRENCY = process.env.ERP_CURRENCY?.trim().toUpperCase();

function expectConfiguredCurrency(value: unknown): void {
  expect(typeof value).toBe("string");
  expect(value).toMatch(/^[A-Z]{3}$/);
  if (CONFIGURED_CURRENCY) expect(value).toBe(CONFIGURED_CURRENCY);
}

async function poll<T>(
  fn: () => Promise<T | null>,
  { maxMs = 30_000, intervalMs = 500 } = {}
): Promise<T> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result !== null) return result;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`poll() timed out after ${maxMs}ms`);
}

interface ObsEvent {
  eventName: string;
  payload: Record<string, unknown>;
}

async function fetchEvents(eventName: string): Promise<ObsEvent[]> {
  const res = await apiGet("/api/v1/obs/events").query({ eventName, pageSize: 100 }).expect(200);
  return res.body.data as ObsEvent[];
}

async function findEvent(
  eventName: string,
  matches: (payload: Record<string, unknown>) => boolean,
  maxMs = 30_000
): Promise<ObsEvent> {
  return poll(
    async () => {
      const events = await fetchEvents(eventName);
      return events.find((event) => matches(event.payload)) ?? null;
    },
    { maxMs }
  );
}

function nestedOrdenId(payload: Record<string, unknown>): string | undefined {
  const orden = payload["orden"];
  if (typeof orden !== "object" || orden === null) return undefined;
  const id = (orden as Record<string, unknown>)["id"];
  return typeof id === "string" ? id : undefined;
}

function payloadOrdenId(payload: Record<string, unknown>): string | undefined {
  const id = payload["ordenId"];
  return typeof id === "string" ? id : undefined;
}

/**
 * Connect to the SSE stream and resolve once an event matching `predicate`
 * arrives. Uses raw Node http.get so no EventSource polyfill is needed.
 * The SSE broker sends: event: <type>\ndata: <json>\n\n
 */
function waitForSseEvent(
  url: string,
  predicate: (eventName: string, data: unknown) => boolean,
  timeoutMs = 30_000
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };

    const timer = setTimeout(
      () =>
        settle(() => {
          req.destroy();
          reject(new Error(`waitForSseEvent timed out after ${timeoutMs}ms`));
        }),
      timeoutMs
    );

    const client = url.startsWith("https:") ? https : http;
    const req = client.get(
      url,
      { headers: { Accept: "text/event-stream", "X-Api-Key": API_KEY } },
      (res) => {
        let buf = "";
        let currentEvent = "message";
        let currentData = "";

        res.on("data", (chunk: Buffer) => {
          buf += chunk.toString();
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("event:")) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              currentData = line.slice(5).trim();
            } else if (line === "" && currentData) {
              try {
                const parsed = JSON.parse(currentData);
                if (predicate(currentEvent, parsed)) {
                  settle(() => {
                    clearTimeout(timer);
                    req.destroy();
                    resolve(parsed);
                  });
                }
              } catch {
                /* ignore malformed frames */
              }
              currentEvent = "message";
              currentData = "";
            }
          }
        });

        res.on("error", (err) =>
          settle(() => {
            clearTimeout(timer);
            reject(err);
          })
        );
      }
    );

    req.on("error", (err) =>
      settle(() => {
        clearTimeout(timer);
        reject(err);
      })
    );
  });
}

/** Predicate factory: matches a domain event on the SSE "event" channel by eventName + payload field. */
function sseEventWith(eventName: string, payloadKey: string, payloadValue: string) {
  return (name: string, data: unknown): boolean => {
    if (name !== "event" || typeof data !== "object" || data === null) return false;
    const d = data as Record<string, unknown>;
    if (d["eventName"] !== eventName) return false;
    const payload = d["payload"] as Record<string, unknown> | undefined;
    return payload?.[payloadKey] === payloadValue;
  };
}

const SSE_URL = `${BASE}/api/v1/obs/events/stream`;

interface StockRow {
  disponible: number;
  reservado: number;
}

async function getStock(productoId: string): Promise<StockRow> {
  const res = await apiGet(`/api/v1/stock/${productoId}`).expect(200);
  return res.body.data as StockRow;
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe("ERP — full order flow", () => {
  let productoId: string;
  let ordenId: string;
  const SKU = `E2E-${Date.now()}`;
  const CANTIDAD = 3;
  const STOCK_INI = 20;

  // ── Step 1: Create product ─────────────────────────────────────────────────
  test("1. POST /api/v1/productos — create product", async () => {
    const res = await api
      .post("/api/v1/productos")
      .set("X-Api-Key", API_KEY)
      .send({
        sku: SKU,
        nombre: "Producto E2E Test",
        precio: 99.99,
        unidad: "pza",
      })
      .expect(201);

    expect(res.body.data).toHaveProperty("id");
    expect(res.body.data.sku).toBe(SKU);
    expectConfiguredCurrency(res.body.data.moneda);
    productoId = res.body.data.id;
  });

  // ── Step 2: Initialize stock ───────────────────────────────────────────────
  // svc-stock initializes a stock row when it receives the producto.creado event.
  // Poll until the row is ready, then adjust to the desired initial quantity.
  test("2. POST /api/v1/stock/:productoId/ajustar — initialize stock", async () => {
    await poll(async () => {
      const res = await apiGet(`/api/v1/stock/${productoId}`);
      return res.status === 200 ? true : null;
    });

    const res = await api
      .post(`/api/v1/stock/${productoId}/ajustar`)
      .set("X-Api-Key", API_KEY)
      .send({
        delta: STOCK_INI,
        motivo: "Inventario inicial E2E",
      })
      .expect(200);

    expect(res.body.data.disponible).toBe(STOCK_INI);
    expect(res.body.data.reservado).toBe(0);
  });

  // ── Step 3: Create order ───────────────────────────────────────────────────
  test("3. POST /api/v1/ordenes — create order (triggers event chain)", async () => {
    const res = await api
      .post("/api/v1/ordenes")
      .set("X-Api-Key", API_KEY)
      .send({
        lineas: [
          {
            productoId,
            sku: SKU,
            cantidad: CANTIDAD,
            precioUnitario: 99.99,
          },
        ],
      })
      .expect(201);

    expect(res.body.data).toHaveProperty("id");
    expect(res.body.data.estado).toBe("pendiente");
    expectConfiguredCurrency(res.body.data.moneda);
    ordenId = res.body.data.id;
  });

  // ── Step 4: Order confirmed via SSE ────────────────────────────────────────
  // Subscribes to the svc-obs SSE stream and waits for the orden.confirmada
  // domain event instead of busy-polling the REST endpoint.
  test("4. SSE stream — orden.confirmada received for this order", async () => {
    await waitForSseEvent(SSE_URL, sseEventWith("orden.confirmada", "ordenId", ordenId), 30_000);

    const res = await apiGet(`/api/v1/ordenes/${ordenId}`).expect(200);
    expect(res.body.data.estado).toBe("confirmada");
  });

  // ── Step 5: Exact stock split after confirmation ───────────────────────────
  test("5. GET /api/v1/stock/:productoId — disponible and reservado are exact", async () => {
    // The reservation moves units from disponible to reservado; confirmation
    // does not consume them, so both values must match exactly.
    const stock = await poll(async () => {
      const current = await getStock(productoId);
      return current.disponible === STOCK_INI - CANTIDAD && current.reservado === CANTIDAD
        ? current
        : null;
    });

    expect(stock.disponible).toBe(STOCK_INI - CANTIDAD);
    expect(stock.reservado).toBe(CANTIDAD);
  });

  // ── Step 6: Observability recorded the event chain for this order ──────────
  test("6. GET /api/v1/obs/events — event chain belongs to this order", async () => {
    const creada = await findEvent("orden.creada", (payload) => nestedOrdenId(payload) === ordenId);
    expect(creada).toBeDefined();

    const reservado = await findEvent(
      "stock.reservado",
      (payload) => payloadOrdenId(payload) === ordenId
    );
    expect(reservado).toBeDefined();

    const confirmada = await findEvent(
      "orden.confirmada",
      (payload) => payloadOrdenId(payload) === ordenId
    );
    expect(confirmada).toBeDefined();
  });
});

// ── Insufficient stock flow ────────────────────────────────────────────────────

describe("ERP — insufficient stock flow", () => {
  let productoId: string;
  let ordenId: string;
  const SKU = `E2E-NOSTOCK-${Date.now()}`;
  const REQUERIDO = 999;

  test("1. Create product with zero stock", async () => {
    const res = await api
      .post("/api/v1/productos")
      .set("X-Api-Key", API_KEY)
      .send({ sku: SKU, nombre: "Sin Stock E2E", precio: 1.0, unidad: "pza" })
      .expect(201);
    productoId = res.body.data.id;
  });

  test("2. Create order — should be CANCELLED due to no stock", async () => {
    const res = await api
      .post("/api/v1/ordenes")
      .set("X-Api-Key", API_KEY)
      .send({
        lineas: [{ productoId, sku: SKU, cantidad: REQUERIDO, precioUnitario: 1.0 }],
      })
      .expect(201);
    ordenId = res.body.data.id;
  });

  // Wait for orden.cancelada on the SSE stream instead of polling REST.
  test("3. SSE stream — orden.cancelada received for this order", async () => {
    await waitForSseEvent(SSE_URL, sseEventWith("orden.cancelada", "ordenId", ordenId), 30_000);

    const res = await apiGet(`/api/v1/ordenes/${ordenId}`).expect(200);
    expect(res.body.data.estado).toBe("cancelada");
    // (a) La cancelación de la saga deja auditoría visible por HTTP.
    expect(res.body.data.canceladaEn).toBeDefined();
    expect(typeof res.body.data.canceladaEn).toBe("string");
    expect(res.body.data.motivoCancelacion).toMatch(/^Stock insuficiente para SKU /);
    expect(res.body.data.canceladaPor).toBe("sistema:saga-stock");
  });

  test("4. svc-obs recorded stock.insuficiente associated with this order", async () => {
    const insuficiente = await findEvent(
      "stock.insuficiente",
      (payload) => payloadOrdenId(payload) === ordenId
    );

    expect(insuficiente.eventName).toBe("stock.insuficiente");
    expect(insuficiente.payload).toMatchObject({
      ordenId,
      sku: SKU,
      requerido: REQUERIDO,
      disponible: 0,
    });

    const cancelada = await findEvent(
      "orden.cancelada",
      (payload) => payloadOrdenId(payload) === ordenId
    );
    expect(cancelada).toBeDefined();
  });
});

// ── Alert resolution guard ─────────────────────────────────────────────────────
describe("ERP — alert resolution guard", () => {
  const SKU = `E2E-ALERT-${Date.now()}`;
  // El umbral lo configura el stack; se puede ajustar por entorno. Se deja el
  // stock por debajo del umbral para que el consumidor cree la alerta.
  const STOCK_THRESHOLD = Number.parseInt(process.env.STOCK_ALERTA_UMBRAL ?? "10", 10);
  const STOCK_INICIAL =
    Number.isInteger(STOCK_THRESHOLD) && STOCK_THRESHOLD > 1 ? STOCK_THRESHOLD - 1 : 1;
  let productoId: string;

  test("1. setup product with stock below the alert threshold", async () => {
    const product = await api
      .post("/api/v1/productos")
      .set("X-Api-Key", API_KEY)
      .send({ sku: SKU, nombre: "Alerta E2E", precio: 5, unidad: "pza" })
      .expect(201);
    productoId = product.body.data.id;

    await poll(async () => {
      const res = await apiGet(`/api/v1/stock/${productoId}`);
      return res.status === 200 ? true : null;
    });

    await api
      .post(`/api/v1/stock/${productoId}/ajustar`)
      .set("X-Api-Key", API_KEY)
      .send({ delta: STOCK_INICIAL, motivo: "alerta E2E" })
      .expect(200);
  });

  test("2. resolving the alert while stock is still low returns 409", async () => {
    const alerta = await poll(async () => {
      const res = await apiGet("/api/v1/stock/alertas").query({ resuelta: false }).expect(200);
      const rows = res.body.data as Array<{ id: string; productoId: string; resuelta: boolean }>;
      return rows.find((row) => row.productoId === productoId) ?? null;
    });

    const res = await api
      .patch(`/api/v1/stock/alertas/${alerta.id}/resolver`)
      .set("X-Api-Key", API_KEY)
      .expect(409);
    expect(res.body.message).toMatch(/sigue por debajo del umbral/);

    const stillOpen = await apiGet("/api/v1/stock/alertas").query({ resuelta: false }).expect(200);
    const rows = stillOpen.body.data as Array<{ id: string; productoId: string }>;
    expect(rows.some((row) => row.id === alerta.id)).toBe(true);
  });
});

// ── Auth edge ──────────────────────────────────────────────────────────────────
describe("ERP — authentication edge", () => {
  test("requests without X-Api-Key receive 401 (production stack)", async () => {
    await api.get("/api/v1/productos").expect(401);
    await api.get("/api/v1/ordenes").expect(401);
    await api
      .post("/api/v1/productos")
      .send({ sku: `E2E-NOAUTH-${Date.now()}`, nombre: "Sin auth", precio: 1 })
      .expect(401);
    // A schema-valid body is required: Fastify validates the payload before the
    // auth preHandler runs, so an empty body would answer 400 instead of 401.
    await api
      .post("/api/v1/ordenes")
      .send({
        lineas: [
          {
            productoId: "11111111-1111-4111-8111-111111111001",
            sku: "E2E-NOAUTH",
            cantidad: 1,
            precioUnitario: 1,
          },
        ],
      })
      .expect(401);
  });
});

// ── Idempotency-Key (Fase 2) ───────────────────────────────────────────────────
describe("ERP — Idempotency-Key", () => {
  const SKU = `E2E-IDEMP-${Date.now()}`;
  const STOCK_INI = 10;
  const CANTIDAD = 1;
  let productoId: string;

  test("setup: create product for idempotency test", async () => {
    const res = await api
      .post("/api/v1/productos")
      .set("X-Api-Key", API_KEY)
      .send({ sku: SKU, nombre: "Idempotency Test", precio: 10, unidad: "pza" })
      .expect(201);
    productoId = res.body.data.id;
    // Wait stock row
    await poll(async () => {
      const r = await apiGet(`/api/v1/stock/${productoId}`);
      return r.status === 200 ? true : null;
    });
    await api
      .post(`/api/v1/stock/${productoId}/ajustar`)
      .set("X-Api-Key", API_KEY)
      .send({ delta: STOCK_INI, motivo: "seed idemp" })
      .expect(200);
  });

  test("POST /ordenes con Idempotency-Key duplicado → 200 sin duplicar", async () => {
    const key = `test-idemp-${Date.now()}-${Math.random()}`;
    const payload = {
      lineas: [{ productoId, sku: SKU, cantidad: CANTIDAD, precioUnitario: 10 }],
    };

    const r1 = await api
      .post("/api/v1/ordenes")
      .set("X-Api-Key", API_KEY)
      .set("Idempotency-Key", key)
      .send(payload)
      .expect(201);
    const id1 = r1.body.data.id as string;
    expect(id1).toBeDefined();

    // Segundo POST con misma key debe ser idempotente (200, mismo id)
    const r2 = await api
      .post("/api/v1/ordenes")
      .set("X-Api-Key", API_KEY)
      .set("Idempotency-Key", key)
      .send(payload)
      .expect(200);
    expect(r2.body.data.id).toBe(id1);

    // Solo debe existir una orden con ese id.
    const list = await apiGet("/api/v1/ordenes").query({ pageSize: 100 }).expect(200);
    const matches = (list.body.data as Array<{ id: string }>).filter((orden) => orden.id === id1);
    expect(matches).toHaveLength(1);

    // Y solo debe haberse reservado stock una vez.
    await waitForSseEvent(SSE_URL, sseEventWith("orden.confirmada", "ordenId", id1), 30_000);
    const stock = await poll(async () => {
      const current = await getStock(productoId);
      return current.disponible === STOCK_INI - CANTIDAD && current.reservado === CANTIDAD
        ? current
        : null;
    });
    expect(stock.disponible).toBe(STOCK_INI - CANTIDAD);
    expect(stock.reservado).toBe(CANTIDAD);
  });

  test("GET /health/:servicio y /health/ready responden 200", async () => {
    for (const servicio of ["productos", "ordenes", "stock", "obs"]) {
      await apiGet(`/health/${servicio}`).expect(200);
    }
    await apiGet("/health/ready").expect(200);
  });
});

// ── Shipment lifecycle (reserved -> consumed -> delivered) ─────────────────────
describe("ERP — shipment lifecycle", () => {
  const SKU = `E2E-SHIP-${Date.now()}`;
  const STOCK_INI = 20;
  const CANTIDAD = 3;
  let productoId: string;
  let ordenId: string;
  const idempotencyKey = `ship-${Date.now()}-${Math.random()}`;

  test("1. setup product, stock and confirmed order", async () => {
    const product = await api
      .post("/api/v1/productos")
      .set("X-Api-Key", API_KEY)
      .send({ sku: SKU, nombre: "Shipment Lifecycle", precio: 12.5, unidad: "pza" })
      .expect(201);
    productoId = product.body.data.id;
    expectConfiguredCurrency(product.body.data.moneda);

    await poll(async () => {
      const res = await apiGet(`/api/v1/stock/${productoId}`);
      return res.status === 200 ? true : null;
    });
    await api
      .post(`/api/v1/stock/${productoId}/ajustar`)
      .set("X-Api-Key", API_KEY)
      .send({ delta: STOCK_INI, motivo: "envío E2E" })
      .expect(200);

    const order = await api
      .post("/api/v1/ordenes")
      .set("X-Api-Key", API_KEY)
      .send({
        lineas: [{ productoId, sku: SKU, cantidad: CANTIDAD, precioUnitario: 12.5 }],
      })
      .expect(201);
    ordenId = order.body.data.id;
    expect(order.body.data).toHaveProperty("creadaEn");
    expect(order.body.data.total).toBe(37.5);
    expectConfiguredCurrency(order.body.data.moneda);
    expect(order.body.data.moneda).toBe(product.body.data.moneda);

    await waitForSseEvent(SSE_URL, sseEventWith("orden.confirmada", "ordenId", ordenId), 30_000);
    const reserved = await poll(async () => {
      const stock = await getStock(productoId);
      return stock.disponible === STOCK_INI - CANTIDAD && stock.reservado === CANTIDAD
        ? stock
        : null;
    });
    expect(reserved.reservado).toBe(CANTIDAD);
  });

  test("2. ship consumes the reservation without changing disponible", async () => {
    const shipped = await api
      .post(`/api/v1/ordenes/${ordenId}/enviar`)
      .set("X-Api-Key", API_KEY)
      .set("Idempotency-Key", idempotencyKey)
      .expect(200);
    expect(shipped.body.data.estado).toBe("enviada");

    const stock = await poll(async () => {
      const current = await getStock(productoId);
      return current.reservado === 0 && current.disponible === STOCK_INI - CANTIDAD
        ? current
        : null;
    });
    expect(stock.disponible).toBe(STOCK_INI - CANTIDAD);
    expect(stock.reservado).toBe(0);

    const consumed = await findEvent(
      "stock.consumido",
      (payload) => payloadOrdenId(payload) === ordenId
    );
    expect(consumed).toBeDefined();
  });

  test("3. replaying the ship key is idempotent", async () => {
    const replay = await api
      .post(`/api/v1/ordenes/${ordenId}/enviar`)
      .set("X-Api-Key", API_KEY)
      .set("Idempotency-Key", idempotencyKey)
      .expect(200);
    expect(replay.body.data.estado).toBe("enviada");
    const stock = await getStock(productoId);
    expect(stock.reservado).toBe(0);
  });

  test("4. delivery is the terminal state and is recorded", async () => {
    const delivered = await api
      .post(`/api/v1/ordenes/${ordenId}/entregar`)
      .set("X-Api-Key", API_KEY)
      .expect(200);
    expect(delivered.body.data.estado).toBe("entregada");

    const event = await findEvent(
      "orden.entregada",
      (payload) => payloadOrdenId(payload) === ordenId
    );
    expect(event).toBeDefined();
  });

  test("5. a shipped order cannot be cancelled", async () => {
    await api
      .post(`/api/v1/ordenes/${ordenId}/cancelar`)
      .set("X-Api-Key", API_KEY)
      .send({ motivo: "ya enviada" })
      .expect(409);
  });
});
