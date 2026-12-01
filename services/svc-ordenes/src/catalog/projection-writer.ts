import type { PoolClient } from "pg";
import { config } from "../config.js";

export interface ProductoProjectionSnapshot {
  id: string;
  sku: string;
  precio: number;
  moneda?: string | null;
  unidad?: string | null;
  activo: boolean;
}

export interface ProductoProjectionChanges {
  sku?: string | null;
  precio?: number | null;
  activo?: boolean | null;
  unidad?: string | null;
  moneda?: string | null;
}

/**
 * "missing" means the projection row does not exist yet and the caller must
 * buffer the event. "stale" means a newer source snapshot is already applied.
 */
export type ProjectionWriteResult = "applied" | "stale" | "missing";

export async function applyProductoCreado(
  client: PoolClient,
  eventId: string,
  sourceUpdatedAt: string,
  producto: ProductoProjectionSnapshot
): Promise<ProjectionWriteResult> {
  const { rowCount } = await client.query(
    `INSERT INTO catalogo_productos
       (producto_id, sku, precio, moneda, unidad, activo, version_precio, source_event_id, source_updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
     ON CONFLICT (producto_id) DO UPDATE SET
       sku = EXCLUDED.sku,
       precio = EXCLUDED.precio,
       moneda = EXCLUDED.moneda,
       unidad = EXCLUDED.unidad,
       activo = EXCLUDED.activo,
       version_precio = catalogo_productos.version_precio
         + CASE WHEN catalogo_productos.precio IS DISTINCT FROM EXCLUDED.precio THEN 1 ELSE 0 END,
       source_event_id = EXCLUDED.source_event_id,
       source_updated_at = EXCLUDED.source_updated_at,
       synced_at = NOW()
     WHERE catalogo_productos.source_updated_at <= EXCLUDED.source_updated_at`,
    [
      producto.id,
      producto.sku,
      producto.precio,
      producto.moneda ?? config.ERP_CURRENCY,
      producto.unidad ?? "unidad",
      producto.activo,
      eventId,
      sourceUpdatedAt,
    ]
  );
  return (rowCount ?? 0) > 0 ? "applied" : "stale";
}

export async function applyProductoActualizado(
  client: PoolClient,
  eventId: string,
  sourceUpdatedAt: string,
  productoId: string,
  cambios: ProductoProjectionChanges
): Promise<ProjectionWriteResult> {
  const { rows } = await client.query<{ source_updated_at: Date }>(
    "SELECT source_updated_at FROM catalogo_productos WHERE producto_id = $1 FOR UPDATE",
    [productoId]
  );
  if (rows.length === 0) return "missing";
  if (new Date(rows[0].source_updated_at) >= new Date(sourceUpdatedAt)) return "stale";

  await client.query(
    `UPDATE catalogo_productos
     SET sku = COALESCE($2, sku),
         precio = COALESCE($3, precio),
         activo = COALESCE($4, activo),
         unidad = COALESCE($5, unidad),
         moneda = COALESCE($6, moneda),
         version_precio = version_precio +
           CASE WHEN $3 IS NOT NULL AND precio IS DISTINCT FROM $3 THEN 1 ELSE 0 END,
         source_event_id = $7, source_updated_at = $8, synced_at = NOW()
     WHERE producto_id = $1`,
    [
      productoId,
      cambios.sku ?? null,
      cambios.precio ?? null,
      cambios.activo ?? null,
      cambios.unidad ?? null,
      cambios.moneda ?? null,
      eventId,
      sourceUpdatedAt,
    ]
  );
  return "applied";
}

export async function applyProductoEliminado(
  client: PoolClient,
  eventId: string,
  sourceUpdatedAt: string,
  productoId: string
): Promise<ProjectionWriteResult> {
  const { rows } = await client.query<{ source_updated_at: Date }>(
    "SELECT source_updated_at FROM catalogo_productos WHERE producto_id = $1 FOR UPDATE",
    [productoId]
  );
  if (rows.length === 0) return "missing";
  if (new Date(rows[0].source_updated_at) >= new Date(sourceUpdatedAt)) return "stale";

  await client.query(
    `UPDATE catalogo_productos
     SET activo = false, source_event_id = $2, source_updated_at = $3, synced_at = NOW()
     WHERE producto_id = $1`,
    [productoId, eventId, sourceUpdatedAt]
  );
  return "applied";
}
