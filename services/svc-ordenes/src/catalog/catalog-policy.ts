import type { CrearOrdenDTO } from "../domain/orden.schema.js";

export interface CatalogSnapshot {
  productoId: string;
  sku: string;
  precio: number;
  moneda?: string | null;
  unidad?: string | null;
  activo: boolean;
  versionPrecio: number;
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
  lookup: CatalogLookup
): Promise<Array<CrearOrdenDTO["lineas"][number] & { versionPrecio: number }>> {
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
    if (product.sku !== linea.sku || cents(product.precio) !== cents(linea.precioUnitario)) {
      throw new CatalogProjectionMismatchError(
        `SKU o precio no coinciden con la proyección para el producto ${linea.productoId}`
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
