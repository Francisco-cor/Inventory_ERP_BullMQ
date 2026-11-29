import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createMigrator } from "@erp/db-migrate";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "../../migrations");

const migrations = [
  { version: "001_initial", file: "001_initial.sql", downFile: "001_initial_down.sql" },
  { version: "002_alertas", file: "002_alertas.sql", downFile: "002_alertas_down.sql" },
  {
    version: "003_alertas_unique",
    file: "003_alertas_unique.sql",
    downFile: "003_alertas_unique_down.sql",
  },
  {
    version: "004_idempotency",
    file: "004_idempotency.sql",
    downFile: "004_idempotency_down.sql",
  },
  { version: "005_outbox", file: "005_outbox.sql", downFile: "005_outbox_down.sql" },
  { version: "006_indexes", file: "006_indexes.sql", downFile: "006_indexes_down.sql" },
  {
    version: "007_outbox_leases",
    file: "007_outbox_leases.sql",
    downFile: "007_outbox_leases_down.sql",
  },
  {
    version: "008_outbox_deliveries",
    file: "008_outbox_deliveries.sql",
    downFile: "008_outbox_deliveries_down.sql",
  },
  {
    version: "009_order_cancellations",
    file: "009_order_cancellations.sql",
    downFile: "009_order_cancellations_down.sql",
  },
  {
    version: "010_outbox_schema_version",
    file: "010_outbox_schema_version.sql",
    downFile: "010_outbox_schema_version_down.sql",
  },
  {
    version: "011_retention_indexes",
    file: "011_retention_indexes.sql",
    downFile: "011_retention_indexes_down.sql",
  },
  {
    version: "012_idempotency_scope",
    file: "012_idempotency_scope.sql",
    downFile: "012_idempotency_scope_down.sql",
  },
  {
    version: "013_reservation_lifecycle",
    file: "013_reservation_lifecycle.sql",
    downFile: "013_reservation_lifecycle_down.sql",
  },
];

const migrator = createMigrator({ migrations, migrationsDir, lockKey: 1003 });

export const runMigrations = migrator.runMigrations;
export const rollbackLastMigration = migrator.rollbackLastMigration;
export const validateChecksums = migrator.validateChecksums;
