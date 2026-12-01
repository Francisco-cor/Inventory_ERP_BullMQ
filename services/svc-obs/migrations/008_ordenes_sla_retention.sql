-- Migration: 008_ordenes_sla_retention
-- Service: svc-obs
-- Índice para purgar órdenes SLA ya resueltas. Las pendientes quedan fuera
-- del índice parcial: son el estado vivo y la retención nunca las borra.

BEGIN;

CREATE INDEX IF NOT EXISTS idx_ordenes_sla_retention
  ON ordenes_sla (COALESCE(resuelta_en, creada_en))
  WHERE estado_sla <> 'pendiente';

COMMIT;
