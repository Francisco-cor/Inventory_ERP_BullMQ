import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, rollbackTransaction } from "../db/pool.js";
import { publishEvent, EVENTS } from "../events/publisher.js";
import { requireAuth, requireRole } from "../plugins/auth.js";
import {
  mapMovimientoStock,
  mapStockItem,
  MOVIMIENTO_SELECT_COLUMNS,
  STOCK_SELECT_COLUMNS,
  type MovimientoDbRow,
  type StockDbRow,
} from "../domain/stock.mapper.js";
import {
  getIdempotent,
  hashBody,
  lockIdempotencyKey,
  removeExpiredIdempotencyKey,
  saveIdempotent,
} from "../plugins/idempotency.js";
import { ajusteDesbordaInteger, tipoAlertaStock } from "../domain/stock-policy.js";

const STOCK_UMBRAL = Number(process.env.STOCK_ALERTA_UMBRAL ?? 10);

async function registrarAlertaSiCorresponde(
  productoId: string,
  sku: string,
  disponible: number,
  client?: PoolClient
): Promise<void> {
  if (disponible >= STOCK_UMBRAL) {
    const { rows } = await (client ?? pool).query<{ sku: string }>(
      `UPDATE alertas_stock
       SET resuelta = true, resuelta_en = NOW()
       WHERE producto_id = $1 AND resuelta = false
       RETURNING sku`,
      [productoId]
    );
    for (const row of rows) {
      await publishEvent(
        EVENTS.STOCK_ALERTA_RESUELTA,
        { productoId, sku: row.sku, disponible, umbral: STOCK_UMBRAL },
        undefined,
        client
      );
    }
    return;
  }
  const tipo = tipoAlertaStock(disponible, STOCK_UMBRAL);
  if (!tipo) return;
  const { rows: previous } = await (client ?? pool).query<{ tipo: string }>(
    "SELECT tipo FROM alertas_stock WHERE producto_id = $1 AND resuelta = false",
    [productoId]
  );
  await (client ?? pool).query(
    `INSERT INTO alertas_stock (producto_id, sku, nivel_actual, umbral, tipo)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (producto_id) WHERE resuelta = false
     DO UPDATE SET nivel_actual = EXCLUDED.nivel_actual,
                   tipo         = EXCLUDED.tipo`,
    [productoId, sku, disponible, STOCK_UMBRAL, tipo]
  );
  if (previous.length === 0 || previous[0].tipo !== tipo) {
    await publishEvent(
      EVENTS.STOCK_ALERTA,
      { productoId, sku, disponible, umbral: STOCK_UMBRAL, tipo },
      undefined,
      client
    );
  }
}

