-- Migration: 006_outbox_schema_version (down)
-- Service: svc-productos

BEGIN;

DROP INDEX IF EXISTS idx_outbox_deliveries_retry_ready;

ALTER TABLE outbox_deliveries
  DROP COLUMN IF EXISTS next_attempt_at;

ALTER TABLE outbox
  DROP COLUMN IF EXISTS schema_version;

COMMIT;
