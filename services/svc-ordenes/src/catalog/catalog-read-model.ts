import { pool } from "../db/pool.js";
import type { CrearOrdenDTO } from "../domain/orden.schema.js";
import {
  CatalogProjectionMismatchError,
  canonicalizarDesdeProyeccion,
  CatalogProjectionNotReadyError,
  CatalogProjectionStaleError,
  CatalogUnknownProductError,
  type CatalogSnapshot,
} from "./catalog-policy.js";

const PROJECTION_WAIT_MS = Math.max(0, Number(process.env.CATALOG_PROJECTION_WAIT_MS ?? 1_500));
const PROJECTION_RETRY_MS = Math.max(25, Number(process.env.CATALOG_PROJECTION_RETRY_MS ?? 100));
// 0 disables the freshness bound: an idle product (no source updates) is not
// stale. Deployments with regular catalog churn can set a positive bound.
const MAX_STALENESS_MS = Math.max(0, Number(process.env.CATALOG_MAX_STALENESS_MS ?? 0));

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function canonicalizarLineasDesdeCatalogoLocal(
  lineas: CrearOrdenDTO["lineas"]
): Promise<
  Array<
    CrearOrdenDTO["lineas"][number] & { versionPrecio: number; unidad?: string; moneda?: string }
  >
> {
  const deadline = Date.now() + PROJECTION_WAIT_MS;
  while (true) {
    try {
      return await canonicalizarDesdeProyeccion(
        lineas,
        async (productIds) => {
          const { rows } = await pool.query<CatalogSnapshot>(
            `SELECT producto_id AS "productoId", sku, precio::float8 AS precio,
                    moneda, unidad, activo, version_precio::int AS "versionPrecio",
                    EXTRACT(EPOCH FROM (NOW() - synced_at)) * 1000 AS "ageMs"
             FROM catalogo_productos
             WHERE producto_id = ANY($1::uuid[])`,
            [productIds]
          );
          return rows;
        },
        { maxStalenessMs: MAX_STALENESS_MS }
      );
    } catch (err) {
      if (err instanceof CatalogProjectionMismatchError) throw err;
      if (err instanceof CatalogProjectionStaleError) throw err;
      if (Date.now() >= deadline) {
        if (
          err instanceof CatalogProjectionNotReadyError ||
          err instanceof CatalogUnknownProductError
        ) {
          throw err;
        }
        throw new CatalogProjectionNotReadyError(
          "No se pudo consultar la proyección local de catálogo"
        );
      }
      await wait(Math.min(PROJECTION_RETRY_MS, Math.max(0, deadline - Date.now())));
    }
  }
}
