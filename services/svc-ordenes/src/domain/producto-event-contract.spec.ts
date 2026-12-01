import { describe, expect, it } from "vitest";
import { validateEventPayload } from "@erp/event-bus";

describe("producto.actualizado event contract", () => {
  const productoId = "11111111-1111-4111-8111-111111111001";

  it("accepts an ISO-4217 currency inside cambios", () => {
    expect(() =>
      validateEventPayload("producto.actualizado", {
        productoId,
        cambios: { precio: 10, moneda: "EUR" },
      })
    ).not.toThrow();
  });

  it("rejects a malformed currency inside cambios", () => {
    expect(() =>
      validateEventPayload("producto.actualizado", {
        productoId,
        cambios: { precio: 10, moneda: "eur" },
      })
    ).toThrow(/moneda/);
  });
});
