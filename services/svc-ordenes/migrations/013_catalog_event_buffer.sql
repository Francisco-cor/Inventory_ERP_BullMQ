-- Migration: 013_catalog_event_buffer
-- Service: svc-ordenes
-- Buffers producto.actualizado/producto.eliminado events that arrive before
-- producto.creado. Replaying them right after the projection row is created
-- keeps the read model converged instead of retrying into the DLQ and losing
-- the change. See services/svc-ordenes/src/events/consumer.ts.

BEGIN;

CREATE TABLE IF NOT EXISTS catalogo_eventos_pendientes (
  event_id        UUID PRIMARY KEY,
  producto_id     UUID NOT NULL,
  nombre_evento   VARCHAR(100) NOT NULL,
  payload         JSONB NOT NULL,
  event_timestamp TIMESTAMPTZ NOT NULL,
  recibido_en     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT catalogo_eventos_pendientes_nombre_check
    CHECK (nombre_evento IN ('producto.actualizado', 'producto.eliminado'))
);

CREATE INDEX IF NOT EXISTS idx_catalogo_pendientes_producto
  ON catalogo_eventos_pendientes (producto_id, event_timestamp, event_id);

CREATE INDEX IF NOT EXISTS idx_catalogo_pendientes_recibido
  ON catalogo_eventos_pendientes (recibido_en);

COMMIT;
