import type { EstadoOrden, LineaOrden, Orden } from "@erp/shared-types";

export interface OrdenDbRow {
  id: string;
  estado: EstadoOrden;
  total: number | string;
  moneda?: string | null;
  creadaEn: Date | string;
  actualizadaEn: Date | string;
  enviadaEn?: Date | string | null;
  entregadaEn?: Date | string | null;
  canceladaEn?: Date | string | null;
  motivoCancelacion?: string | null;
  canceladaPor?: string | null;
  lineas?: LineaOrden[] | null;
}

function iso(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Single HTTP representation for an order. It matches @erp/shared-types/Orden:
 * camelCase, ISO timestamps, numeric money and the same shape for list, detail,
 * create and lifecycle mutations.
 */
export function mapOrden(row: OrdenDbRow): Orden {
  return {
    id: row.id,
    estado: row.estado,
    lineas: (row.lineas ?? []).map((linea) => ({
      productoId: linea.productoId,
      sku: linea.sku,
      cantidad: Number(linea.cantidad),
      precioUnitario: Number(linea.precioUnitario),
      ...(linea.unidad === undefined ? {} : { unidad: linea.unidad }),
      ...(linea.subtotal === undefined ? {} : { subtotal: Number(linea.subtotal) }),
      ...(linea.versionPrecio === undefined ? {} : { versionPrecio: Number(linea.versionPrecio) }),
    })),
    total: Number(row.total),
    ...(row.moneda ? { moneda: row.moneda } : {}),
    creadaEn: iso(row.creadaEn)!,
    actualizadaEn: iso(row.actualizadaEn)!,
    ...(iso(row.enviadaEn) ? { enviadaEn: iso(row.enviadaEn) } : {}),
    ...(iso(row.entregadaEn) ? { entregadaEn: iso(row.entregadaEn) } : {}),
    ...(iso(row.canceladaEn) ? { canceladaEn: iso(row.canceladaEn) } : {}),
    ...(row.motivoCancelacion ? { motivoCancelacion: row.motivoCancelacion } : {}),
    ...(row.canceladaPor ? { canceladaPor: row.canceladaPor } : {}),
  };
}

export const ORDEN_SELECT_COLUMNS = `
  o.id, o.estado, o.total, o.moneda,
  o.creada_en AS "creadaEn", o.actualizada_en AS "actualizadaEn",
  o.enviada_en AS "enviadaEn", o.entregada_en AS "entregadaEn",
  o.cancelada_en AS "canceladaEn", o.motivo_cancelacion AS "motivoCancelacion",
  o.cancelada_por AS "canceladaPor"`;

export const LINEA_JSON_AGG = `json_agg(json_build_object(
  'productoId', l.producto_id,
  'sku', l.sku,
  'cantidad', l.cantidad,
  'precioUnitario', l.precio_unitario,
  'unidad', l.unidad,
  'subtotal', l.subtotal,
  'versionPrecio', l.version_precio
)) FILTER (WHERE l.orden_id IS NOT NULL) AS lineas`;
