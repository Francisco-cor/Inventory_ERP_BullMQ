export type StockAlertType = "stock_agotado" | "stock_bajo";

export interface ReservationDecision {
  suficiente: boolean;
  disponible: number;
  requerido: number;
  restante: number;
}

export function evaluarReserva(disponible: number, requerido: number): ReservationDecision {
  if (!Number.isInteger(disponible) || disponible < 0) {
    throw new RangeError("disponible debe ser un entero no negativo");
  }
  if (!Number.isInteger(requerido) || requerido < 1) {
    throw new RangeError("requerido debe ser un entero positivo");
  }
  return {
    suficiente: disponible >= requerido,
    disponible,
    requerido,
    restante: disponible >= requerido ? disponible - requerido : disponible,
  };
}

export function tipoAlertaStock(disponible: number, umbral: number): StockAlertType | null {
  if (!Number.isInteger(disponible) || disponible < 0) {
    throw new RangeError("disponible debe ser un entero no negativo");
  }
  if (!Number.isInteger(umbral) || umbral < 1) {
    throw new RangeError("umbral debe ser un entero positivo");
  }
  if (disponible >= umbral) return null;
  return disponible === 0 ? "stock_agotado" : "stock_bajo";
}

/** Máximo de un `INTEGER` de PostgreSQL (columna `stock.disponible`). */
export const MAX_DISPONIBLE_INTEGER = 2_147_483_647;

/**
 * `true` cuando el ajuste desbordaría la columna. Se comprueba antes del
 * UPDATE para devolver 400 en lugar de un 500 con la transacción revertida.
 */
export function ajusteDesbordaInteger(actual: number, delta: number): boolean {
  return actual + delta > MAX_DISPONIBLE_INTEGER;
}
