-- Rollback: 008_currency
-- Service: svc-productos

BEGIN;

ALTER TABLE productos DROP CONSTRAINT IF EXISTS productos_moneda_iso_check;
ALTER TABLE productos DROP COLUMN IF EXISTS moneda;

COMMIT;
