import { readFile, readdir } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";

// svc-productos debe sellar cada fila con ERP_CURRENCY y reenviar esa moneda en
// `producto.actualizado`, para que la proyección de órdenes no dependa de un
// fallback fijo (corrección de W1). El test usa la app real contra PostgreSQL.
const environment = {
  NODE_ENV: process.env.NODE_ENV,
  ALLOW_DEV_AUTH: process.env.ALLOW_DEV_AUTH,
  DATABASE_URL: process.env.DATABASE_URL,
  ADMIN_API_KEY: process.env.ADMIN_API_KEY,
  API_KEYS: process.env.API_KEYS,
  JWT_SECRET: process.env.JWT_SECRET,
  ERP_CURRENCY: process.env.ERP_CURRENCY,
  REDIS_HOST: process.env.REDIS_HOST,
  REDIS_PORT: process.env.REDIS_PORT,
};

process.env.NODE_ENV = "development";
process.env.ALLOW_DEV_AUTH = "true";
delete process.env.ADMIN_API_KEY;
delete process.env.API_KEYS;
delete process.env.JWT_SECRET;
process.env.ERP_CURRENCY = "MXN";
process.env.REDIS_HOST = "127.0.0.1";
process.env.REDIS_PORT = "6399";

async function applyMigrations(pool: pg.Pool, migrationsDir: URL): Promise<void> {
  const files = (await readdir(migrationsDir))
    .filter((file) => file.endsWith(".sql") && !file.endsWith("_down.sql"))
    .sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationsDir), "utf8");
    await pool.query(sql);
  }
}

interface AppLike {
  inject(options: {
    method: string;
    url: string;
    payload?: unknown;
  }): Promise<{ statusCode: number; json(): unknown }>;
  close(): Promise<void>;
}

describe("svc-productos — moneda desde ERP_CURRENCY (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let db: pg.Pool;
  let app: AppLike;
  let pool: { end(): Promise<void> };

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    db = new pg.Pool({ connectionString: container.getConnectionUri() });
    await applyMigrations(db, new URL("../../migrations/", import.meta.url));

    process.env.DATABASE_URL = container.getConnectionUri();
    const Fastify = (await import("fastify")).default;
    const { productosRoutes } = await import("../../src/routes/productos.js");
    const poolModule = await import("../../src/db/pool.js");
    pool = poolModule.pool as unknown as { end(): Promise<void> };

    const instance = Fastify();
    await instance.register(productosRoutes, { prefix: "/api/v1/productos" });
    await instance.ready();
    app = instance;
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
  });

  it("stamps ERP_CURRENCY on create and returns it over HTTP", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/productos",
      payload: { sku: "MONEDA-1", nombre: "Producto moneda", precio: 10.5, unidad: "pza" },
    });

    expect(response.statusCode).toBe(201);
    const data = (response.json() as { data: { id: string; moneda: string } }).data;
    expect(data.moneda).toBe("MXN");

    const { rows } = await db.query("SELECT moneda FROM productos WHERE id = $1", [data.id]);
    expect(rows[0].moneda).toBe("MXN");
  });

  it("propagates the row currency in producto.actualizado", async () => {
    const { rows: created } = await db.query(
      "SELECT id FROM productos WHERE sku = 'MONEDA-1' LIMIT 1"
    );
    const productoId = created[0].id as string;

    const response = await app.inject({
      method: "PATCH",
      url: `/api/v1/productos/${productoId}`,
      payload: { precio: 12.25 },
    });
    expect(response.statusCode).toBe(200);

    const { rows } = await db.query(
      `SELECT payload FROM outbox
       WHERE nombre_evento = 'producto.actualizado'
       ORDER BY created_at DESC LIMIT 1`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payload).toMatchObject({
      productoId,
      cambios: { precio: 12.25, moneda: "MXN" },
    });
  });
});
