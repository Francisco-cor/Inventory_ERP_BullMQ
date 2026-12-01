import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";

// El módulo importa el pool de la app (sin conectar) para publicar fuera de
// transacción; en el test siempre pasamos un cliente ya abierto.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/resolver_spec";

const { resolverAlertaStock } = await import("../../src/events/alerta-resolver.js");

const PRODUCTO = "33333333-3333-4333-8333-333333333001";
const ALERTA = "33333333-3333-4333-8333-333333333101";

describe("svc-stock — resolver alerta (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    await pool.query(`
      CREATE TABLE stock (
        producto_id UUID PRIMARY KEY,
        sku VARCHAR(100) NOT NULL,
        disponible INT NOT NULL,
        reservado INT NOT NULL DEFAULT 0
      );
      CREATE TABLE alertas_stock (
        id UUID PRIMARY KEY,
        producto_id UUID NOT NULL,
        sku VARCHAR(100) NOT NULL,
        nivel_actual INT NOT NULL,
        umbral INT NOT NULL,
        tipo VARCHAR(20) NOT NULL,
        resuelta BOOLEAN NOT NULL DEFAULT false,
        creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        resuelta_en TIMESTAMPTZ
      );
      CREATE TABLE outbox (
        id UUID PRIMARY KEY,
        nombre_evento VARCHAR(100) NOT NULL,
        payload JSONB NOT NULL,
        correlation_id UUID NOT NULL,
        schema_version VARCHAR(10) NOT NULL DEFAULT '1.0',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE eventos_emitidos (
        id UUID PRIMARY KEY,
        nombre_evento VARCHAR(100) NOT NULL,
        payload JSONB NOT NULL,
        correlation_id UUID NOT NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'emitido',
        emitido_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      INSERT INTO stock (producto_id, sku, disponible, reservado)
      VALUES ('${PRODUCTO}', 'SKU-333', 0, 0);
      INSERT INTO alertas_stock (id, producto_id, sku, nivel_actual, umbral, tipo)
      VALUES ('${ALERTA}', '${PRODUCTO}', 'SKU-333', 0, 10, 'stock_agotado');
    `);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it("refuses to close the alert while stock is still below the threshold", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await resolverAlertaStock(client, ALERTA, 10, crypto.randomUUID());
      await client.query("ROLLBACK");

      expect(result).toEqual({ kind: "below_threshold", disponible: 0, umbral: 10 });
    } finally {
      client.release();
    }

    const { rows } = await pool.query("SELECT resuelta FROM alertas_stock WHERE id = $1", [ALERTA]);
    expect(rows[0].resuelta).toBe(false);

    const { rows: outbox } = await pool.query("SELECT count(*)::int AS n FROM outbox");
    expect(outbox[0].n).toBe(0);
  });

  it("closes the alert and publishes stock.alerta.resuelta through the outbox", async () => {
    await pool.query("UPDATE stock SET disponible = 25 WHERE producto_id = $1", [PRODUCTO]);
    const client = await pool.connect();
    const correlationId = crypto.randomUUID();
    try {
      await client.query("BEGIN");
      const result = await resolverAlertaStock(client, ALERTA, 10, correlationId);
      await client.query("COMMIT");

      expect(result.kind).toBe("resolved");
      if (result.kind === "resolved") {
        expect(result.alerta.resuelta).toBe(true);
        expect(result.alerta.nivelActual).toBe(25);
      }
    } finally {
      client.release();
    }

    const { rows: outbox } = await pool.query(
      "SELECT nombre_evento, payload, correlation_id FROM outbox"
    );
    expect(outbox).toHaveLength(1);
    expect(outbox[0].nombre_evento).toBe("stock.alerta.resuelta");
    expect(outbox[0].payload).toMatchObject({
      productoId: PRODUCTO,
      sku: "SKU-333",
      disponible: 25,
      umbral: 10,
    });
    expect(outbox[0].correlation_id).toBe(correlationId);

    const { rows: emitted } = await pool.query("SELECT nombre_evento FROM eventos_emitidos");
    expect(emitted[0].nombre_evento).toBe("stock.alerta.resuelta");
  });

  it("reports an already resolved alert without publishing again", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await resolverAlertaStock(client, ALERTA, 10, crypto.randomUUID());
      await client.query("ROLLBACK");
      expect(result).toEqual({ kind: "already_resolved" });
    } finally {
      client.release();
    }

    const { rows } = await pool.query("SELECT count(*)::int AS n FROM outbox");
    expect(rows[0].n).toBe(1);
  });
});
