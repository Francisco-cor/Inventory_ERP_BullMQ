import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import { pool } from "../db/pool.js";
import { publishEvent } from "../events/publisher.js";
import { CrearProductoSchema, ActualizarProductoSchema } from "../domain/producto.schema.js";
import { toProductoCreadoEvent } from "../domain/producto-event.js";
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

      const { rows: data } = await pool.query(
        `SELECT id, sku, nombre, descripcion, precio, moneda, unidad, activo, creado_en, actualizado_en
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
        data,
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
      const { rows } = await pool.query("SELECT * FROM productos WHERE id = $1", [id]);

      if (rows.length === 0) {
        return reply.status(404).send({
          error: "NotFound",
          message: `Producto ${id} no encontrado`,
          statusCode: 404,
          timestamp: new Date().toISOString(),
        });
      }

      return { data: rows[0] };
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
        return reply.status(201).send({ data: producto });
      } catch (err) {
        await client.query("ROLLBACK");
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
      const setClauses: string[] = [];
      const values: unknown[] = [];
      let i = 1;

      for (const [key, value] of Object.entries(cambios)) {
        if (value !== undefined) {
          const col = key.replace(/([A-Z])/g, "_$1").toLowerCase();
          setClauses.push(`${col} = $${i++}`);
          values.push(value);
        }
      }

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
          `UPDATE productos SET ${setClauses.join(", ")} WHERE id = $${i} RETURNING *`,
          values
        );

        if (rows.length === 0) {
          await client.query("ROLLBACK");
          return reply.status(404).send({
            error: "NotFound",
            message: `Producto ${id} no encontrado`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        await publishEvent(
          "producto.actualizado",
          {
            productoId: id,
            cambios,
          },
          (req.headers["x-correlation-id"] as string | undefined) ?? randomUUID(),
          client
        );

        await client.query("COMMIT");
        return { data: rows[0] };
      } catch (err) {
        await client.query("ROLLBACK");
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
        const { rows } = await client.query(
          "UPDATE productos SET activo = false WHERE id = $1 AND activo = true RETURNING id",
          [id]
        );

        if (rows.length === 0) {
          await client.query("ROLLBACK");
          return reply.status(404).send({
            error: "NotFound",
            message: `Producto ${id} no encontrado o ya estaba inactivo`,
            statusCode: 404,
            timestamp: new Date().toISOString(),
          });
        }

        await publishEvent("producto.eliminado", { productoId: id }, correlationId, client);
        await client.query("COMMIT");
        return reply.status(204).send();
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    }
  );
}
