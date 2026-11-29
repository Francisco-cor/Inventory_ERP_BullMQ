-- Rollback: 011_order_lifecycle
-- Service: svc-ordenes
-- PostgreSQL cannot remove enum values; the down migration only removes the
-- columns added by this migration. Recreate the type in a maintenance window
-- if a full rollback is required.

BEGIN;

DROP INDEX IF EXISTS idx_ordenes_estado_creada;
ALTER TABLE lineas_orden DROP COLUMN IF EXISTS unidad;
ALTER TABLE ordenes
  DROP COLUMN IF EXISTS cancelada_por,
  DROP COLUMN IF EXISTS motivo_cancelacion,
  DROP COLUMN IF EXISTS cancelada_en,
  DROP COLUMN IF EXISTS entregada_en,
  DROP COLUMN IF EXISTS enviada_en;
ALTER TABLE ordenes DROP CONSTRAINT IF EXISTS ordenes_moneda_iso_check;
ALTER TABLE ordenes DROP COLUMN IF EXISTS moneda;

COMMIT;
