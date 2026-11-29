-- Rollback: 013_reservation_lifecycle
-- Service: svc-stock

BEGIN;

DROP INDEX IF EXISTS idx_alertas_resueltas_creada;
DROP INDEX IF EXISTS idx_movimientos_producto_creado;
DROP INDEX IF EXISTS idx_reservas_orden_producto_activa;
ALTER TABLE movimientos_stock DROP CONSTRAINT IF EXISTS movimientos_stock_tipo_check;
ALTER TABLE movimientos_stock
  ADD CONSTRAINT movimientos_stock_tipo_check
  CHECK (tipo IN ('ingreso', 'egreso', 'reserva', 'liberacion', 'ajuste'));
ALTER TABLE reservas DROP COLUMN IF EXISTS consumida_en;

COMMIT;
