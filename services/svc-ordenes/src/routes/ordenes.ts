import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { publishEvent, EVENTS } from "../events/publisher.js";
import { CrearOrdenSchema } from "../domain/orden.schema.js";
import { type EstadoOrden, puedeTransicionar, describir } from "../domain/orden.statemachine.js";
import { requireAuth, requireRole } from "../plugins/auth.js";
import { canonicalizarLineasDesdeCatalogoLocal } from "../catalog/catalog-read-model.js";
import { toEventTimestamp } from "../domain/orden-event.js";
import {
  CatalogProjectionMismatchError,
  CatalogProjectionNotReadyError,
} from "../catalog/catalog-policy.js";
import {
  getIdempotent,
  hashBody,
  lockIdempotencyKey,
  removeExpiredIdempotencyKey,
  saveIdempotent,
} from "../plugins/idempotency.js";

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
            estado: { type: "string", enum: ["pendiente", "confirmada", "cancelada"] },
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
        `SELECT o.id, o.estado, o.total, o.creada_en, o.actualizada_en,
                json_agg(json_build_object(
                  'productoId', l.producto_id,
                  'sku', l.sku,
                  'cantidad', l.cantidad,
                  'precioUnitario', l.precio_unitario,
                  'subtotal', l.subtotal
                )) FILTER (WHERE l.orden_id IS NOT NULL) AS lineas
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
        data: ordenes,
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

      const { rows } = await pool.query(
        `SELECT o.id, o.estado, o.total, o.creada_en, o.actualizada_en,
                json_agg(json_build_object(
                  'productoId', l.producto_id,
                  'sku', l.sku,
                  'cantidad', l.cantidad,
                  'precioUnitario', l.precio_unitario,
                  'subtotal', l.subtotal
                )) FILTER (WHERE l.orden_id IS NOT NULL) AS lineas
         FROM ordenes o
         LEFT JOIN lineas_orden l ON l.orden_id = o.id
         WHERE o.id = $1
         GROUP BY o.id`,
        [id]
      );

      if (rows.length === 0) {
        return reply.status(404).send({
          error: "NotFound",
          message: `Orden ${id} no encontrada`,
          statusCode: 404,
          timestamp: new Date().toISOString(),
        });
      }

      return { data: rows[0] };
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
                },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      // Idempotency-Key handling
      const idemKey = (req.headers["idempotency-key"] as string | undefined)?.trim();
      let requestHash = "";
      if (idemKey) {
        if (idemKey.length < 8 || idemKey.length > 64) {
          return reply.status(400).send({
            error: "ValidationError",
            message: "Idempotency-Key debe tener entre 8 y 64 caracteres",
            statusCode: 400,
            timestamp: new Date().toISOString(),
          });
        }
        requestHash = hashBody(req.body);
      }

      const parsed = CrearOrdenSchema.safeParse(req.body);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
          .join("; ");
        return reply.status(400).send({
          error: "ValidationError",
          message,
          statusCode: 400,
          timestamp: new Date().toISOString(),
        });
      }

      let lineas: Array<(typeof parsed.data.lineas)[number] & { versionPrecio: number }>;
      try {
        lineas = await canonicalizarLineasDesdeCatalogoLocal(parsed.data.lineas);
      } catch (err) {
        if (err instanceof CatalogProjectionMismatchError) {
          return reply.status(409).send({
            error: "CatalogConflict",
            message: err.message,
            statusCode: 409,
            timestamp: new Date().toISOString(),
          });
        }
        if (err instanceof CatalogProjectionNotReadyError) {
          return reply.status(503).send({
            error: "CatalogProjectionNotReady",
            message: "La proyección local de catálogo aún no está disponible. Intente de nuevo.",
            statusCode: 503,
            timestamp: new Date().toISOString(),
          });
        }
        throw err;
      }
      const total =
        Math.round(lineas.reduce((sum, l) => sum + l.cantidad * l.precioUnitario, 0) * 100) / 100;
      const ordenId = randomUUID();
      const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        if (idemKey) {
          await lockIdempotencyKey(client, idemKey);
          await removeExpiredIdempotencyKey(idemKey, client);
          const cached = await getIdempotent(idemKey, requestHash, client);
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
            return reply.status(cached.status === 201 ? 200 : cached.status).send(cached.body);
          }
        }

        const { rows } = await client.query(
          `INSERT INTO ordenes (id, estado, total) VALUES ($1, 'pendiente', $2) RETURNING *`,
          [ordenId, total]
        );
        const orden = rows[0];

        for (const linea of lineas) {
          await client.query(
            `INSERT INTO lineas_orden
               (orden_id, producto_id, sku, cantidad, precio_unitario, version_precio)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              ordenId,
              linea.productoId,
              linea.sku,
              linea.cantidad,
              linea.precioUnitario,
              linea.versionPrecio,
            ]
          );
        }

        // Outbox: publish dentro de la misma tx (fail-safe)
        await publishEvent(
          EVENTS.ORDEN_CREADA,
          {
            orden: {
              id: ordenId,
              estado: "pendiente",
              lineas,
              total,
              creadaEn: toEventTimestamp(orden.creada_en),
              actualizadaEn: toEventTimestamp(orden.actualizada_en),
            },
          },
          correlationId,
          client
        );

        const responseBody = { data: orden };
        if (idemKey) {
          await saveIdempotent(idemKey, requestHash, 201, responseBody, client);
        }
        await client.query("COMMIT");
        return reply.status(201).send(responseBody);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // POST /api/v1/ordenes/:id/cancelar
  app.post(
    "/:id/cancelar",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["ordenes"],
        summary: "Cancelar una orden pendiente",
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
      const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();

      const idemKey = (req.headers["idempotency-key"] as string | undefined)?.trim();
      let requestHash = "";
      if (idemKey) {
        if (idemKey.length < 8 || idemKey.length > 64) {
          return reply.status(400).send({
            error: "ValidationError",
            message: "Idempotency-Key debe tener entre 8 y 64 caracteres",
            statusCode: 400,
            timestamp: new Date().toISOString(),
          });
        }
        requestHash = hashBody({ ordenId: id, motivo: motivo ?? null });
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        if (idemKey) {
          await lockIdempotencyKey(client, idemKey);
          await removeExpiredIdempotencyKey(idemKey, client);
          const cached = await getIdempotent(idemKey, requestHash, client);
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

        const { rows: current } = await client.query(
          "SELECT estado FROM ordenes WHERE id = $1 FOR UPDATE",
          [id]
        );

        if (current.length === 0) {
          await client.query("ROLLBACK");
          return reply.status(404).send({
            error: "NotFound",
            message: `Orden ${id} no encontrada`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        const estadoActual = current[0].estado as EstadoOrden;
        if (!puedeTransicionar(estadoActual, "cancelada")) {
          await client.query("ROLLBACK");
          return reply.status(409).send({
            error: "Conflict",
            message: `No se puede cancelar la orden. ${describir(estadoActual)}`,
            statusCode: 409,
            timestamp: new Date().toISOString(),
          });
        }

        const { rows } = await client.query(
          `UPDATE ordenes SET estado = 'cancelada', actualizada_en = NOW()
           WHERE id = $1 AND estado = $2
           RETURNING *`,
          [id, estadoActual]
        );

        if (rows.length === 0) {
          await client.query("ROLLBACK");
          return reply.status(409).send({
            error: "Conflict",
            message: `Estado de la orden cambió durante el procesamiento. Intente de nuevo.`,
            statusCode: 409,
            timestamp: new Date().toISOString(),
          });
        }

        await publishEvent(EVENTS.ORDEN_CANCELADA, { ordenId: id, motivo }, correlationId, client);

        const responseBody = { data: rows[0] };
        if (idemKey) {
          await saveIdempotent(idemKey, requestHash, 200, responseBody, client);
        }
        await client.query("COMMIT");
        return responseBody;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  );
}
