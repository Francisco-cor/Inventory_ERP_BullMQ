import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetAuthCache } from "@erp/auth";

// Borde HTTP de svc-ordenes: todo lo que se rechaza antes de tocar PostgreSQL
// (autenticación, rol, esquema de Fastify, validación Zod) más el 404 del
// handler con el pool controlado. El pool real nunca se usa: el mock devuelve
// filas vacías para que un 404 sea determinista y rápido.
const environment = {
  NODE_ENV: process.env.NODE_ENV,
  ALLOW_DEV_AUTH: process.env.ALLOW_DEV_AUTH,
  DATABASE_URL: process.env.DATABASE_URL,
  ADMIN_API_KEY: process.env.ADMIN_API_KEY,
  API_KEYS: process.env.API_KEYS,
  JWT_SECRET: process.env.JWT_SECRET,
  REDIS_HOST: process.env.REDIS_HOST,
  REDIS_PORT: process.env.REDIS_PORT,
};

const ADMIN_KEY = "a".repeat(40);
const READ_KEY = "b".repeat(40);

process.env.NODE_ENV = "production";
delete process.env.ALLOW_DEV_AUTH;
process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/ordenes_http_spec";
process.env.ADMIN_API_KEY = ADMIN_KEY;
process.env.API_KEYS = JSON.stringify([{ kid: "readonly", key: READ_KEY, scopes: ["read"] }]);
process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
process.env.REDIS_HOST = "127.0.0.1";
process.env.REDIS_PORT = "6399";

const db = vi.hoisted(() => {
  const query = vi.fn(async () => ({ rows: [] as unknown[], rowCount: 0 }));
  const client = {
    query: vi.fn(async () => ({ rows: [] as unknown[], rowCount: 0 })),
    release: vi.fn(),
  };
  const connect = vi.fn(async () => client);
  return { query, client, connect };
});

vi.mock("../db/pool.js", () => ({
  pool: { query: db.query, connect: db.connect },
  rollbackTransaction: vi.fn(async () => undefined),
}));

const { ordenesRoutes } = await import("./ordenes.js");

const ORDEN_ID = "11111111-1111-4111-8111-111111111001";
const PRODUCTO_ID = "22222222-2222-4222-8222-222222222001";

const lineaValida = {
  productoId: PRODUCTO_ID,
  sku: "SKU-HTTP-1",
  cantidad: 1,
  precioUnitario: 10.5,
};

function buildApp() {
  const app = Fastify();
  return app.register(ordenesRoutes, { prefix: "/api/v1/ordenes" }).then(() => app);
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
  db.client.query.mockClear();
});

