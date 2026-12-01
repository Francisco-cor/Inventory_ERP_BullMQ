import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { pool, rollbackTransaction } from "../db/pool.js";
import { publishEvent } from "../events/publisher.js";
import { CrearProductoSchema, ActualizarProductoSchema } from "../domain/producto.schema.js";
import { buildProductoUpdatePlan, UnknownProductoFieldError } from "../domain/producto-update.js";
import {
  toProductoActualizadoEvent,
  toProductoCreadoEvent,
  toProductoEliminadoEvent,
} from "../domain/producto-event.js";
import {
  mapProducto,
  PRODUCTO_SELECT_COLUMNS,
  type ProductoDbRow,
} from "../domain/producto.mapper.js";
import { requireAuth, requireRole } from "../plugins/auth.js";
import { config } from "../config.js";

export async function productosRoutes(app: FastifyInstance) {
  // GET /api/v1/productos
  app.get(
    "/",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["productos"],
        summary: "Listar todos los productos activos",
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

      const { rows } = await pool.query<ProductoDbRow>(
        `SELECT ${PRODUCTO_SELECT_COLUMNS}
         FROM productos
         WHERE activo = true
         ORDER BY creado_en DESC, id DESC
         LIMIT $1 OFFSET $2`,
        [pageSize, offset]
      );

      const { rows: count } = await pool.query(
        "SELECT COUNT(*) AS total FROM productos WHERE activo = true"
      );

      return {
        data: rows.map(mapProducto),
        meta: {
          total: Number(count[0].total),
          page,
          pageSize,
          totalPages: Math.ceil(Number(count[0].total) / pageSize),
        },
      };
    }
  );

  // GET /api/v1/productos/:id
  app.get(
    "/:id",
    {
      preHandler: [requireAuth],
      schema: {
        tags: ["productos"],
        summary: "Obtener un producto por ID",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const { rows } = await pool.query<ProductoDbRow>(
        `SELECT ${PRODUCTO_SELECT_COLUMNS} FROM productos WHERE id = $1`,
        [id]
      );

      if (rows.length === 0) {
        return reply.status(404).send({
          error: "NotFound",
          message: `Producto ${id} no encontrado`,
          statusCode: 404,
          timestamp: new Date().toISOString(),
        });
      }

      return { data: mapProducto(rows[0]) };
    }
  );

  // POST /api/v1/productos
  app.post(
    "/",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["productos"],
        summary: "Crear un nuevo producto",
        body: {
          type: "object",
          required: ["sku", "nombre", "precio"],
          properties: {
            sku: { type: "string", minLength: 1, maxLength: 100 },
            nombre: { type: "string", minLength: 1, maxLength: 255 },
            descripcion: { type: "string", maxLength: 2000 },
            precio: { type: "number", minimum: 0, maximum: 99_999_999.99 },
            unidad: { type: "string", minLength: 1, maxLength: 50 },
          },
        },
      },
    },
    async (req, reply) => {
      const parsed = CrearProductoSchema.safeParse(req.body);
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

      const { sku, nombre, descripcion, precio, unidad } = parsed.data;
      const id = randomUUID();
      const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `INSERT INTO productos (id, sku, nombre, descripcion, precio, moneda, unidad)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [id, sku, nombre, descripcion ?? null, precio, config.ERP_CURRENCY, unidad]
        );
        const producto = rows[0];
        await publishEvent(
          "producto.creado",
          toProductoCreadoEvent(producto),
          correlationId,
          client
        );
        await client.query("COMMIT");
        return reply
          .header("Location", `/api/v1/productos/${id}`)
          .status(201)
          .send({ data: mapProducto(producto as ProductoDbRow) });
      } catch (err) {
        await rollbackTransaction(client);
        // 23505 = unique_violation. El único UNIQUE de productos es el SKU:
        // devolver 409 (conflicto de dominio) en vez del 500 genérico.
        if ((err as { code?: string }).code === "23505") {
          return reply.status(409).send({
            error: "Conflict",
            message: `Ya existe un producto con el SKU '${sku}'`,
            statusCode: 409,
            timestamp: new Date().toISOString(),
          });
        }
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // PATCH /api/v1/productos/:id
  app.patch(
    "/:id",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["productos"],
        summary: "Actualizar un producto",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
        body: {
          type: "object",
          properties: {
            nombre: { type: "string", minLength: 1, maxLength: 255 },
            descripcion: { type: "string", maxLength: 2000 },
            precio: { type: "number", minimum: 0, maximum: 99_999_999.99 },
            unidad: { type: "string", minLength: 1, maxLength: 50 },
            activo: { type: "boolean" },
          },
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const parsed = ActualizarProductoSchema.safeParse(req.body);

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

      const cambios = parsed.data;
      let plan: ReturnType<typeof buildProductoUpdatePlan>;
      try {
        plan = buildProductoUpdatePlan(cambios);
      } catch (err) {
        if (err instanceof UnknownProductoFieldError) {
          return reply.status(400).send({
            error: "ValidationError",
            message: err.message,
            statusCode: 400,
            timestamp: new Date().toISOString(),
          });
        }
        throw err;
      }
      const { columns } = plan;
      const values: unknown[] = [...plan.values];
      const setClauses = columns.map((col, index) => `${col} = $${index + 1}`);
      const idPlaceholder = columns.length + 1;

      if (setClauses.length === 0) {
        return reply.status(400).send({
          error: "ValidationError",
          message: "No hay campos para actualizar",
          statusCode: 400,
          timestamp: new Date().toISOString(),
        });
      }

      values.push(id);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query(
          `UPDATE productos SET ${setClauses.join(", ")} WHERE id = $${idPlaceholder} RETURNING *`,
          values
        );

        if (rows.length === 0) {
          await rollbackTransaction(client);
          return reply.status(404).send({
            error: "NotFound",
            message: `Producto ${id} no encontrado`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        await publishEvent(
          "producto.actualizado",
          toProductoActualizadoEvent(
            id,
            cambios,
            (rows[0] as ProductoDbRow).actualizado_en,
            (rows[0] as ProductoDbRow).moneda
          ),
          (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID(),
          client
        );

        await client.query("COMMIT");
        return { data: mapProducto(rows[0] as ProductoDbRow) };
      } catch (err) {
        await rollbackTransaction(client);
        throw err;
      } finally {
        client.release();
      }
    }
  );

  // DELETE /api/v1/productos/:id
  app.delete(
    "/:id",
    {
      preHandler: [requireAuth, requireRole("admin", "operador")],
      schema: {
        tags: ["productos"],
        summary: "Desactivar (soft delete) un producto",
        params: {
          type: "object",
          properties: { id: { type: "string", format: "uuid" } },
          required: ["id"],
        },
      },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const correlationId = (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const { rows } = await client.query<{ id: string; actualizado_en: Date | string }>(
          `UPDATE productos SET activo = false
           WHERE id = $1 AND activo = true
           RETURNING id, actualizado_en`,
          [id]
        );

        if (rows.length === 0) {
          await rollbackTransaction(client);
          return reply.status(404).send({
            error: "NotFound",
            message: `Producto ${id} no encontrado o ya estaba inactivo`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        await publishEvent(
          "producto.eliminado",
          toProductoEliminadoEvent(id, rows[0].actualizado_en),
          correlationId,
          client
        );
        await client.query("COMMIT");
        return reply.status(204).send();
      } catch (err) {
        await rollbackTransaction(client);
        throw err;
      } finally {
        client.release();
      }
    }
  );
}
