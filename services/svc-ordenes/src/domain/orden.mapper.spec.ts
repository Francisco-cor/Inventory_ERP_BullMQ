import { describe, expect, it } from "vitest";
import { mapOrden, type OrdenDbRow } from "./orden.mapper.js";

const row: OrdenDbRow = {
  id: "11111111-1111-4111-8111-111111111001",
  estado: "enviada",
  total: "270.07",
  moneda: "EUR",
  creadaEn: new Date("2026-01-01T10:00:00.000Z"),
  actualizadaEn: new Date("2026-01-01T10:05:00.000Z"),
  enviadaEn: new Date("2026-01-01T11:00:00.000Z"),
  lineas: [
    {
      productoId: "22222222-2222-4222-8222-222222222001",
      sku: "SKU-1",
      cantidad: 3,
      precioUnitario: 89.99,
      unidad: "kg",
      subtotal: 269.97,
      versionPrecio: 4,
    },
  ],
};

describe("mapOrden", () => {
  it("returns the shared Orden contract: camelCase, ISO dates and numbers", () => {
    const orden = mapOrden(row);
    expect(orden).toMatchObject({
      id: row.id,
      estado: "enviada",
      total: 270.07,
      moneda: "EUR",
      creadaEn: "2026-01-01T10:00:00.000Z",
      actualizadaEn: "2026-01-01T10:05:00.000Z",
      enviadaEn: "2026-01-01T11:00:00.000Z",
    });
    expect(orden.lineas[0]).toMatchObject({
      unidad: "kg",
      subtotal: 269.97,
      versionPrecio: 4,
      precioUnitario: 89.99,
    });
  });

  it("omits optional fields that are null or absent", () => {
    const orden = mapOrden({ ...row, enviadaEn: null, moneda: null, lineas: null });
    expect(orden.enviadaEn).toBeUndefined();
    expect(orden.moneda).toBeUndefined();
    expect(orden.lineas).toEqual([]);
  });

  it("serializes cancellation audit fields", () => {
    const orden = mapOrden({
      ...row,
      canceladaEn: "2026-01-02T00:00:00.000Z",
      motivoCancelacion: "Cliente duplicado",
      canceladaPor: "ops-key",
    });
    expect(orden).toMatchObject({
      canceladaEn: "2026-01-02T00:00:00.000Z",
      motivoCancelacion: "Cliente duplicado",
      canceladaPor: "ops-key",
    });
  });
});