afterAll(() => {
  if (environment.NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = environment.NODE_ENV;
  if (environment.ALLOW_DEV_AUTH === undefined) delete process.env.ALLOW_DEV_AUTH;
  else process.env.ALLOW_DEV_AUTH = environment.ALLOW_DEV_AUTH;
  if (environment.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = environment.DATABASE_URL;
  if (environment.ADMIN_API_KEY === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = environment.ADMIN_API_KEY;
  if (environment.API_KEYS === undefined) delete process.env.API_KEYS;
  else process.env.API_KEYS = environment.API_KEYS;
  if (environment.JWT_SECRET === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = environment.JWT_SECRET;
  if (environment.REDIS_HOST === undefined) delete process.env.REDIS_HOST;
  else process.env.REDIS_HOST = environment.REDIS_HOST;
  if (environment.REDIS_PORT === undefined) delete process.env.REDIS_PORT;
  else process.env.REDIS_PORT = environment.REDIS_PORT;
  resetAuthCache();
});

describe("svc-ordenes HTTP edge", () => {
  it("returns 401 without credentials in production", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({ method: "GET", url: "/api/v1/ordenes" });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toBe("Unauthorized");
    } finally {
      await app.close();
    }
  });

  it("returns 401 for an unknown API key in production", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/ordenes",
        headers: headers("c".repeat(40)),
      });
      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("lets a read-only key read but forbids writes with 403", async () => {
    const app = await buildApp();
    try {
      const read = await app.inject({
        method: "GET",
        url: `/api/v1/ordenes/${ORDEN_ID}`,
        headers: headers(READ_KEY),
      });
      // La lectura pasa la autorización y llega al handler; el pool mockeado
      // no encuentra la orden.
      expect(read.statusCode).toBe(404);

      const write = await app.inject({
        method: "POST",
        url: "/api/v1/ordenes",
        headers: headers(READ_KEY),
        payload: { lineas: [lineaValida] },
      });
      expect(write.statusCode).toBe(403);
      expect(write.json().error).toBe("Forbidden");
    } finally {
      await app.close();
    }
  });

  it("forbids lifecycle transitions with a read-only key", async () => {
    const app = await buildApp();
    try {
      for (const accion of ["enviar", "entregar", "cancelar"]) {
        const response = await app.inject({
          method: "POST",
          url: `/api/v1/ordenes/${ORDEN_ID}/${accion}`,
          headers: headers(READ_KEY),
          ...(accion === "cancelar" ? { payload: { motivo: "test" } } : {}),
        });
        expect({ accion, status: response.statusCode }).toEqual({ accion, status: 403 });
      }
    } finally {
      await app.close();
    }
  });

  it("rejects pageSize above 100 and an invalid estado in the querystring", async () => {
    const app = await buildApp();
    try {
      const pageSize = await app.inject({
        method: "GET",
        url: "/api/v1/ordenes?pageSize=101",
        headers: headers(ADMIN_KEY),
      });
      expect(pageSize.statusCode).toBe(400);
      expect(pageSize.json().message).toMatch(/pageSize/);

      const estado = await app.inject({
        method: "GET",
        url: "/api/v1/ordenes?estado=perdida",
        headers: headers(ADMIN_KEY),
      });
      expect(estado.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("rejects a malformed UUID in params before hitting the database", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/v1/ordenes/not-a-uuid",
        headers: headers(ADMIN_KEY),
      });
      expect(response.statusCode).toBe(400);
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rejects an Idempotency-Key shorter than 8 characters", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/ordenes",
        headers: headers(ADMIN_KEY, { "idempotency-key": "short" }),
        payload: { lineas: [lineaValida] },
      });
      expect(response.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("rejects invalid bodies before touching the database", async () => {
    const app = await buildApp();
    try {
      const empty = await app.inject({
        method: "POST",
        url: "/api/v1/ordenes",
        headers: headers(ADMIN_KEY),
        payload: { lineas: [] },
      });
      expect(empty.statusCode).toBe(400);

      const malformedLine = await app.inject({
        method: "POST",
        url: "/api/v1/ordenes",
        headers: headers(ADMIN_KEY),
        payload: { lineas: [{ ...lineaValida, productoId: "nope" }] },
      });
      expect(malformedLine.statusCode).toBe(400);

      const decimals = await app.inject({
        method: "POST",
        url: "/api/v1/ordenes",
        headers: headers(ADMIN_KEY),
        payload: { lineas: [{ ...lineaValida, precioUnitario: 12.345 }] },
      });
      expect(decimals.statusCode).toBe(400);
      expect(db.connect).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 404 when the order does not exist (handler reaches the pool)", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "GET",
        url: `/api/v1/ordenes/${ORDEN_ID}`,
        headers: headers(ADMIN_KEY),
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toBe("NotFound");
      expect(db.query).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns 404 when cancelling an unknown order", async () => {
    const app = await buildApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: `/api/v1/ordenes/${ORDEN_ID}/cancelar`,
        headers: headers(ADMIN_KEY),
        payload: { motivo: "no existe" },
      });
      expect(response.statusCode).toBe(404);
      expect(db.connect).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
