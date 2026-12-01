import { readFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { buildObsRetentionStatements } from "../../src/jobs/retention-policy.js";

// Retención de `ordenes_sla`: las pendientes son estado vivo y nunca se borran;
// las resueltas fuera de la ventana sí. Se ejecuta el SQL real sobre el esquema
// migrado para detectar drift entre política y tablas.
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

describe("svc-obs — retención de ordenes_sla (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  const PENDIENTE_VIEJA = randomUUID();
  const RESUELTA_VIEJA = randomUUID();
  const RESUELTA_RECIENTE = randomUUID();

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    await applyMigrations(pool);

    await pool.query(
      `INSERT INTO ordenes_sla (orden_id, creada_en, resuelta_en, estado_sla) VALUES
         ($1, NOW() - INTERVAL '200 days', NULL, 'pendiente'),
         ($2, NOW() - INTERVAL '200 days', NOW() - INTERVAL '150 days', 'confirmada'),
         ($3, NOW() - INTERVAL '2 days', NOW() - INTERVAL '1 day', 'cancelada')`,
      [PENDIENTE_VIEJA, RESUELTA_VIEJA, RESUELTA_RECIENTE]
    );
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  it("purges resolved SLA rows outside the window but never pending ones", async () => {
    for (const statement of buildObsRetentionStatements(90, 30)) {
      await pool.query(statement.sql, statement.params);
    }

    const { rows } = await pool.query(
      "SELECT orden_id, estado_sla FROM ordenes_sla ORDER BY creada_en"
    );
    expect(rows).toEqual([
      { orden_id: PENDIENTE_VIEJA, estado_sla: "pendiente" },
      { orden_id: RESUELTA_RECIENTE, estado_sla: "cancelada" },
    ]);
  });
});
