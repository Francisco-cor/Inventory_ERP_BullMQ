-- Migration: 006_outbox_schema_version
-- Service: svc-productos
-- Stores the contract version at write time and schedules retries with backoff.

BEGIN;

ALTER TABLE outbox
  ADD COLUMN IF NOT EXISTS schema_version VARCHAR(20) NOT NULL DEFAULT '1.0';

ALTER TABLE outbox_deliveries
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outbox_deliveries_retry_ready
  ON outbox_deliveries (next_attempt_at, created_at)
  WHERE published_at IS NULL AND estado = 'pending';

COMMIT;
