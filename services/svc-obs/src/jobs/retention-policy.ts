export interface RetentionStatement {
  sql: string;
  params: unknown[];
}

export const RECEIPTS_RETENTION_DAYS = 30;

/**
 * Política de retención de svc-obs. `ordenes_sla` se purga solo cuando ya no
 * está pendiente: las pendientes son el estado vivo del SLA y nunca deben
 * borrarse por antigüedad.
 */
export function buildObsRetentionStatements(
  retentionDays: number,
  receiptsRetentionDays = RECEIPTS_RETENTION_DAYS
): RetentionStatement[] {
  return [
    {
      sql: `DELETE FROM event_log WHERE emitido_en < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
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
      sql: `DELETE FROM ordenes_sla
            WHERE estado_sla <> 'pendiente'
              AND COALESCE(resuelta_en, creada_en) < NOW() - INTERVAL '1 day' * $1`,
      params: [retentionDays],
    },
    {
      sql: `DELETE FROM eventos_recibidos WHERE recibido_en < NOW() - INTERVAL '1 day' * $1`,
      params: [receiptsRetentionDays],
    },
  ];
}
