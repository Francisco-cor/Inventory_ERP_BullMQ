import { describe, expect, it } from "vitest";
import { formatMoney, formatNumber } from "./format.js";

describe("format", () => {
  it("formats money with the ISO currency snapshot", () => {
    expect(formatMoney(12.5, "EUR", "en")).toContain("€");
    expect(formatMoney(12.5, "USD", "es")).toContain("US$");
  });

  it("falls back to a localized number when the currency is missing", () => {
    expect(formatMoney(12.5, undefined, "en")).toBe("12.50");
    expect(formatMoney(12.5, "ZZZ", "es")).toBe("12,50");
  });

  it("formats plain numbers with the selected locale", () => {
    expect(formatNumber(1234.5, "en")).toBe("1,234.5");
    expect(formatNumber(1234.5, "es")).toBe("1234,5");
  });
});
