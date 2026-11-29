import type { MovimientoStock, StockAlerta, StockItem } from "@erp/shared-types";

function iso(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export interface StockDbRow {
  producto_id: string;
  sku: string;
  disponible: number;
  reservado: number;
  total: number;
  actualizado_en: Date | string;
}

export interface MovimientoDbRow {
  id: string;
  tipo: MovimientoStock["tipo"];
  delta: number;
  referencia_id: string | null;
  motivo: string | null;
  creado_en: Date | string;
}

export interface AlertaDbRow {
  id: string;
  producto_id: string;
  sku: string;
  nivel_actual: number;
  umbral: number;
  tipo: StockAlerta["tipo"];
  resuelta: boolean;
  creada_en: Date | string;
  resuelta_en: Date | string | null;
}

export function mapStockItem(row: StockDbRow): StockItem {
  return {
    productoId: row.producto_id,
    sku: row.sku,
    disponible: Number(row.disponible),
    reservado: Number(row.reservado),
    total: Number(row.total),
    actualizadoEn: iso(row.actualizado_en)!,
  };
}

export function mapMovimientoStock(row: MovimientoDbRow): MovimientoStock {
  return {
    id: row.id,
    tipo: row.tipo,
    delta: Number(row.delta),
    ...(row.referencia_id ? { referenciaId: row.referencia_id } : {}),
    ...(row.motivo ? { motivo: row.motivo } : {}),
    creadoEn: iso(row.creado_en)!,
  };
}

export function mapStockAlerta(row: AlertaDbRow): StockAlerta {
  return {
    id: row.id,
    productoId: row.producto_id,
    sku: row.sku,
    nivelActual: Number(row.nivel_actual),
    umbral: Number(row.umbral),
    tipo: row.tipo,
    resuelta: row.resuelta,
    creadaEn: iso(row.creada_en)!,
    ...(iso(row.resuelta_en) ? { resueltaEn: iso(row.resuelta_en) } : {}),
  };
}

export const STOCK_SELECT_COLUMNS = `
  producto_id, sku, disponible, reservado, total, actualizado_en`;

export const MOVIMIENTO_SELECT_COLUMNS = `
  id, tipo, delta, referencia_id, motivo, creado_en`;

export const ALERTA_SELECT_COLUMNS = `
  id, producto_id, sku, nivel_actual, umbral, tipo, resuelta, creada_en, resuelta_en`;
