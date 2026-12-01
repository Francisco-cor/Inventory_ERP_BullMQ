import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createMigrator } from "@erp/db-migrate";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(__dirname, "../../migrations");

const migrations = [
  { version: "001_initial", file: "001_initial.sql", downFile: "001_initial_down.sql" },
  { version: "002_outbox", file: "002_outbox.sql", downFile: "002_outbox_down.sql" },
  { version: "003_indexes", file: "003_indexes.sql", downFile: "003_indexes_down.sql" },
  {
    version: "004_outbox_leases",
    file: "004_outbox_leases.sql",
    downFile: "004_outbox_leases_down.sql",
  },
  {
    version: "005_outbox_deliveries",
    file: "005_outbox_deliveries.sql",
    downFile: "005_outbox_deliveries_down.sql",
  },
  {
    version: "006_outbox_schema_version",
    file: "006_outbox_schema_version.sql",
    downFile: "006_outbox_schema_version_down.sql",
  },
  {
    version: "007_retention_indexes",
    file: "007_retention_indexes.sql",
    downFile: "007_retention_indexes_down.sql",
  },
  {
    version: "008_ordenes_sla_retention",
    file: "008_ordenes_sla_retention.sql",
    downFile: "008_ordenes_sla_retention_down.sql",
  },
];

const migrator = createMigrator({ migrations, migrationsDir, lockKey: 1004 });

export const runMigrations = migrator.runMigrations;
export const rollbackLastMigration = migrator.rollbackLastMigration;
export const validateChecksums = migrator.validateChecksums;
