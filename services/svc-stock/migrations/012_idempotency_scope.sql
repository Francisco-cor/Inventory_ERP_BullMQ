-- Migration: 012_idempotency_scope
-- Service: svc-stock
-- Scope idempotency keys by operation and actor instead of globally.

BEGIN;

ALTER TABLE idempotency_keys
  ADD COLUMN IF NOT EXISTS actor_id TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
ALTER TABLE idempotency_keys
  ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY (scope, actor_id, key);

CREATE INDEX IF NOT EXISTS idx_idempotency_actor
  ON idempotency_keys (actor_id, scope, expires_at);

COMMIT;
