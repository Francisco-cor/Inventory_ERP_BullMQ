import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import {
  CANCELADA_POR_SAGA_STOCK,
  cancelarOrdenPorStockInsuficiente,
} from "../../src/domain/cancellation.js";

const ORDEN_PENDIENTE = "11111111-1111-4111-8111-111111111001";
const ORDEN_CONFIRMADA = "11111111-1111-4111-8111-111111111002";

describe("svc-ordenes — cancelación por stock insuficiente (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    await pool.query(`
      CREATE TABLE ordenes (
        id UUID PRIMARY KEY,
        estado VARCHAR(20) NOT NULL,
        creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        actualizada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        cancelada_en TIMESTAMPTZ,
        motivo_cancelacion TEXT,
        cancelada_por TEXT
      );
      INSERT INTO ordenes (id, estado) VALUES
        ('${ORDEN_PENDIENTE}', 'pendiente'),
        ('${ORDEN_CONFIRMADA}', 'confirmada');
    `);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it("persists cancelada_en, motivo_cancelacion and cancelada_por", async () => {
    const client = await pool.connect();
    try {
      const audit = await cancelarOrdenPorStockInsuficiente(
        client,
        ORDEN_PENDIENTE,
        "Stock insuficiente para SKU SKU-001"
      );

      expect(audit).not.toBeNull();
      expect(audit!.canceladaEn).toBeInstanceOf(Date);
    } finally {
      client.release();
    }

    const { rows } = await pool.query(
      `SELECT estado, cancelada_en, motivo_cancelacion, cancelada_por
       FROM ordenes WHERE id = $1`,
      [ORDEN_PENDIENTE]
    );
    expect(rows[0].estado).toBe("cancelada");
    expect(rows[0].cancelada_en).not.toBeNull();
    expect(rows[0].motivo_cancelacion).toBe("Stock insuficiente para SKU SKU-001");
    expect(rows[0].cancelada_por).toBe(CANCELADA_POR_SAGA_STOCK);
  });

  it("does not cancel an order that is no longer pendiente", async () => {
    const client = await pool.connect();
    try {
      const audit = await cancelarOrdenPorStockInsuficiente(
        client,
        ORDEN_CONFIRMADA,
        "Stock insuficiente para SKU SKU-001"
      );
      expect(audit).toBeNull();
    } finally {
      client.release();
    }

    const { rows } = await pool.query("SELECT estado, cancelada_por FROM ordenes WHERE id = $1", [
      ORDEN_CONFIRMADA,
    ]);
    expect(rows[0].estado).toBe("confirmada");
    expect(rows[0].cancelada_por).toBeNull();
  });
});
