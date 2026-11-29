-- Migration: 008_currency
-- Service: svc-productos
-- Description: ISO-4217 currency snapshot for single-currency deployments.
--              The active currency comes from ERP_CURRENCY; USD is only the
--              backfill default for rows created before this migration.

BEGIN;

ALTER TABLE productos
  ADD COLUMN IF NOT EXISTS moneda CHAR(3) NOT NULL DEFAULT 'USD';

ALTER TABLE productos
  DROP CONSTRAINT IF EXISTS productos_moneda_iso_check;

ALTER TABLE productos
  ADD CONSTRAINT productos_moneda_iso_check CHECK (moneda ~ '^[A-Z]{3}$');

COMMIT;
