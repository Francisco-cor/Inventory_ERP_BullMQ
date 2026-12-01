import { readFile, readdir } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { resetAuthCache } from "@erp/auth";

// ALLOW_DEV_AUTH es una decisión de seguridad: el bypass debe exigir el flag
// explícito, NODE_ENV=development y ausencia de claves. Se ejercita a través
// del borde HTTP real (Fastify + PostgreSQL migrado), no solo de la función.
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

const ADMIN_KEY = "d".repeat(40);
process.env.NODE_ENV = "development";
process.env.ALLOW_DEV_AUTH = "true";
delete process.env.ADMIN_API_KEY;
delete process.env.API_KEYS;
delete process.env.JWT_SECRET;
process.env.REDIS_HOST = "127.0.0.1";
process.env.REDIS_PORT = "6399";

async function applyMigrations(pool: pg.Pool): Promise<void> {
  const migrationsDir = new URL("../../migrations/", import.meta.url);
  const files = (await readdir(migrationsDir))
    .filter((file) => file.endsWith(".sql") && !file.endsWith("_down.sql"))
    .sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationsDir), "utf8");
    await pool.query(sql);
  }
}

describe("svc-ordenes — ALLOW_DEV_AUTH (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let db: pg.Pool;
  let app: FastifyInstance;
  let pool: { end(): Promise<void> };

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    db = new pg.Pool({ connectionString: container.getConnectionUri() });
    await applyMigrations(db);

    process.env.DATABASE_URL = container.getConnectionUri();
    const Fastify = (await import("fastify")).default;
    const { ordenesRoutes } = await import("../../src/routes/ordenes.js");
    const poolModule = await import("../../src/db/pool.js");
    pool = poolModule.pool as unknown as { end(): Promise<void> };

    const instance = Fastify();
    await instance.register(ordenesRoutes, { prefix: "/api/v1/ordenes" });
    await instance.ready();
    app = instance;

    resetAuthCache();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end().catch(() => undefined);
    await db?.end();
    await container?.stop();
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetAuthCache();
  });

  it("bypasses authentication in development with the explicit flag", async () => {
    process.env.NODE_ENV = "development";
    process.env.ALLOW_DEV_AUTH = "true";
    delete process.env.ADMIN_API_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
    resetAuthCache();

    const response = await app.inject({ method: "GET", url: "/api/v1/ordenes" });
    expect(response.statusCode).toBe(200);
  });

  it("fails closed in development when the flag is absent", async () => {
    process.env.NODE_ENV = "development";
    delete process.env.ALLOW_DEV_AUTH;
    resetAuthCache();

    const response = await app.inject({ method: "GET", url: "/api/v1/ordenes" });
    expect(response.statusCode).toBe(401);
  });

  it("never enables the bypass in production, even with the flag set", async () => {
    process.env.NODE_ENV = "production";
    process.env.ALLOW_DEV_AUTH = "true";
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    resetAuthCache();

    const anonymous = await app.inject({ method: "GET", url: "/api/v1/ordenes" });
    expect(anonymous.statusCode).toBe(401);

    const authenticated = await app.inject({
      method: "GET",
      url: "/api/v1/ordenes",
      headers: { "x-api-key": ADMIN_KEY },
    });
    expect(authenticated.statusCode).toBe(200);
  });
});
