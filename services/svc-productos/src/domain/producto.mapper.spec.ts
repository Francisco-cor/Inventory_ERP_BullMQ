import { describe, expect, it } from "vitest";
import { mapProducto, type ProductoDbRow } from "./producto.mapper.js";

const row: ProductoDbRow = {
  id: "11111111-1111-4111-8111-111111111001",
  sku: "SKU-1",
  nombre: "Producto",
  descripcion: "Descripción",
  precio: "19.90",
  moneda: "EUR",
  unidad: "kg",
  activo: true,
  creado_en: new Date("2026-01-01T00:00:00.000Z"),
  actualizado_en: new Date("2026-01-02T03:04:05.000Z"),
};

describe("mapProducto", () => {
  it("returns the canonical camelCase Producto contract", () => {
    expect(mapProducto(row)).toEqual({
      id: row.id,
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: "Descripción",
      precio: 19.9,
      moneda: "EUR",
      unidad: "kg",
      activo: true,
      creadoEn: "2026-01-01T00:00:00.000Z",
      actualizadoEn: "2026-01-02T03:04:05.000Z",
    });
  });

  it("omits a null description and defaults the unit", () => {
    const mapped = mapProducto({
      ...row,
      descripcion: null,
      moneda: null,
      unidad: null,
      creado_en: "2026-01-01T00:00:00.000Z",
      actualizado_en: "2026-01-01T00:00:00.000Z",
    });

    expect(mapped).not.toHaveProperty("descripcion");
    expect(mapped).not.toHaveProperty("moneda");
    expect(mapped.unidad).toBe("unidad");
    expect(mapped.precio).toBe(19.9);
  });
});
