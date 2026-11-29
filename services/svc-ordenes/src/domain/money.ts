/**
 * Money is stored as NUMERIC(14,2) in PostgreSQL and exchanged as a JSON number
 * by the API. All arithmetic is done in integer cents with BigInt so that
 * bounds are explicit and no float rounding leaks into persisted totals.
 *
 * The upper bound is the largest value NUMERIC(14,2) can hold:
 * 999_999_999_999.99. Keeping the column narrow lets the services use the
 * existing NUMERIC -> Number parser safely (< 2^53).
 */
export const MAX_MONEY_CENTS = 99_999_999_999_999n;
export const MAX_MONEY_DECIMAL = "999999999999.99";

export class MoneyOverflowError extends Error {
  constructor(message = `El importe excede el máximo soportado (${MAX_MONEY_DECIMAL})`) {
    super(message);
    this.name = "MoneyOverflowError";
  }
}

export function toCents(value: number): bigint {
  if (!Number.isFinite(value) || value < 0) {
    throw new MoneyOverflowError("El importe debe ser un número finito no negativo");
  }
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents)) {
    throw new MoneyOverflowError("El importe no se puede representar con precisión de centavos");
  }
  return BigInt(cents);
}

export function formatCents(cents: bigint): string {
  if (cents < 0n) throw new MoneyOverflowError("El importe no puede ser negativo");
  const units = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, "0");
  return `${units}.${fraction}`;
}

export function centsToNumber(cents: bigint): number {
  return Number(cents) / 100;
}

export function lineSubtotalCents(precioUnitario: number, cantidad: number): bigint {
  return toCents(precioUnitario) * BigInt(cantidad);
}

export function totalCents(
  lineas: ReadonlyArray<{ precioUnitario: number; cantidad: number }>
): bigint {
  return lineas.reduce(
    (sum, linea) => sum + lineSubtotalCents(linea.precioUnitario, linea.cantidad),
    0n
  );
}

export function assertWithinMoneyBounds(cents: bigint, label = "total"): void {
  if (cents > MAX_MONEY_CENTS) {
    throw new MoneyOverflowError(
      `El ${label} excede el máximo soportado (${MAX_MONEY_DECIMAL}). ` +
        "Reduzca cantidades o precios."
    );
  }
}
