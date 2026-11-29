-- Migration: 011_order_lifecycle
-- Service: svc-ordenes
-- Adds the shipment/delivery states and the snapshots needed for a portable,
-- auditable order history. The enum values are added in this transaction and
-- only used by later requests (PostgreSQL requires the value to be committed
-- before it can be used).

BEGIN;

ALTER TYPE estado_orden ADD VALUE IF NOT EXISTS 'enviada';
ALTER TYPE estado_orden ADD VALUE IF NOT EXISTS 'entregada';

ALTER TABLE ordenes
  ADD COLUMN IF NOT EXISTS moneda CHAR(3) NOT NULL DEFAULT 'USD';
ALTER TABLE ordenes
  DROP CONSTRAINT IF EXISTS ordenes_moneda_iso_check;
ALTER TABLE ordenes
  ADD CONSTRAINT ordenes_moneda_iso_check CHECK (moneda ~ '^[A-Z]{3}$');

ALTER TABLE ordenes
  ADD COLUMN IF NOT EXISTS enviada_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS entregada_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelada_en TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS motivo_cancelacion TEXT,
  ADD COLUMN IF NOT EXISTS cancelada_por VARCHAR(128);

ALTER TABLE lineas_orden
  ADD COLUMN IF NOT EXISTS unidad VARCHAR(50) NOT NULL DEFAULT 'unidad';

CREATE INDEX IF NOT EXISTS idx_ordenes_estado_creada
  ON ordenes (estado, creada_en DESC, id DESC);

COMMIT;
