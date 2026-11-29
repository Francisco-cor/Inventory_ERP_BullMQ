import type { CrearOrdenDTO } from "../domain/orden.schema.js";

export interface CatalogSnapshot {
  productoId: string;
  sku: string;
  precio: number;
  moneda?: string | null;
  unidad?: string | null;
  activo: boolean;
  versionPrecio: number;
  /** Age of the projection row in milliseconds (`NOW() - synced_at`). */
  ageMs?: number;
}

export interface CatalogProjectionPolicy {
  /**
   * Maximum accepted age of a projection row. `0` (the default) disables the
   * check: an untouched product row is not stale, only an outdated update is.
   * Deployments that expect regular catalog churn can set a bound.
   */
  maxStalenessMs?: number;
}

export class CatalogProjectionNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogProjectionNotReadyError";
  }
}

export class CatalogUnknownProductError extends Error {
  constructor(public readonly productoId: string) {
    super(`El producto ${productoId} no existe en el catálogo`);
    this.name = "CatalogUnknownProductError";
  }
}

export class CatalogProjectionStaleError extends Error {
  constructor(
    message: string,
    public readonly ageMs: number,
    public readonly maxStalenessMs: number
  ) {
    super(message);
    this.name = "CatalogProjectionStaleError";
  }
}

export class CatalogProjectionMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogProjectionMismatchError";
  }
}

export type CatalogLookup = (productIds: string[]) => Promise<CatalogSnapshot[]>;

function cents(value: number): number {
  return Math.round(value * 100);
}

export async function canonicalizarDesdeProyeccion(
  lineas: CrearOrdenDTO["lineas"],
  lookup: CatalogLookup,
  policy: CatalogProjectionPolicy = {}
): Promise<Array<CrearOrdenDTO["lineas"][number] & { versionPrecio: number }>> {
  const maxStalenessMs = Math.max(0, policy.maxStalenessMs ?? 0);
  const productIds = [...new Set(lineas.map((linea) => linea.productoId))];
  const snapshots = new Map(
    (await lookup(productIds)).map((product) => [product.productoId, product])
  );

  return lineas.map((linea) => {
    const product = snapshots.get(linea.productoId);
    if (!product) {
      throw new CatalogUnknownProductError(linea.productoId);
    }
    if (!product.activo) {
      throw new CatalogProjectionMismatchError(`Producto ${linea.productoId} no está activo`);
    }
    if (maxStalenessMs > 0 && typeof product.ageMs === "number" && product.ageMs > maxStalenessMs) {
      throw new CatalogProjectionStaleError(
        `La proyección del producto ${linea.productoId} tiene ${Math.round(product.ageMs)} ms de antigüedad (máximo ${maxStalenessMs} ms)`,
        product.ageMs,
        maxStalenessMs
      );
    }
    if (product.sku !== linea.sku || cents(product.precio) !== cents(linea.precioUnitario)) {
      throw new CatalogProjectionMismatchError(
        `SKU o precio no coinciden con la proyección para el producto ${linea.productoId}`
      );
    }
    // Optional optimistic check: the client can assert the price version it
    // priced against and receive a 409 instead of a silently stale snapshot.
    // BIGINT columns arrive as strings from node-postgres; normalize anyway.
    const versionPrecio = Number(product.versionPrecio);
    if (linea.versionPrecio !== undefined && linea.versionPrecio !== versionPrecio) {
      throw new CatalogProjectionMismatchError(
        `La versión de precio del producto ${linea.productoId} cambió (esperada ${linea.versionPrecio}, actual ${versionPrecio})`
      );
    }
    return {
      ...linea,
      sku: product.sku,
      precioUnitario: product.precio,
      ...(product.moneda ? { moneda: product.moneda } : {}),
      ...(product.unidad ? { unidad: product.unidad } : {}),
      versionPrecio: product.versionPrecio,
    };
  });
}
