import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthCache } from "@erp/auth";

// Borde HTTP de svc-productos: autenticación, roles, esquema y la allow-list
// del PATCH. El pool simula la fila actualizada para comprobar el SQL que se
// construye sin depender de PostgreSQL.
const environment = {
  NODE_ENV: process.env.NODE_ENV,
  ALLOW_DEV_AUTH: process.env.ALLOW_DEV_AUTH,
  DATABASE_URL: process.env.DATABASE_URL,
  ADMIN_API_KEY: process.env.ADMIN_API_KEY,
  API_KEYS: process.env.API_KEYS,
  JWT_SECRET: process.env.JWT_SECRET,
  REDIS_HOST: process.env.REDIS_HOST,
  REDIS_PORT: process.env.REDIS_PORT,
  ERP_CURRENCY: process.env.ERP_CURRENCY,
};

const ADMIN_KEY = "a".repeat(40);
const READ_KEY = "b".repeat(40);
const PRODUCTO_ID = "44444444-4444-4444-8444-444444444001";

process.env.NODE_ENV = "production";
delete process.env.ALLOW_DEV_AUTH;
process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/productos_http_spec";
process.env.ADMIN_API_KEY = ADMIN_KEY;
process.env.API_KEYS = JSON.stringify([{ kid: "readonly", key: READ_KEY, scopes: ["read"] }]);
process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
process.env.REDIS_HOST = "127.0.0.1";
process.env.REDIS_PORT = "6399";
process.env.ERP_CURRENCY = "EUR";

const db = vi.hoisted(() => {
  const productoRow = {
    id: "44444444-4444-4444-8444-444444444001",
    sku: "SKU-HTTP-1",
    nombre: "Producto HTTP",
    descripcion: null,
    precio: "10.50",
    moneda: "EUR",
    unidad: "pza",
    activo: true,
    creado_en: new Date("2026-01-01T00:00:00.000Z"),
    actualizado_en: new Date("2026-01-01T00:00:00.000Z"),
  };

  const clientQuery = vi.fn(async (sql: string) => {
    if (sql.startsWith("UPDATE productos SET")) {
      return { rows: [productoRow], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });

  const query = vi.fn(async () => ({ rows: [] as unknown[], rowCount: 0 }));
  const client = { query: clientQuery, release: vi.fn() };
  const connect = vi.fn(async () => client);

  return { productoRow, query, clientQuery, client, connect };
});

vi.mock("../db/pool.js", () => ({
  pool: { query: db.query, connect: db.connect },
  rollbackTransaction: vi.fn(async () => undefined),
}));

const { productosRoutes } = await import("./productos.js");

function buildApp() {
  const app = Fastify();
  return app.register(productosRoutes, { prefix: "/api/v1/productos" }).then(() => app);
}

function headers(key?: string, extra: Record<string, string> = {}) {
  return key ? { "x-api-key": key, ...extra } : extra;
}

beforeAll(() => {
  resetAuthCache();
});

beforeEach(() => {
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

describe("svc-productos HTTP edge", () => {
  it("returns 401 without credentials in production", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/productos" });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toBe("Unauthorized");
    } finally {
      await app.close();
    }
  });

  it("lets a read-only key read but forbids create, update and delete", async () => {
    const app = await buildApp();
    try {
      const read = await app.inject({
        method: "GET",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(READ_KEY),
      });
      expect(read.statusCode).toBe(404);

      const create = await app.inject({
        method: "POST",
        url: "/api/v1/productos",
        headers: headers(READ_KEY),
        payload: { sku: "SKU-NEW", nombre: "Nuevo", precio: 1 },
      });
      expect(create.statusCode).toBe(403);

      const update = await app.inject({
        method: "PATCH",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(READ_KEY),
        payload: { nombre: "Cambiado" },
      });
      expect(update.statusCode).toBe(403);

      const remove = await app.inject({
        method: "DELETE",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(READ_KEY),
      });
      expect(remove.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it("rejects pageSize above 100 and a malformed UUID in params", async () => {
    const app = await buildApp();
    try {
      const pageSize = await app.inject({
        method: "GET",
        url: "/api/v1/productos?pageSize=101",
        headers: headers(ADMIN_KEY),
      });
      expect(pageSize.statusCode).toBe(400);
      expect(pageSize.json().message).toMatch(/pageSize/);

      const uuid = await app.inject({
        method: "GET",
        url: "/api/v1/productos/not-a-uuid",
        headers: headers(ADMIN_KEY),
      });
      expect(uuid.statusCode).toBe(400);
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rejects an empty PATCH made only of unknown fields", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
        payload: { stock: 5 },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().message).toMatch(/No hay campos para actualizar/);
      expect(db.connect).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("keeps unknown PATCH fields out of the UPDATE (allow-list)", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "PATCH",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
        payload: { nombre: "Actualizado", stock: 5, moneda: "USD" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().data.nombre).toBe("Producto HTTP");

      const updateCall = db.clientQuery.mock.calls.find(([sql]) =>
        String(sql).startsWith("UPDATE productos SET")
      );
      expect(updateCall).toBeDefined();
      const [sql] = updateCall!;
      expect(String(sql)).toContain("nombre = $1");
      expect(String(sql)).not.toMatch(/stock|moneda/);
    } finally {
      await app.close();
    }
  });

  it("rejects invalid PATCH values before the handler", async () => {
    const app = await buildApp();
    try {
      const negative = await app.inject({
        method: "PATCH",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
        payload: { precio: -1 },
      });
      expect(negative.statusCode).toBe(400);

      const longName = await app.inject({
        method: "PATCH",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
        payload: { nombre: "x".repeat(256) },
      });
      expect(longName.statusCode).toBe(400);
      expect(db.connect).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 404 when the product does not exist", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/productos/${PRODUCTO_ID}`,
        headers: headers(ADMIN_KEY),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toBe("NotFound");
    } finally {
      await app.close();
    }
  });
});
