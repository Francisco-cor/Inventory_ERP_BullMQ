import { createLogger } from "@erp/logger";
import { pool } from "../db/pool.js";

const log = createLogger({ service: "svc-stock" });

const RETENTION_DAYS = Number(process.env.RETENTION_DAYS ?? 90);
const IDEMPOTENCY_RETENTION_DAYS = 30;

export async function runRetention(): Promise<number> {
  let total = 0;
  const remove = async (sql: string, params: unknown[] = []): Promise<void> => {
    const { rowCount } = await pool.query(sql, params);
    total += rowCount ?? 0;
  };

  await remove(`DELETE FROM eventos_emitidos WHERE emitido_en < NOW() - INTERVAL '1 day' * $1`, [
    RETENTION_DAYS,
  ]);
  await remove(`DELETE FROM eventos_recibidos WHERE recibido_en < NOW() - INTERVAL '1 day' * $1`, [
    IDEMPOTENCY_RETENTION_DAYS,
  ]);
  await remove(
    `DELETE FROM outbox WHERE published_at IS NOT NULL AND published_at < NOW() - INTERVAL '1 day' * $1`,
    [RETENTION_DAYS]
  );
  await remove(
    `DELETE FROM outbox WHERE estado = 'failed' AND created_at < NOW() - INTERVAL '1 day' * $1`,
    [RETENTION_DAYS]
  );
  await remove(`DELETE FROM outbox_delivery_dlq WHERE failed_at < NOW() - INTERVAL '1 day' * $1`, [
    RETENTION_DAYS,
  ]);
  await remove(`DELETE FROM idempotency_keys WHERE expires_at < NOW()`);
  // movimientos_stock is the inventory ledger: deleting it breaks the audit
  // trail and makes sum(delta) diverge from the aggregate. Archive it outside
  // the service (or add an explicit archive table) before enabling any purge.
  await remove(
    `DELETE FROM reservas
     WHERE estado IN ('liberada', 'consumida')
       AND COALESCE(consumida_en, liberada_en, creada_en)
           < NOW() - INTERVAL '1 day' * $1`,
    [RETENTION_DAYS]
  );
  await remove(
    `DELETE FROM alertas_stock
     WHERE resuelta = true AND resuelta_en < NOW() - INTERVAL '1 day' * $1`,
    [RETENTION_DAYS]
  );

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
    `[retention:stock] scheduled every 24h (retention ${RETENTION_DAYS}d, receipts ${IDEMPOTENCY_RETENTION_DAYS}d)`
  );
}
export async function stopRetentionJob(): Promise<void> {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
