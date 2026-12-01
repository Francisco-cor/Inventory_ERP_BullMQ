import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, rollbackTransaction } from "../db/pool.js";
import { publishEvent, EVENTS } from "../events/publisher.js";
import { CrearOrdenSchema, MAX_CANTIDAD_LINEA } from "../domain/orden.schema.js";
import { type EstadoOrden, puedeTransicionar, describir } from "../domain/orden.statemachine.js";
import { requireAuth, requireRole } from "../plugins/auth.js";
import { canonicalizarLineasDesdeCatalogoLocal } from "../catalog/catalog-read-model.js";
import {
  CatalogProjectionMismatchError,
  CatalogProjectionNotReadyError,
  CatalogProjectionStaleError,
  CatalogUnknownProductError,
} from "../catalog/catalog-policy.js";
import { toEventTimestamp } from "../domain/orden-event.js";
import {
  mapOrden,
  ORDEN_SELECT_COLUMNS,
  LINEA_JSON_AGG,
  type OrdenDbRow,
} from "../domain/orden.mapper.js";
import {
  assertWithinMoneyBounds,
  formatCents,
  lineSubtotalCents,
  MoneyOverflowError,
  toCents,
  totalCents,
} from "../domain/money.js";
import {
  getIdempotent,
  hashBody,
  lockIdempotencyKey,
  removeExpiredIdempotencyKey,
  saveIdempotent,
  type IdempotencyContext,
} from "../plugins/idempotency.js";

interface CanonicalLine {
  productoId: string;
  sku: string;
  cantidad: number;
  precioUnitario: number;
  unidad?: string;
  moneda?: string;
  versionPrecio: number;
}

interface Queryable {
  query: PoolClient["query"];
}

function authActor(req: FastifyRequest): string {
  return req.auth?.kid ?? req.auth?.user?.id ?? req.auth?.role ?? "anonymous";
}

function idempotencyContext(req: FastifyRequest, scope: string, key: string): IdempotencyContext {
  return { scope, actor: authActor(req), key };
}

function readIdempotencyKey(req: FastifyRequest): { key?: string; error?: string } {
  const raw = req.headers["idempotency-key"];
  if (typeof raw !== "string" || raw.trim().length === 0) return {};
  const key = raw.trim();
  if (key.length < 8 || key.length > 64) {
    return { error: "Idempotency-Key debe tener entre 8 y 64 caracteres" };
  }
  return { key };
}

function errorBody(error: string, message: string, statusCode: number) {
  return { error, message, statusCode, timestamp: new Date().toISOString() };
}

function sendValidationError(reply: FastifyReply, message: string) {
  return reply.status(400).send(errorBody("ValidationError", message, 400));
}

async function getFullOrden(db: Queryable, id: string) {
  const { rows } = await db.query(
    `SELECT ${ORDEN_SELECT_COLUMNS}, ${LINEA_JSON_AGG}
     FROM ordenes o
     LEFT JOIN lineas_orden l ON l.orden_id = o.id
     WHERE o.id = $1
     GROUP BY o.id`,
    [id]
  );
  return rows.length > 0 ? mapOrden(rows[0] as OrdenDbRow) : null;
}

function mergeDuplicateLines(lineas: CanonicalLine[]): CanonicalLine[] {
  const byProduct = new Map<string, CanonicalLine>();
  for (const linea of lineas) {
    const previous = byProduct.get(linea.productoId);
    if (!previous) {
      byProduct.set(linea.productoId, { ...linea });
      continue;
    }
    const cantidad = previous.cantidad + linea.cantidad;
    if (cantidad > MAX_CANTIDAD_LINEA) {
      throw new MoneyOverflowError(
        `La cantidad acumulada para ${linea.sku} excede el máximo por línea`
      );
    }
    byProduct.set(linea.productoId, { ...previous, cantidad });
  }
  return [...byProduct.values()];
}

function resolveCurrency(lineas: CanonicalLine[]): string {
  const currencies = new Set(
    lineas.map((linea) => linea.moneda).filter((value): value is string => Boolean(value))
  );
  if (currencies.size > 1) {
    throw new CatalogProjectionMismatchError(
      "Las líneas usan monedas distintas; una orden debe tener una sola moneda"
    );
  }
  return [...currencies][0] ?? "USD";
}

interface TransitionOptions {
  req: FastifyRequest;
  reply: FastifyReply;
  id: string;
  scope: string;
  siguiente: EstadoOrden;
  eventName: (typeof EVENTS)[keyof typeof EVENTS];
  idempotencyPayload: unknown;
  extraSet?: string;
  extraParams?: unknown[];
  buildPayload: (ordenId: string, nowIso: string) => Record<string, unknown>;
}

