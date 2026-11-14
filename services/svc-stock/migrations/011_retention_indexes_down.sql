BEGIN;

DROP INDEX IF EXISTS idx_eventos_emitidos_emitido_en;
DROP INDEX IF EXISTS idx_eventos_recibidos_recibido_en;

DROP INDEX IF EXISTS idx_outbox_published_at;
DROP INDEX IF EXISTS idx_outbox_failed_created_at;
DROP INDEX IF EXISTS idx_outbox_dlq_failed_at;

COMMIT;
