import { createLogger } from "@erp/logger";
import { pool } from "../db/pool.js";
import {
  buildStockRetentionStatements,
  RECEIPTS_RETENTION_DAYS,
} from "../domain/retention-policy.js";

const log = createLogger({ service: "svc-stock" });

const RETENTION_DAYS = Number(process.env.RETENTION_DAYS ?? 90);

export async function runRetention(): Promise<number> {
  let total = 0;
  const remove = async (sql: string, params: unknown[] = []): Promise<void> => {
    const { rowCount } = await pool.query(sql, params);
    total += rowCount ?? 0;
  };

  // movimientos_stock is the inventory ledger: deleting it breaks the audit
  // trail and makes sum(delta) diverge from the aggregate. Archive it outside
  // the service (or add an explicit archive table) before enabling any purge.
  for (const statement of buildStockRetentionStatements(RETENTION_DAYS, RECEIPTS_RETENTION_DAYS)) {
    await remove(statement.sql, statement.params);
  }

  if (total > 0) log.info(`[retention:stock] deleted ${total} rows`);
  return total;
}

let timer: NodeJS.Timeout | null = null;
export function startRetentionJob(): void {
  if (timer) return;
  setTimeout(
    () => void runRetention().catch((e) => log.error({ err: e }, "[retention:stock] failed")),
    10_000
  );
  timer = setInterval(
    () => void runRetention().catch((e) => log.error({ err: e }, "[retention:stock] failed")),
    24 * 60 * 60 * 1000
  );
  log.info(
    `[retention:stock] scheduled every 24h (retention ${RETENTION_DAYS}d, receipts ${RECEIPTS_RETENTION_DAYS}d)`
  );
}
export async function stopRetentionJob(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
