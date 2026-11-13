-- Migration: 009_order_cancellations
-- Service: svc-stock
-- Tracks cancellations that may arrive before orden.creada. The stock consumer
-- uses this projection to avoid reserving inventory for an already-cancelled
-- order, which would leave an orphan reservation forever.

BEGIN;

CREATE TABLE IF NOT EXISTS ordenes_canceladas (
  orden_id      UUID PRIMARY KEY,
  registrada_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ordenes_canceladas_registrada
  ON ordenes_canceladas (registrada_en);

COMMIT;
