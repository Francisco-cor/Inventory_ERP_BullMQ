import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";

export interface MigrationDef {
  version: string;
  file: string;
  downFile?: string;
  checksum?: string;
}

export interface MigratorOptions {
  /**
   * Explicit migration list. When omitted, `discoverMigrations(migrationsDir)`
   * derives it from the `*.sql` files on disk (excluding `*_down.sql`).
   */
  migrations?: MigrationDef[];
  migrationsDir: string;
  /** Advisory lock key (int). Use distinct per service. Default 0x4d495247 (MIGR). */
  lockKey?: number;
  /** Seconds to wait for the advisory lock and for DDL locks. Default 15. */
  lockTimeoutSeconds?: number;
}

const DEFAULT_LOCK_TIMEOUT_SECONDS = 15;

/**
 * Discovers migrations in `migrationsDir`: `NNN_name.sql` files sorted by name,
 * excluding rollback files (`*_down.sql`). A rollback file is attached as
 * `downFile` when `<version>_down.sql` exists. The version is the file name
 * without the `.sql` extension, matching the identifiers already recorded in
 * `schema_migrations`.
 */
export function discoverMigrations(migrationsDir: string): MigrationDef[] {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".sql"))
    .filter((entry) => !entry.name.endsWith("_down.sql"))
    .map((entry) => entry.name)
    .sort()
    .map((file) => {
      const version = file.slice(0, -".sql".length);
      const downFile = `${version}_down.sql`;
      return existsSync(join(migrationsDir, downFile))
        ? { version, file, downFile }
        : { version, file };
    });
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

/**
 * Migration files were historically written with their own BEGIN/COMMIT. The
 * migrator now owns the transaction (SQL + schema_migrations INSERT), so those
 * standalone transaction-control statements must not be sent to PostgreSQL.
 *
 * The function only removes lines that consist exclusively of transaction
 * control, and it tracks dollar-quoted blocks so a PL/pgSQL BEGIN/COMMIT inside
 * a function body is preserved. Line numbers are kept stable for SQL errors.
 */
export function sanitizeMigrationSql(sql: string): string {
  let dollarTag: string | null = null;
  return sql
    .split(/\r?\n/)
    .map((line) => {
      if (dollarTag) {
        if (line.includes(dollarTag)) dollarTag = null;
        return line;
      }

      if (/^\s*(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION)\s*;?\s*$/i.test(line)) {
        return `-- [migrate] transaction control owned by migrator: ${line.trim()}`;
      }

      const tags = line.match(/\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$/g);
      if (tags && tags.length % 2 === 1) {
        dollarTag = tags[tags.length - 1] ?? null;
      }
      return line;
    })
    .join("\n");
}

function isLockTimeoutError(err: unknown): boolean {
  const code = (err as { code?: string } | undefined)?.code;
  return code === "55P03" || code === "57014";
}

/**
 * Shared migrator with advisory lock + checksum validation.
 * Usage per service:
 *   const migrator = createMigrator({ migrationsDir, lockKey: 0x50524f44 });
 *   await migrator.runMigrations(client);
 */
