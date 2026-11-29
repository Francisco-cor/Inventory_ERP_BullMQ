-- Migration: 010_idempotency_scope
-- Service: svc-ordenes
-- Idempotency keys are scoped by operation and actor. Before this migration a
-- single key was global: two API keys reusing the same key received each
-- other's cached response, and create/cancel shared the same namespace.

BEGIN;

ALTER TABLE idempotency_keys
  ADD COLUMN IF NOT EXISTS actor_id TEXT NOT NULL DEFAULT 'legacy';

UPDATE idempotency_keys SET scope = 'legacy' WHERE scope IS NULL OR scope = 'ordenes';

ALTER TABLE idempotency_keys DROP CONSTRAINT IF EXISTS idempotency_keys_pkey;
ALTER TABLE idempotency_keys
  ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY (scope, actor_id, key);

CREATE INDEX IF NOT EXISTS idx_idempotency_actor
  ON idempotency_keys (actor_id, scope, expires_at);

COMMIT;
