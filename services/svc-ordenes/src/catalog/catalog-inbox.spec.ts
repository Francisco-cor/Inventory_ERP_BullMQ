import { describe, expect, it } from "vitest";
import { parseProductoCambios } from "./catalog-changes.js";

describe("parseProductoCambios", () => {
  it("propagates the currency carried by producto.actualizado", () => {
    expect(parseProductoCambios({ precio: 12.5, moneda: "EUR" })).toMatchObject({
      precio: 12.5,
      moneda: "EUR",
    });
  });

  it("leaves moneda null when the event does not carry it", () => {
    expect(parseProductoCambios({ precio: 12.5 })).toMatchObject({ moneda: null });
  });

  it("rejects a malformed currency instead of applying it", () => {
    expect(() => parseProductoCambios({ moneda: "eur" })).toThrow(/Moneda inválida/);
    expect(() => parseProductoCambios({ moneda: "EURO" })).toThrow(/Moneda inválida/);
  });
});
