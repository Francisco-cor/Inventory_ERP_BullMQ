import pg from "pg";
import { runMigrations, validateChecksums } from "./migrate.js";

const COMMAND = (process.argv[2] ?? "up").toLowerCase();

function usage(): never {
  console.error("Uso: tsx src/db/migrate-cli.ts [up|validate]");
  console.error("  up        Aplica migraciones pendientes (por defecto).");
  console.error("  validate  Verifica checksums de las migraciones ya aplicadas.");
  process.exit(2);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("[migrate-cli] DATABASE_URL no está definida.");
    process.exit(2);
  }
  if (COMMAND !== "up" && COMMAND !== "validate") usage();

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    if (COMMAND === "validate") {
      await validateChecksums(client);
    } else {
      await runMigrations(client);
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[migrate-cli] ${COMMAND} failed: ${message}`);
  process.exitCode = 1;
});
