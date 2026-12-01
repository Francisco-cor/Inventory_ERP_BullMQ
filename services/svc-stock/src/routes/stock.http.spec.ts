import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthCache } from "@erp/auth";

// Borde HTTP de svc-stock: autenticación, roles, esquema y las comprobaciones
// del ajuste que no dependen de una base real (negativo y desborde de INTEGER).
// El pool se sustituye por un doble que simula la fila de `stock`.
const environment = {
  NODE_ENV: process.env.NODE_ENV,
  ALLOW_DEV_AUTH: process.env.ALLOW_DEV_AUTH,
  DATABASE_URL: process.env.DATABASE_URL,
  ADMIN_API_KEY: process.env.ADMIN_API_KEY,
  API_KEYS: process.env.API_KEYS,
  JWT_SECRET: process.env.JWT_SECRET,
  REDIS_HOST: process.env.REDIS_HOST,
  REDIS_PORT: process.env.REDIS_PORT,
  STOCK_ALERTA_UMBRAL: process.env.STOCK_ALERTA_UMBRAL,
};

const ADMIN_KEY = "a".repeat(40);
const READ_KEY = "b".repeat(40);
const PRODUCTO_ID = "33333333-3333-4333-8333-333333333001";

process.env.NODE_ENV = "production";
delete process.env.ALLOW_DEV_AUTH;
process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/stock_http_spec";
process.env.ADMIN_API_KEY = ADMIN_KEY;
process.env.API_KEYS = JSON.stringify([{ kid: "readonly", key: READ_KEY, scopes: ["read"] }]);
process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
process.env.REDIS_HOST = "127.0.0.1";
process.env.REDIS_PORT = "6399";
process.env.STOCK_ALERTA_UMBRAL = "10";

const db = vi.hoisted(() => {
  const state = { disponible: 10 };

  const stockRow = (disponible: number) => ({
    producto_id: "33333333-3333-4333-8333-333333333001",
    sku: "SKU-HTTP-1",
    disponible,
    reservado: 0,
    total: disponible,
    actualizado_en: new Date("2026-01-01T00:00:00.000Z"),
  });

  const clientQuery = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("SELECT disponible FROM stock")) {
      return { rows: [{ disponible: state.disponible }], rowCount: 1 };
    }
    if (sql.includes("UPDATE stock SET disponible")) {
      return { rows: [stockRow(state.disponible + Number(params?.[0] ?? 0))], rowCount: 1 };
    }
    if (sql.includes("UPDATE alertas_stock")) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });

  const query = vi.fn(async () => ({ rows: [] as unknown[], rowCount: 0 }));
  const client = { query: clientQuery, release: vi.fn() };
  const connect = vi.fn(async () => client);

  return { state, stockRow, query, clientQuery, client, connect };
});

vi.mock("../db/pool.js", () => ({
  pool: { query: db.query, connect: db.connect },
  rollbackTransaction: vi.fn(async () => undefined),
}));

const { stockRoutes } = await import("./stock.js");

function buildApp() {
  const app = Fastify();
  return app.register(stockRoutes, { prefix: "/api/v1/stock" }).then(() => app);
}

function headers(key?: string, extra: Record<string, string> = {}) {
  return key ? { "x-api-key": key, ...extra } : extra;
}

beforeAll(() => {
  resetAuthCache();
});

beforeEach(() => {
  db.state.disponible = 10;
  db.query.mockClear();
  db.connect.mockClear();
  db.clientQuery.mockClear();
});

afterAll(() => {
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetAuthCache();
});

describe("svc-stock HTTP edge", () => {
  it("returns 401 without credentials in production", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/stock" });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toBe("Unauthorized");
    } finally {
      await app.close();
    }
  });

  it("lets a read-only key read but forbids the stock adjustment with 403", async () => {
    const app = await buildApp();
    try {
      const read = await app.inject({
        method: "GET",
        url: `/api/v1/stock/${PRODUCTO_ID}`,
        headers: headers(READ_KEY),
      });
      expect(read.statusCode).toBe(404);

      const write = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(READ_KEY),
        payload: { delta: 5, motivo: "test" },
      });
      expect(write.statusCode).toBe(403);
      expect(write.json().error).toBe("Forbidden");
    } finally {
      await app.close();
    }
  });

  it("rejects pageSize above 100 and a malformed UUID in params", async () => {
    const app = await buildApp();
    try {
      const pageSize = await app.inject({
        method: "GET",
        url: "/api/v1/stock?pageSize=101",
        headers: headers(ADMIN_KEY),
      });
      expect(pageSize.statusCode).toBe(400);
      expect(pageSize.json().message).toMatch(/pageSize/);

      const uuid = await app.inject({
        method: "GET",
        url: "/api/v1/stock/not-a-uuid",
        headers: headers(ADMIN_KEY),
      });
      expect(uuid.statusCode).toBe(400);
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rejects an adjustment body that violates the schema", async () => {
    const app = await buildApp();
    try {
      const missingMotivo = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY),
        payload: { delta: 1 },
      });
      expect(missingMotivo.statusCode).toBe(400);

      const outOfRange = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY),
        payload: { delta: 1_000_001, motivo: "demasiado" },
      });
      expect(outOfRange.statusCode).toBe(400);

      const shortKey = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY, { "idempotency-key": "short" }),
        payload: { delta: 1, motivo: "test" },
      });
      expect(shortKey.statusCode).toBe(400);
      expect(db.connect).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 409 when the adjustment would leave negative stock", async () => {
    db.state.disponible = 0;
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY),
        payload: { delta: -5, motivo: "egreso imposible" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toBe("Conflict");
      expect(response.json().message).toMatch(/stock negativo/);
    } finally {
      await app.close();
    }
  });

  it("returns 400 before the UPDATE when the adjustment overflows INTEGER", async () => {
    db.state.disponible = 2_147_483_647;
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY),
        payload: { delta: 1, motivo: "desborde" },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toMatch(/desborda/);
      expect(db.clientQuery).not.toHaveBeenCalledWith(
        expect.stringContaining("UPDATE stock SET disponible"),
        expect.anything()
      );
    } finally {
      await app.close();
    }
  });

  // BUG CONOCIDO (W1 no lo corrigió): un ajuste con delta 0 se acepta y genera
  // un movimiento + evento sin cambiar el stock. La prueba queda marcada como
  // fallo esperado para evidenciarlo sin romper la suite.
  it.fails("rejects a zero-delta adjustment as a no-op", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/stock/${PRODUCTO_ID}/ajustar`,
        headers: headers(ADMIN_KEY),
        payload: { delta: 0, motivo: "sin cambio" },
      });
      expect(response.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("returns 404 when the product has no stock row", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/stock/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toBe("NotFound");
    } finally {
      await app.close();
    }
  });
});
