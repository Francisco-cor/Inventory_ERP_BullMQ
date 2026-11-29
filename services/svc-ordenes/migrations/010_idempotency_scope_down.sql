-- Rollback: 010_idempotency_scope
-- Service: svc-ordenes
-- NOTE: rolling back can collide if two scopes reused the same key while this
-- migration was active. The down migration is provided for development only.

BEGIN;

DROP INDEX IF EXISTS idx_idempotency_actor;
ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
ALTER TABLE idempotency_keys ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY (key);
ALTER TABLE idempotency_keys DROP COLUMN IF EXISTS actor_id;

COMMIT;
