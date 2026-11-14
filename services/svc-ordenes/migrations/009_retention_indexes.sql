-- Migration: 009_retention_indexes
-- Service: svc-ordenes

BEGIN;

CREATE INDEX IF NOT EXISTS idx_eventos_emitidos_emitido_en ON eventos_emitidos (emitido_en);
CREATE INDEX IF NOT EXISTS idx_eventos_recibidos_recibido_en ON eventos_recibidos (recibido_en);

CREATE INDEX IF NOT EXISTS idx_outbox_published_at ON outbox (published_at) WHERE published_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_failed_created_at ON outbox (created_at) WHERE estado = 'failed';
CREATE INDEX IF NOT EXISTS idx_outbox_dlq_failed_at ON outbox_delivery_dlq (failed_at);

COMMIT;
