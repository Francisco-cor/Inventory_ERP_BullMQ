import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createMigrator } from "@erp/db-migrate";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "../../migrations");

const migrations = [
  { version: "001_initial", file: "001_initial.sql", downFile: "001_initial_down.sql" },
  { version: "002_idempotency", file: "002_idempotency.sql", downFile: "002_idempotency_down.sql" },
  { version: "003_outbox", file: "003_outbox.sql", downFile: "003_outbox_down.sql" },
  { version: "004_indexes", file: "004_indexes.sql", downFile: "004_indexes_down.sql" },
  {
    version: "005_outbox_leases",
    file: "005_outbox_leases.sql",
    downFile: "005_outbox_leases_down.sql",
  },
  {
    version: "006_outbox_deliveries",
    file: "006_outbox_deliveries.sql",
    downFile: "006_outbox_deliveries_down.sql",
  },
  {
    version: "007_catalog_read_model",
    file: "007_catalog_read_model.sql",
    downFile: "007_catalog_read_model_down.sql",
  },
  {
    version: "008_outbox_schema_version",
    file: "008_outbox_schema_version.sql",
    downFile: "008_outbox_schema_version_down.sql",
  },
  {
    version: "009_retention_indexes",
    file: "009_retention_indexes.sql",
    downFile: "009_retention_indexes_down.sql",
  },
  {
    version: "010_idempotency_scope",
    file: "010_idempotency_scope.sql",
    downFile: "010_idempotency_scope_down.sql",
  },
  {
    version: "011_order_lifecycle",
    file: "011_order_lifecycle.sql",
    downFile: "011_order_lifecycle_down.sql",
  },
  {
    version: "012_catalog_currency_unit",
    file: "012_catalog_currency_unit.sql",
    downFile: "012_catalog_currency_unit_down.sql",
  },
  {
    version: "013_catalog_event_buffer",
    file: "013_catalog_event_buffer.sql",
    downFile: "013_catalog_event_buffer_down.sql",
  },
];

const migrator = createMigrator({ migrations, migrationsDir, lockKey: 1002 });

export const runMigrations = migrator.runMigrations;
export const rollbackLastMigration = migrator.rollbackLastMigration;
export const validateChecksums = migrator.validateChecksums;
