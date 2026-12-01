import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import {
  listarReservasActivas,
  marcarReservasLiberadas,
} from "../../src/events/reserva-queries.js";

const ORDEN = "22222222-2222-4222-8222-222222222001";
const PRODUCTO_A = "22222222-2222-4222-8222-222222222101";
const PRODUCTO_B = "22222222-2222-4222-8222-222222222102";

describe("svc-stock — replay de orden.cancelada tras el envío (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    await pool.query(`
      CREATE TABLE reservas (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        orden_id UUID NOT NULL,
        producto_id UUID NOT NULL,
        cantidad INT NOT NULL,
        estado VARCHAR(20) NOT NULL DEFAULT 'activa',
        creada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        consumida_en TIMESTAMPTZ,
        liberada_en TIMESTAMPTZ
      );
      INSERT INTO reservas (orden_id, producto_id, cantidad, estado, consumida_en)
      VALUES
        ('${ORDEN}', '${PRODUCTO_A}', 3, 'consumida', NOW()),
        ('${ORDEN}', '${PRODUCTO_B}', 2, 'activa', NULL);
    `);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it("only lists and releases reservas still activa", async () => {
    const client = await pool.connect();
    try {
      const activas = await listarReservasActivas(client, ORDEN);
      expect(activas).toEqual([{ producto_id: PRODUCTO_B, cantidad: 2 }]);

      const released = await marcarReservasLiberadas(client, ORDEN);
      expect(released).toBe(1);
    } finally {
      client.release();
    }

    const { rows } = await pool.query(
      "SELECT producto_id, estado, consumida_en, liberada_en FROM reservas ORDER BY producto_id"
    );
    const consumida = rows.find((row) => row.producto_id === PRODUCTO_A);
    const activa = rows.find((row) => row.producto_id === PRODUCTO_B);

    // La reserva consumida en el envío no se reescribe: el replay de
    // cancelación no puede fingir que la mercancía no salió.
    expect(consumida.estado).toBe("consumida");
    expect(consumida.liberada_en).toBeNull();
    expect(consumida.consumida_en).not.toBeNull();

    expect(activa.estado).toBe("liberada");
    expect(activa.liberada_en).not.toBeNull();
  });

  it("is a no-op on a second cancellation replay", async () => {
    const client = await pool.connect();
    try {
      await expect(marcarReservasLiberadas(client, ORDEN)).resolves.toBe(0);
    } finally {
      client.release();
    }
  });
});
