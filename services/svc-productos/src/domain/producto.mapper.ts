import type { Producto } from "@erp/shared-types";

export interface ProductoDbRow {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  precio: number | string;
  moneda?: string | null;
  unidad: string | null;
  activo: boolean;
  creado_en: Date | string;
  actualizado_en: Date | string;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Single HTTP representation for a product. It matches @erp/shared-types
 * `Producto`: camelCase, ISO timestamps and numeric money. List, detail,
 * create and update responses all go through this mapper.
 */
export function mapProducto(row: ProductoDbRow): Producto {
  return {
    id: row.id,
    sku: row.sku,
    nombre: row.nombre,
    ...(row.descripcion === null ? {} : { descripcion: row.descripcion }),
    precio: Number(row.precio),
    ...(row.moneda ? { moneda: row.moneda } : {}),
    unidad: row.unidad ?? "unidad",
    activo: row.activo,
    creadoEn: iso(row.creado_en),
    actualizadoEn: iso(row.actualizado_en),
  };
}

export const PRODUCTO_SELECT_COLUMNS = `
  id, sku, nombre, descripcion, precio, moneda, unidad, activo, creado_en, actualizado_en`;
