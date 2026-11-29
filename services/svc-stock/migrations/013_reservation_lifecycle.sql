-- Migration: 013_reservation_lifecycle
-- Service: svc-stock
-- Closes the reservation lifecycle (active -> consumed on shipment), makes the
-- reservation unique per order/product, and adds the indexes used by history.

BEGIN;

ALTER TABLE reservas
  ADD COLUMN IF NOT EXISTS consumida_en TIMESTAMPTZ;

ALTER TABLE movimientos_stock DROP CONSTRAINT IF EXISTS movimientos_stock_tipo_check;
ALTER TABLE movimientos_stock
  ADD CONSTRAINT movimientos_stock_tipo_check
  CHECK (tipo IN ('ingreso', 'egreso', 'reserva', 'liberacion', 'consumo', 'ajuste'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_reservas_orden_producto_activa
  ON reservas (orden_id, producto_id)
  WHERE estado = 'activa';

CREATE INDEX IF NOT EXISTS idx_movimientos_producto_creado
  ON movimientos_stock (producto_id, creado_en DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_alertas_resueltas_creada
  ON alertas_stock (resuelta, creada_en DESC, id DESC);

COMMIT;
