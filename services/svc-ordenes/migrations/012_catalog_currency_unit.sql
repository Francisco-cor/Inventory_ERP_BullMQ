-- Migration: 012_catalog_currency_unit
-- Service: svc-ordenes
-- The local catalog projection now snapshots currency and unit of measure so
-- order lines can keep the values that were valid at creation time.

BEGIN;

ALTER TABLE catalogo_productos
  ADD COLUMN IF NOT EXISTS moneda CHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS unidad VARCHAR(50) NOT NULL DEFAULT 'unidad';

ALTER TABLE catalogo_productos
  DROP CONSTRAINT IF EXISTS catalogo_productos_moneda_iso_check;
ALTER TABLE catalogo_productos
  ADD CONSTRAINT catalogo_productos_moneda_iso_check CHECK (moneda ~ '^[A-Z]{3}$');

COMMIT;
