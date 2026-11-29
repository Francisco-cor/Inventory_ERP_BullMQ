import { describe, expect, it } from "vitest";
import {
  assertWithinMoneyBounds,
  centsToNumber,
  formatCents,
  lineSubtotalCents,
  MAX_MONEY_CENTS,
  MoneyOverflowError,
  toCents,
  totalCents,
} from "./money.js";

describe("money", () => {
  it("converts two-decimal amounts to exact integer cents", () => {
    expect(toCents(89.99)).toBe(8999n);
    expect(toCents(0.1)).toBe(10n);
    expect(toCents(0)).toBe(0n);
  });

  it("formats cents as a NUMERIC(14,2) string", () => {
    expect(formatCents(8999n)).toBe("89.99");
    expect(formatCents(5n)).toBe("0.05");
    expect(formatCents(0n)).toBe("0.00");
  });

  it("computes line subtotals and totals with integers", () => {
    expect(lineSubtotalCents(89.99, 3)).toBe(26997n);
    expect(
      totalCents([
        { precioUnitario: 89.99, cantidad: 3 },
        { precioUnitario: 0.1, cantidad: 1 },
      ])
    ).toBe(27007n);
    expect(centsToNumber(27007n)).toBe(270.07);
  });

  it("rejects negative, non-finite and overflowing amounts", () => {
    expect(() => toCents(-1)).toThrow(MoneyOverflowError);
    expect(() => toCents(Number.NaN)).toThrow(MoneyOverflowError);
    expect(() => assertWithinMoneyBounds(MAX_MONEY_CENTS + 1n)).toThrow(MoneyOverflowError);
  });

  it("accepts the exact NUMERIC(14,2) upper bound", () => {
    expect(() => assertWithinMoneyBounds(MAX_MONEY_CENTS)).not.toThrow();
    expect(formatCents(MAX_MONEY_CENTS)).toBe("999999999999.99");
  });
});
