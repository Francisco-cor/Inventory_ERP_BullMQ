import { describe, expect, it } from "vitest";
import { assertExpectedSource, expectedSourceForEvent } from "./source-guard.js";

describe("obs consumer source guard", () => {
  it("maps each event family to its owning producer", () => {
    expect(expectedSourceForEvent("orden.creada")).toBe("svc-ordenes");
    expect(expectedSourceForEvent("orden.cancelada")).toBe("svc-ordenes");
    expect(expectedSourceForEvent("stock.insuficiente")).toBe("svc-stock");
    expect(expectedSourceForEvent("producto.actualizado")).toBe("svc-productos");
    expect(expectedSourceForEvent("sla.warning")).toBe("svc-obs");
    expect(expectedSourceForEvent("unknown.event")).toBeNull();
  });

  it("rejects an event whose source does not own it", () => {
    expect(() => assertExpectedSource({ name: "orden.creada", source: "svc-stock" })).toThrow(
      /debe provenir de svc-ordenes/
    );
    expect(() => assertExpectedSource({ name: "stock.ajustado", source: "svc-ordenes" })).toThrow(
      /debe provenir de svc-stock/
    );
  });

  it("accepts well-sourced events and unknown families", () => {
    expect(() =>
      assertExpectedSource({ name: "orden.creada", source: "svc-ordenes" })
    ).not.toThrow();
    expect(() =>
      assertExpectedSource({ name: "desconocido.evento", source: "cualquiera" })
    ).not.toThrow();
  });
});
