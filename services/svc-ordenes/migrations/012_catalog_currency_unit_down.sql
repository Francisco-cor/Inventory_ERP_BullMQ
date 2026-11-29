-- Rollback: 012_catalog_currency_unit
-- Service: svc-ordenes

BEGIN;

ALTER TABLE catalogo_productos DROP CONSTRAINT IF EXISTS catalogo_productos_moneda_iso_check;
ALTER TABLE catalogo_productos
  DROP COLUMN IF EXISTS unidad,
  DROP COLUMN IF EXISTS moneda;

COMMIT;
