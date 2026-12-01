import { describe, expect, it } from "vitest";
import { CatalogProjectionMismatchError } from "./catalog-policy.js";
import { resolveCurrency } from "./currency.js";

describe("resolveCurrency", () => {
  it("uses the first line currency when all lines agree", () => {
    expect(resolveCurrency(["EUR", "EUR", undefined], "USD")).toBe("EUR");
  });

  it("falls back to the configured currency, never a hardcoded USD", () => {
    expect(resolveCurrency([undefined, null], "EUR")).toBe("EUR");
    expect(resolveCurrency([], "MXN")).toBe("MXN");
  });

  it("rejects mixed currencies", () => {
    expect(() => resolveCurrency(["EUR", "USD"], "EUR")).toThrow(CatalogProjectionMismatchError);
  });
});
