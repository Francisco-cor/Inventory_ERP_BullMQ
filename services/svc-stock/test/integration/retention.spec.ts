import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { buildStockRetentionStatements } from "../../src/domain/retention-policy.js";

// La purga de `ordenes_canceladas` solo puede validarse contra el esquema real:
// el SQL de retención debe ejecutarse sin errores y borrar únicamente las filas
// fuera de la ventana. El ledger (`movimientos_stock`) nunca se toca.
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

describe("svc-stock — retención de ordenes_canceladas (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  const OLD_ORDEN = randomUUID();
  const FRESH_ORDEN = randomUUID();
  const PRODUCTO = randomUUID();

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    await applyMigrations(pool);

    await pool.query(
      `INSERT INTO ordenes_canceladas (orden_id, registrada_en) VALUES
         ($1, NOW() - INTERVAL '120 days'),
         ($2, NOW() - INTERVAL '1 day')`,
      [OLD_ORDEN, FRESH_ORDEN]
    );
    await pool.query(
      `INSERT INTO movimientos_stock (producto_id, tipo, delta, motivo)
       VALUES ($1, 'ajuste', 5, 'ledger que debe sobrevivir')`,
      [PRODUCTO]
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it("purges only cancelled orders outside the window and keeps the ledger", async () => {
    for (const statement of buildStockRetentionStatements(90, 30)) {
      await pool.query(statement.sql, statement.params);
    }

    const { rows } = await pool.query(
      "SELECT orden_id FROM ordenes_canceladas ORDER BY registrada_en"
    );
    expect(rows.map((row) => row.orden_id)).toEqual([FRESH_ORDEN]);

    const { rows: ledger } = await pool.query(
      "SELECT COUNT(*)::int AS total FROM movimientos_stock"
    );
    expect(ledger[0].total).toBe(1);
  });

  it("is safe to run twice (idempotent DELETE)", async () => {
    for (const statement of buildStockRetentionStatements(90, 30)) {
      await pool.query(statement.sql, statement.params);
    }

    const { rows } = await pool.query("SELECT COUNT(*)::int AS total FROM ordenes_canceladas");
    expect(rows[0].total).toBe(1);
  });
});