export function createMigrator(opts: MigratorOptions) {
  const {
    migrations = discoverMigrations(opts.migrationsDir),
    migrationsDir,
    lockKey = 0x4d495247,
    lockTimeoutSeconds = DEFAULT_LOCK_TIMEOUT_SECONDS,
  } = opts;

  async function ensureMigrationsTable(client: Client): Promise<void> {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     VARCHAR(255) PRIMARY KEY,
        aplicada_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        checksum    VARCHAR(64)
      )
    `);
    // Add checksum column if missing (for existing DBs)
    await client.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name='schema_migrations' AND column_name='checksum'
        ) THEN
          ALTER TABLE schema_migrations ADD COLUMN checksum VARCHAR(64);
        END IF;
      END
      $$;
    `);
  }

  async function withAdvisoryLock<T>(client: Client, fn: () => Promise<T>): Promise<T> {
    // lock_timeout also covers pg_advisory_lock and DDL lock acquisition.
    await client.query(`SET lock_timeout = '${lockTimeoutSeconds}s'`);
    try {
      await client.query("SELECT pg_advisory_lock($1)", [lockKey]);
    } catch (err) {
      if (isLockTimeoutError(err)) {
        throw new Error(
          `[migrate] Timed out after ${lockTimeoutSeconds}s waiting for migration lock ${lockKey}. ` +
            `Another process is probably migrating this database. Do not start the service until it finishes.`,
          { cause: err }
        );
      }
      throw err;
    }

    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [lockKey]).catch(() => undefined);
    }
  }

  /**
   * Applies one migration and its schema_migrations row atomically. If the SQL
   * fails, PostgreSQL rolls back the whole transaction, so no DDL is left
   * applied without a recorded version.
   */
  async function applyMigration(
    client: Client,
    version: string,
    sql: string,
    checksum: string
  ): Promise<void> {
    await client.query("BEGIN");
    try {
      await client.query(`SET LOCAL lock_timeout = '${lockTimeoutSeconds}s'`);
      await client.query(sanitizeMigrationSql(sql));
      await client.query("INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)", [
        version,
        checksum,
      ]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `[migrate] Migration ${version} failed and was rolled back (no DDL or ` +
          `schema_migrations row was left behind): ${message}`,
        { cause: err }
      );
    }
  }

  async function runMigrations(client: Client): Promise<void> {
    await withAdvisoryLock(client, async () => {
      await ensureMigrationsTable(client);

      for (const migration of migrations) {
        const filePath = join(migrationsDir, migration.file);
        const sql = readFileSync(filePath, "utf-8");
        // Checksums are computed over the raw file (including legacy BEGIN/COMMIT)
        // so databases migrated by older versions keep validating.
        const checksum = sha256(sql);

        const { rows } = await client.query(
          "SELECT version, checksum FROM schema_migrations WHERE version = $1",
          [migration.version]
        );

        if (rows.length > 0) {
          const existing = rows[0].checksum as string | null;
          if (existing && existing !== checksum) {
            throw new Error(
              `[migrate] Checksum mismatch for ${migration.version}: expected ${existing}, got ${checksum}. ` +
                `File was modified after being applied — create a new migration instead.`
            );
          }
          if (!existing) {
            // Backfill checksum for old rows
            await client.query("UPDATE schema_migrations SET checksum = $2 WHERE version = $1", [
              migration.version,
              checksum,
            ]);
          }
          console.log(
            `[migrate] Skipping ${migration.version} (already applied, checksum ${checksum.slice(0, 8)})`
          );
          continue;
        }

        console.log(
          `[migrate] Applying ${migration.version} (checksum ${checksum.slice(0, 8)})...`
        );
        await applyMigration(client, migration.version, sql, checksum);
        console.log(`[migrate] Applied ${migration.version}`);
      }
    });
  }

  async function rollbackLastMigration(client: Client, steps = 1): Promise<void> {
    await withAdvisoryLock(client, async () => {
      await ensureMigrationsTable(client);
      const { rows } = await client.query<{ version: string }>(
        "SELECT version FROM schema_migrations ORDER BY aplicada_en DESC LIMIT $1",
        [steps]
      );
      for (const { version } of rows) {
        const migration = migrations.find((m) => m.version === version);
        if (!migration?.downFile) throw new Error(`No down file for ${version}`);
        console.log(`[migrate] Rolling back ${version}...`);
        const sql = readFileSync(join(migrationsDir, migration.downFile), "utf-8");
        await client.query("BEGIN");
        try {
          await client.query(`SET LOCAL lock_timeout = '${lockTimeoutSeconds}s'`);
          await client.query(sanitizeMigrationSql(sql));
          await client.query("DELETE FROM schema_migrations WHERE version = $1", [version]);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw new Error(`[migrate] Rollback of ${version} failed and was rolled back`, {
            cause: err,
          });
        }
        console.log(`[migrate] Rolled back ${version}`);
      }
    });
  }

  async function validateChecksums(client: Client): Promise<void> {
    await ensureMigrationsTable(client);
    for (const migration of migrations) {
      const sql = readFileSync(join(migrationsDir, migration.file), "utf-8");
      const checksum = sha256(sql);
      const { rows } = await client.query(
        "SELECT checksum FROM schema_migrations WHERE version = $1",
        [migration.version]
      );
      if (rows.length > 0 && rows[0].checksum && rows[0].checksum !== checksum) {
        throw new Error(`Checksum mismatch for ${migration.version}`);
      }
    }
    console.log("[migrate] All checksums valid");
  }

  return { runMigrations, rollbackLastMigration, validateChecksums };
}