/**
 * Shared transactional lifecycle transition: scoped idempotency cache, row
 * lock, state-machine guard, event in the outbox and canonical response.
 */
async function runTransition(options: TransitionOptions) {
  const {
    req,
    reply,
    id,
    scope,
    siguiente,
    eventName,
    idempotencyPayload,
    extraSet = "",
    extraParams = [],
  } = options;

  const idem = readIdempotencyKey(req);
  if (idem.error) return sendValidationError(reply, idem.error);
  const ctx = idem.key ? idempotencyContext(req, scope, idem.key) : undefined;
  const requestHash = idem.key ? hashBody(idempotencyPayload) : "";
  const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (ctx) {
      await lockIdempotencyKey(client, ctx);
      await removeExpiredIdempotencyKey(ctx, client);
      const cached = await getIdempotent(ctx, requestHash, client);
      if (cached) {
        await client.query("COMMIT");
        if ("conflict" in cached) {
          return reply
            .status(422)
            .send(
              errorBody(
                "IdempotencyConflict",
                "Idempotency-Key ya usada con diferente payload",
                422
              )
            );
        }
        return reply.status(cached.status).send(cached.body);
      }
    }

    const { rows: current } = await client.query<{ estado: EstadoOrden }>(
      "SELECT estado FROM ordenes WHERE id = $1 FOR UPDATE",
      [id]
    );
    if (current.length === 0) {
      await rollbackTransaction(client);
      return reply.status(404).send(errorBody("NotFound", `Orden ${id} no encontrada`, 404));
    }

    const estadoActual = current[0].estado;
    if (!puedeTransicionar(estadoActual, siguiente)) {
      await rollbackTransaction(client);
      return reply
        .status(409)
        .send(
          errorBody(
            "Conflict",
            `No se puede transicionar la orden. ${describir(estadoActual)}`,
            409
          )
        );
    }

    const { rows: updated } = await client.query(
      `UPDATE ordenes
       SET estado = $2, actualizada_en = NOW() ${extraSet}
       WHERE id = $1 AND estado = $3
       RETURNING id`,
      [id, siguiente, estadoActual, ...extraParams]
    );
    if (updated.length === 0) {
      await rollbackTransaction(client);
      return reply
        .status(409)
        .send(errorBody("Conflict", "El estado de la orden cambió durante el procesamiento", 409));
    }

    const nowIso = new Date().toISOString();
    await publishEvent(eventName, options.buildPayload(id, nowIso), correlationId, client);

    const orden = await getFullOrden(client, id);
    if (!orden) throw new Error(`La orden ${id} desapareció dentro de la transacción`);
    const responseBody = { data: orden };

    if (ctx) {
      await saveIdempotent(ctx, requestHash, 200, responseBody, client);
    }
    await client.query("COMMIT");
    return reply.status(200).send(responseBody);
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

export async function ordenesRoutes(app: FastifyInstance) {
  // GET /api/v1/ordenes
  app.get(
    "/",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["ordenes"],
        summary: "Listar órdenes",
        querystring: {
          type: "object",
          properties: {
            estado: {
              type: "string",
              enum: ["pendiente", "confirmada", "enviada", "entregada", "cancelada"],
            },
            page: { type: "integer", minimum: 1, default: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          },
        },
      },
    },
    async (req) => {
      const {
        estado,
        page = 1,
        pageSize = 20,
      } = req.query as {
        estado?: string;
        page?: number;
        pageSize?: number;
      };
      const offset = (page - 1) * pageSize;

      const whereClause = estado ? "WHERE o.estado = $3" : "";
      const params = estado ? [pageSize, offset, estado] : [pageSize, offset];

      const { rows: ordenes } = await pool.query(
        `SELECT ${ORDEN_SELECT_COLUMNS}, ${LINEA_JSON_AGG}
         FROM ordenes o
         LEFT JOIN lineas_orden l ON l.orden_id = o.id
         ${whereClause}
         GROUP BY o.id
         ORDER BY o.creada_en DESC, o.id DESC
         LIMIT $1 OFFSET $2`,
        params
      );

      const countParams = estado ? [estado] : [];
      const countWhere = estado ? "WHERE estado = $1" : "";
      const { rows: count } = await pool.query(
        `SELECT COUNT(*) AS total FROM ordenes ${countWhere}`,
        countParams
      );

      return {
        data: ordenes.map((row) => mapOrden(row as OrdenDbRow)),
        meta: {
          total: Number(count[0].total),
          page,
          pageSize,
          totalPages: Math.ceil(Number(count[0].total) / pageSize),
        },
      };
    }
  );

  // GET /api/v1/ordenes/:id
  app.get(
    "/:id",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["ordenes"],
        summary: "Obtener una orden por ID",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const orden = await getFullOrden(pool, id);
      if (!orden) {
        return reply.status(404).send(errorBody("NotFound", `Orden ${id} no encontrada`, 404));
      }
      return { data: orden };
    }
  );

  // POST /api/v1/ordenes
  app.post(
    "/",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["ordenes"],
        summary: "Crear una nueva orden",
        headers: {
          type: "object",
          properties: {
            "idempotency-key": { type: "string", minLength: 8, maxLength: 64 },
            "x-api-key": { type: "string" },
            "x-correlation-id": { type: "string" },
          },
        },
        body: {
          type: "object",
          required: ["lineas"],
          properties: {
            lineas: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                required: ["productoId", "sku", "cantidad", "precioUnitario"],
                properties: {
                  productoId: { type: "string", format: "uuid" },
                  sku: { type: "string", minLength: 1, maxLength: 100 },
                  cantidad: { type: "integer", minimum: 1, maximum: 1_000_000 },
                  precioUnitario: { type: "number", minimum: 0, maximum: 100_000_000 },
                  versionPrecio: { type: "integer", minimum: 1 },
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const idem = readIdempotencyKey(req);
      if (idem.error) return sendValidationError(reply, idem.error);
      const ctx = idem.key ? idempotencyContext(req, "orden:crear", idem.key) : undefined;
      const requestHash = idem.key ? hashBody(req.body) : "";

      const parsed = CrearOrdenSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendValidationError(
          reply,
          parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")
        );
      }

      let lineas: CanonicalLine[];
      try {
        lineas = mergeDuplicateLines(
          (await canonicalizarLineasDesdeCatalogoLocal(parsed.data.lineas)) as CanonicalLine[]
        );
      } catch (err) {
        if (err instanceof CatalogProjectionMismatchError) {
          return reply.status(409).send(errorBody("CatalogConflict", err.message, 409));
        }
        if (err instanceof CatalogUnknownProductError) {
          return reply.status(409).send(errorBody("CatalogUnknownProduct", err.message, 409));
        }
        if (err instanceof CatalogProjectionStaleError) {
          return reply
            .header("Retry-After", "2")
            .status(503)
            .send(errorBody("CatalogProjectionStale", err.message, 503));
        }
        if (err instanceof CatalogProjectionNotReadyError) {
          return reply
            .header("Retry-After", "1")
            .status(503)
            .send(
              errorBody(
                "CatalogProjectionNotReady",
                "La proyección local de catálogo aún no está disponible. Intente de nuevo.",
                503
              )
            );
        }
        if (err instanceof MoneyOverflowError) return sendValidationError(reply, err.message);
        throw err;
      }

      let moneda: string;
      let totalDecimal: string;
      try {
        moneda = resolveCurrency(lineas);
        for (const linea of lineas) {
          assertWithinMoneyBounds(
            lineSubtotalCents(linea.precioUnitario, linea.cantidad),
            `subtotal de ${linea.sku}`
          );
        }
        const total = totalCents(lineas);
        assertWithinMoneyBounds(total, "total");
        totalDecimal = formatCents(total);
      } catch (err) {
        if (err instanceof MoneyOverflowError) return sendValidationError(reply, err.message);
        if (err instanceof CatalogProjectionMismatchError) {
          return reply.status(409).send(errorBody("CatalogConflict", err.message, 409));
        }
        throw err;
      }

      const ordenId = randomUUID();
      const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();
      const client = await pool.connect();

      try {
        await client.query("BEGIN");

        if (ctx) {
          await lockIdempotencyKey(client, ctx);
          await removeExpiredIdempotencyKey(ctx, client);
          const cached = await getIdempotent(ctx, requestHash, client);
          if (cached) {
            await client.query("COMMIT");
            if ("conflict" in cached) {
              return reply
                .status(422)
                .send(
                  errorBody(
                    "IdempotencyConflict",
                    "Idempotency-Key ya usada con diferente payload",
                    422
                  )
                );
            }
            return reply.status(cached.status === 201 ? 200 : cached.status).send(cached.body);
          }
        }

        const { rows } = await client.query(
          `INSERT INTO ordenes (id, estado, total, moneda)
           VALUES ($1, 'pendiente', $2, $3)
           RETURNING *`,
          [ordenId, totalDecimal, moneda]
        );
        const orden = rows[0];

        for (const linea of lineas) {
          await client.query(
            `INSERT INTO lineas_orden
               (orden_id, producto_id, sku, cantidad, precio_unitario, unidad, version_precio)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              ordenId,
              linea.productoId,
              linea.sku,
              linea.cantidad,
              formatCents(toCents(linea.precioUnitario)),
              linea.unidad ?? "unidad",
              linea.versionPrecio,
            ]
          );
        }

        await publishEvent(
          EVENTS.ORDEN_CREADA,
          {
            orden: {
              id: ordenId,
              estado: "pendiente",
              lineas: lineas.map((linea) => ({
                productoId: linea.productoId,
                sku: linea.sku,
                cantidad: linea.cantidad,
                precioUnitario: linea.precioUnitario,
                unidad: linea.unidad ?? "unidad",
              })),
              total: Number(totalDecimal),
              moneda,
              creadaEn: toEventTimestamp(orden.creada_en),
              actualizadaEn: toEventTimestamp(orden.actualizada_en),
            },
          },
          correlationId,
          client
        );

        const full = await getFullOrden(client, ordenId);
        if (!full) throw new Error(`No se pudo releer la orden ${ordenId}`);
        const responseBody = { data: full };
        if (ctx) await saveIdempotent(ctx, requestHash, 201, responseBody, client);
        await client.query("COMMIT");
        return reply
          .header("Location", `/api/v1/ordenes/${ordenId}`)
          .status(201)
          .send(responseBody);
      } catch (err) {
        await rollbackTransaction(client);
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // POST /api/v1/ordenes/:id/enviar
  app.post(
    "/:id/enviar",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["ordenes"],
        summary: "Marcar una orden confirmada como enviada (consume la reserva)",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
        headers: {
          type: "object",
          properties: {
            "idempotency-key": { type: "string", minLength: 8, maxLength: 64 },
            "x-api-key": { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      return runTransition({
        req,
        reply,
        id,
        scope: "orden:enviar",
        siguiente: "enviada",
        eventName: EVENTS.ORDEN_ENVIADA,
        idempotencyPayload: { ordenId: id, accion: "enviar" },
        extraSet: ", enviada_en = NOW()",
        buildPayload: (ordenId, enviadaEn) => ({ ordenId, enviadaEn }),
      });
    }
  );

  // POST /api/v1/ordenes/:id/entregar
  app.post(
    "/:id/entregar",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["ordenes"],
        summary: "Marcar una orden enviada como entregada",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
        headers: {
          type: "object",
          properties: {
            "idempotency-key": { type: "string", minLength: 8, maxLength: 64 },
            "x-api-key": { type: "string" },
          },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      return runTransition({
        req,
        reply,
        id,
        scope: "orden:entregar",
        siguiente: "entregada",
        eventName: EVENTS.ORDEN_ENTREGADA,
        idempotencyPayload: { ordenId: id, accion: "entregar" },
        extraSet: ", entregada_en = NOW()",
        buildPayload: (ordenId, entregadaEn) => ({ ordenId, entregadaEn }),
      });
    }
  );

  // POST /api/v1/ordenes/:id/cancelar
  app.post(
    "/:id/cancelar",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["ordenes"],
        summary: "Cancelar una orden pendiente o confirmada (antes del envío)",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
        headers: {
          type: "object",
          properties: {
            "idempotency-key": { type: "string", minLength: 8, maxLength: 64 },
            "x-api-key": { type: "string" },
            "x-correlation-id": { type: "string" },
          },
        },
        body: {
          type: "object",
          properties: { motivo: { type: "string", maxLength: 500 } },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { motivo } = (req.body as { motivo?: string }) ?? {};
      const actor = authActor(req);
      return runTransition({
        req,
        reply,
        id,
        scope: "orden:cancelar",
        siguiente: "cancelada",
        eventName: EVENTS.ORDEN_CANCELADA,
        idempotencyPayload: { ordenId: id, motivo: motivo ?? null },
        extraSet: ", cancelada_en = NOW(), motivo_cancelacion = $4, cancelada_por = $5",
        extraParams: [motivo ?? null, actor],
        buildPayload: (ordenId, canceladaEn) => ({
          ordenId,
          ...(motivo === undefined ? {} : { motivo }),
          canceladaEn,
          canceladaPor: actor,
        }),
      });
    }
  );
}