export async function stockRoutes(app: FastifyInstance) {
  // GET /api/v1/stock
  app.get(
    "/",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["stock"],
        summary: "Listar stock de todos los productos",
        querystring: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          },
        },
      },
    },
    async (req) => {
      const { page = 1, pageSize = 20 } = req.query as {
        page?: number;
        pageSize?: number;
      };
      const offset = (page - 1) * pageSize;

      const { rows } = await pool.query<StockDbRow>(
        `SELECT ${STOCK_SELECT_COLUMNS}
         FROM stock
         ORDER BY sku, producto_id
         LIMIT $1 OFFSET $2`,
        [pageSize, offset]
      );

      const { rows: count } = await pool.query("SELECT COUNT(*) AS total FROM stock");

      return {
        data: rows.map(mapStockItem),
        meta: {
          total: Number(count[0].total),
          page,
          pageSize,
          totalPages: Math.ceil(Number(count[0].total) / pageSize),
        },
      };
    }
  );

  // GET /api/v1/stock/:productoId
  app.get(
    "/:productoId",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["stock"],
        summary: "Consultar stock de un producto",
        params: {
          type: "object",
          properties: { productoId: { type: "string", format: "uuid" } },
          required: ["productoId"],
        },
      },
    },
    async (req, reply) => {
      const { productoId } = req.params as { productoId: string };

      const { rows } = await pool.query<StockDbRow>(
        `SELECT ${STOCK_SELECT_COLUMNS} FROM stock WHERE producto_id = $1`,
        [productoId]
      );

      if (rows.length === 0) {
        return reply.status(404).send({
          error: "NotFound",
          message: `Stock no encontrado para producto ${productoId}`,
          statusCode: 404,
          timestamp: new Date().toISOString(),
        });
      }

      return { data: mapStockItem(rows[0]) };
    }
  );

  // POST /api/v1/stock/:productoId/ajustar
  app.post(
    "/:productoId/ajustar",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["stock"],
        summary: "Ajustar manualmente el stock disponible de un producto",
        headers: {
          type: "object",
          properties: {
            "idempotency-key": { type: "string", minLength: 8, maxLength: 64 },
            "x-api-key": { type: "string" },
          },
        },
        params: {
          type: "object",
          properties: { productoId: { type: "string", format: "uuid" } },
          required: ["productoId"],
        },
        body: {
          type: "object",
          required: ["delta", "motivo"],
          properties: {
            delta: {
              type: "integer",
              minimum: -1_000_000,
              maximum: 1_000_000,
              description: "Positivo para ingreso, negativo para egreso",
            },
            motivo: { type: "string", minLength: 1, maxLength: 500 },
          },
        },
      },
    },
    async (req, reply) => {
      const idemKey = (req.headers["idempotency-key"] as string | undefined)?.trim();
      const actor = req.auth?.kid ?? req.auth?.user?.id ?? req.auth?.role ?? "anonymous";
      const idemCtx = idemKey ? { scope: "stock:ajustar", actor, key: idemKey } : undefined;
      let requestHash = "";
      if (idemCtx) {
        if (idemKey!.length < 8 || idemKey!.length > 64) {
          return reply.status(400).send({
            error: "ValidationError",
            message: "Idempotency-Key debe tener entre 8 y 64 caracteres",
            statusCode: 400,
            timestamp: new Date().toISOString(),
          });
        }
        requestHash = hashBody({
          ...(req.body as object),
          productoId: (req.params as { productoId: string }).productoId,
        });
      }
      const { productoId } = req.params as { productoId: string };
      const { delta, motivo } = req.body as { delta: number; motivo: string };

      // Un ajuste sin cambio no es un movimiento: aceptarlo generaría una fila
      // en el ledger y un evento `stock.ajustado` que no reflejan nada real.
      if (delta === 0) {
        return reply.status(400).send({
          error: "ValidationError",
          message: "delta debe ser distinto de 0: un ajuste sin cambio no es un movimiento",
          statusCode: 400,
          timestamp: new Date().toISOString(),
        });
      }

      const client = await pool.connect();
      let committed = false;
      try {
        await client.query("BEGIN");

        if (idemCtx) {
          await lockIdempotencyKey(client, idemCtx);
          await removeExpiredIdempotencyKey(idemCtx, client);
          const cached = await getIdempotent(idemCtx, requestHash, client);
          if (cached) {
            await client.query("COMMIT");
            if ("conflict" in cached) {
              return reply.status(422).send({
                error: "IdempotencyConflict",
                message: "Idempotency-Key ya usada con diferente payload",
                statusCode: 422,
                timestamp: new Date().toISOString(),
              });
            }
            return reply.status(cached.status).send(cached.body);
          }
        }

        const { rows } = await client.query(
          "SELECT disponible FROM stock WHERE producto_id = $1 FOR UPDATE",
          [productoId]
        );

        if (rows.length === 0) {
          await rollbackTransaction(client);
          return reply.status(404).send({
            error: "NotFound",
            message: `Stock no encontrado para producto ${productoId}`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        const nuevoDisponible = rows[0].disponible + delta;
        if (nuevoDisponible < 0) {
          await rollbackTransaction(client);
          return reply.status(409).send({
            error: "Conflict",
            message: `El ajuste resultaría en stock negativo (actual: ${rows[0].disponible}, delta: ${delta})`,
            statusCode: 409,
            timestamp: new Date().toISOString(),
          });
        }
        if (ajusteDesbordaInteger(rows[0].disponible, delta)) {
          await rollbackTransaction(client);
          return reply.status(400).send({
            error: "ValidationError",
            message:
              `El ajuste desborda el máximo entero de stock (máximo 2147483647, ` +
              `actual: ${rows[0].disponible}, delta: ${delta})`,
            statusCode: 400,
            timestamp: new Date().toISOString(),
          });
        }

        const { rows: updated } = await client.query<StockDbRow>(
          `UPDATE stock SET disponible = disponible + $1, actualizado_en = NOW()
           WHERE producto_id = $2
           RETURNING ${STOCK_SELECT_COLUMNS}`,
          [delta, productoId]
        );

        await client.query(
          `INSERT INTO movimientos_stock (producto_id, tipo, delta, motivo)
           VALUES ($1, 'ajuste', $2, $3)`,
          [productoId, delta, motivo]
        );

        const correlationId =
          (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();
        await publishEvent(
          EVENTS.STOCK_AJUSTADO,
          { productoId, delta, motivo },
          correlationId,
          client
        );

        const responseBody = { data: mapStockItem(updated[0]) };
        if (idemCtx) {
          await saveIdempotent(idemCtx, requestHash, 200, responseBody, client);
        }
        await registrarAlertaSiCorresponde(
          productoId,
          updated[0].sku,
          updated[0].disponible,
          client
        );
        await client.query("COMMIT");
        committed = true;

        return responseBody;
      } catch (err) {
        if (!committed) await rollbackTransaction(client);
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // GET /api/v1/stock/:productoId/movimientos
  app.get(
    "/:productoId/movimientos",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["stock"],
        summary: "Historial de movimientos de stock de un producto",
        params: {
          type: "object",
          properties: { productoId: { type: "string", format: "uuid" } },
          required: ["productoId"],
        },
        querystring: {
          type: "object",
          properties: {
            page: { type: "integer", minimum: 1, default: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100, default: 20 },
          },
        },
      },
    },
    async (req) => {
      const { productoId } = req.params as { productoId: string };
      const { page = 1, pageSize = 20 } = req.query as {
        page?: number;
        pageSize?: number;
      };
      const offset = (page - 1) * pageSize;

      const { rows } = await pool.query<MovimientoDbRow>(
        `SELECT ${MOVIMIENTO_SELECT_COLUMNS}
         FROM movimientos_stock
         WHERE producto_id = $1
         ORDER BY creado_en DESC, id DESC
         LIMIT $2 OFFSET $3`,
        [productoId, pageSize, offset]
      );

      const { rows: count } = await pool.query(
        "SELECT COUNT(*) AS total FROM movimientos_stock WHERE producto_id = $1",
        [productoId]
      );

      return {
        data: rows.map(mapMovimientoStock),
        meta: {
          total: Number(count[0].total),
          page,
          pageSize,
          totalPages: Math.ceil(Number(count[0].total) / pageSize),
        },
      };
    }
  );
}
