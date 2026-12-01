import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { discoverMigrations } from "./index.js";

const servicesDir = fileURLToPath(new URL("../../../services", import.meta.url));

const EXPECTED_VERSIONS: Record<string, string[]> = {
  "svc-ordenes": [
    "001_initial",
    "002_idempotency",
    "003_outbox",
    "004_indexes",
    "005_outbox_leases",
    "006_outbox_deliveries",
    "007_catalog_read_model",
    "008_outbox_schema_version",
    "009_retention_indexes",
    "010_idempotency_scope",
    "011_order_lifecycle",
    "012_catalog_currency_unit",
    "013_catalog_event_buffer",
  ],
  "svc-stock": [
    "001_initial",
    "002_alertas",
    "003_alertas_unique",
    "004_idempotency",
    "005_outbox",
    "006_indexes",
    "007_outbox_leases",
    "008_outbox_deliveries",
    "009_order_cancellations",
    "010_outbox_schema_version",
    "011_retention_indexes",
    "012_idempotency_scope",
    "013_reservation_lifecycle",
  ],
  "svc-productos": [
    "001_initial",
    "002_outbox",
    "003_indexes",
    "004_outbox_leases",
    "005_outbox_deliveries",
    "006_outbox_schema_version",
    "007_retention_indexes",
    "008_currency",
  ],
  "svc-obs": [
    "001_initial",
    "002_outbox",
    "003_indexes",
    "004_outbox_leases",
    "005_outbox_deliveries",
    "006_outbox_schema_version",
    "007_retention_indexes",
    "008_ordenes_sla_retention",
  ],
};

let tempDir: string | undefined;

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

describe("discoverMigrations", () => {
  it("reads *.sql files in name order, ignoring rollbacks and non-SQL files", () => {
    tempDir = mkdtempSync(join(tmpdir(), "erp-migrations-"));
    writeFileSync(join(tempDir, "002_second.sql"), "SELECT 2;");
    writeFileSync(join(tempDir, "001_first.sql"), "SELECT 1;");
    writeFileSync(join(tempDir, "001_first_down.sql"), "SELECT 1;");
    writeFileSync(join(tempDir, "003_third_down.sql"), "SELECT 3;");
    writeFileSync(join(tempDir, "notes.txt"), "not a migration");
    mkdirSync(join(tempDir, "004_nested.sql"));

    expect(discoverMigrations(tempDir)).toEqual([
      { version: "001_first", file: "001_first.sql", downFile: "001_first_down.sql" },
      { version: "002_second", file: "002_second.sql" },
    ]);
  });

  it("derives the versions already applied in every service database", () => {
    for (const [service, expected] of Object.entries(EXPECTED_VERSIONS)) {
      const migrations = discoverMigrations(join(servicesDir, service, "migrations"));
      expect(migrations.map((migration) => migration.version)).toEqual(expected);
      for (const migration of migrations) {
        expect(migration.file).toBe(`${migration.version}.sql`);
        expect(migration.downFile).toBe(`${migration.version}_down.sql`);
      }
    }
  });
});
