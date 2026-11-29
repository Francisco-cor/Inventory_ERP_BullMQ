-- Down migration: 013_catalog_event_buffer
-- Service: svc-ordenes

BEGIN;

DROP INDEX IF EXISTS idx_catalogo_pendientes_recibido;
DROP INDEX IF EXISTS idx_catalogo_pendientes_producto;
DROP TABLE IF EXISTS catalogo_eventos_pendientes;

COMMIT;
