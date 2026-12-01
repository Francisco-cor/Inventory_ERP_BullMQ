import { createLogger } from "@erp/logger";
import { pool } from "../db/pool.js";
import { buildObsRetentionStatements, RECEIPTS_RETENTION_DAYS } from "./retention-policy.js";

const log = createLogger({ service: "svc-obs" });

const RETENTION_DAYS = Number(process.env.RETENTION_DAYS ?? 90);

export async function runRetention(): Promise<number> {
  let total = 0;
  const remove = async (sql: string, params: unknown[] = []): Promise<void> => {
    const { rowCount } = await pool.query(sql, params);
    total += rowCount ?? 0;
  };

  for (const statement of buildObsRetentionStatements(RETENTION_DAYS, RECEIPTS_RETENTION_DAYS)) {
    await remove(statement.sql, statement.params);
  }

  if (total > 0) {
    log.info(`[retention:obs] deleted ${total} rows (retention ${RETENTION_DAYS}d)`);
    await pool.query("VACUUM (VERBOSE) event_log").catch(() => void 0);
  }
  return total;
}

let timer: NodeJS.Timeout | null = null;

export function startRetentionJob(): void {
  if (timer) return;
  setTimeout(
    () => void runRetention().catch((e) => log.error({ err: e }, "[retention:obs] failed")),
    10_000
  );
  timer = setInterval(
    () => void runRetention().catch((e) => log.error({ err: e }, "[retention:obs] failed")),
    24 * 60 * 60 * 1000
  );
  log.info(
    `[retention:obs] scheduled every 24h (events ${RETENTION_DAYS}d, receipts ${RECEIPTS_RETENTION_DAYS}d)`
  );
}
export async function stopRetentionJob(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
