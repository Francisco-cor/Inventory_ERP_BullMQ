import { describe, expect, it } from "vitest";
import { mapMovimientoStock, mapStockAlerta, mapStockItem } from "./stock.mapper.js";

describe("stock mappers", () => {
  it("maps a stock row to the canonical StockItem", () => {
    expect(
      mapStockItem({
        producto_id: "11111111-1111-4111-8111-111111111001",
        sku: "SKU-1",
        disponible: 5,
        reservado: 2,
        total: 7,
        actualizado_en: new Date("2026-01-01T00:00:00.000Z"),
      })
    ).toEqual({
      productoId: "11111111-1111-4111-8111-111111111001",
      sku: "SKU-1",
      disponible: 5,
      reservado: 2,
      total: 7,
      actualizadoEn: "2026-01-01T00:00:00.000Z",
    });
  });

  it("maps a movement and omits null optional fields", () => {
    expect(
      mapMovimientoStock({
        id: "mov-1",
        tipo: "ajuste",
        delta: -2,
        referencia_id: null,
        motivo: null,
        creado_en: "2026-01-01T00:00:00.000Z",
      })
    ).toEqual({
      id: "mov-1",
      tipo: "ajuste",
      delta: -2,
      creadoEn: "2026-01-01T00:00:00.000Z",
    });

    expect(
      mapMovimientoStock({
        id: "mov-2",
        tipo: "reserva",
        delta: -1,
        referencia_id: "orden-1",
        motivo: "orden",
        creado_en: "2026-01-01T00:00:00.000Z",
      })
    ).toMatchObject({ referenciaId: "orden-1", motivo: "orden" });
  });

  it("maps an alert with its resolution timestamp", () => {
    const mapped = mapStockAlerta({
      id: "alerta-1",
      producto_id: "11111111-1111-4111-8111-111111111001",
      sku: "SKU-1",
      nivel_actual: 3,
      umbral: 10,
      tipo: "stock_bajo",
      resuelta: true,
      creada_en: "2026-01-01T00:00:00.000Z",
      resuelta_en: "2026-01-02T00:00:00.000Z",
    });

    expect(mapped).toEqual({
      id: "alerta-1",
      productoId: "11111111-1111-4111-8111-111111111001",
      sku: "SKU-1",
      nivelActual: 3,
      umbral: 10,
      tipo: "stock_bajo",
      resuelta: true,
      creadaEn: "2026-01-01T00:00:00.000Z",
      resueltaEn: "2026-01-02T00:00:00.000Z",
    });
  });
});
