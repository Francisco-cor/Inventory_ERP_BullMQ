-- Rollback: 012_idempotency_scope
-- Service: svc-stock

BEGIN;

DROP INDEX IF EXISTS idx_idempotency_actor;
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY (key);
ALTER TABLE idempotency_keys DROP COLUMN IF EXISTS actor_id;

COMMIT;
