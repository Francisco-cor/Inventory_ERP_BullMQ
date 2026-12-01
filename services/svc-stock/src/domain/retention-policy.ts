export interface RetentionStatement {
  sql: string;
  params: unknown[];
}

export const RECEIPTS_RETENTION_DAYS = 30;

/**
 * Política de retención de svc-stock. `ordenes_canceladas` solo existe para
 * bloquear reservas tardías de órdenes canceladas; pasada la ventana de replay
 * de la DLQ puede purgarse. `movimientos_stock` es el ledger y no se toca.
 */
export function buildStockRetentionStatements(
  retentionDays: number,
  receiptsRetentionDays = RECEIPTS_RETENTION_DAYS
): RetentionStatement[] {
  return [
    {
      sql: `DELETE FROM eventos_emitidos WHERE emitido_en < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM eventos_recibidos WHERE recibido_en < NOW() - INTERVAL '1 day' * $1`,
      params: [receiptsRetentionDays],
    },
    {
      sql: `DELETE FROM outbox WHERE published_at IS NOT NULL AND published_at < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM outbox WHERE estado = 'failed' AND created_at < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM outbox_delivery_dlq WHERE failed_at < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM idempotency_keys WHERE expires_at < NOW()`,
      params: [],
    },
    {
      sql: `DELETE FROM reservas
            WHERE estado IN ('liberada', 'consumida')
              AND COALESCE(consumida_en, liberada_en, creada_en) < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM alertas_stock
            WHERE resuelta = true AND resuelta_en < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM ordenes_canceladas
            WHERE registrada_en < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
  ];
}
