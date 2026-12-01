import { describe, expect, it } from "vitest";
import { eventSchemas, validateEventPayload } from "@erp/event-bus";

const ordenId = "11111111-1111-4111-8111-111111111001";
const productoId = "22222222-2222-4222-8222-222222222001";

describe("order lifecycle event contracts", () => {
  it("accepts the canonical orden.creada payload with currency and unit", () => {
    const payload = {
      orden: {
        id: ordenId,
        estado: "pendiente",
        lineas: [
          {
            productoId,
            sku: "SKU-1",
            cantidad: 2,
            precioUnitario: 89.99,
            unidad: "kg",
          },
        ],
        total: 179.98,
        moneda: "EUR",
        creadaEn: "2026-01-01T10:00:00.000Z",
        actualizadaEn: "2026-01-01T10:00:00.000Z",
      },
    };
    expect(() => validateEventPayload("orden.creada", payload)).not.toThrow();
  });

  it("rejects malformed totals and currencies", () => {
    const base = {
      orden: {
        id: ordenId,
        estado: "pendiente",
        lineas: [],
        total: 1,
        moneda: "EUR",
        creadaEn: "2026-01-01T10:00:00.000Z",
      },
    };
    expect(() =>
      validateEventPayload("orden.creada", { orden: { ...base.orden, total: "1.00" } })
    ).toThrow();
    expect(() =>
      validateEventPayload("orden.creada", { orden: { ...base.orden, moneda: "EURO" } })
    ).toThrow();
  });

  it("exposes the shipment and delivery contracts", () => {
    expect(() =>
      validateEventPayload("orden.enviada", {
        ordenId,
        enviadaEn: "2026-01-01T11:00:00.000Z",
      })
    ).not.toThrow();
    expect(() =>
      validateEventPayload("orden.entregada", {
        ordenId,
        entregadaEn: "2026-01-01T12:00:00.000Z",
      })
    ).not.toThrow();
    expect(eventSchemas["orden.enviada"]).toBeDefined();
    expect(eventSchemas["orden.entregada"]).toBeDefined();
  });

  it("accepts orden.cancelada with the cancellation audit fields", () => {
    const payload = {
      ordenId,
      motivo: "Stock insuficiente para SKU SKU-1",
      canceladaEn: "2026-01-01T13:00:00.000Z",
      canceladaPor: "sistema:saga-stock",
    };
    expect(() => validateEventPayload("orden.cancelada", payload)).not.toThrow();
    expect(eventSchemas["orden.cancelada"]).toBeDefined();
  });

  it("accepts orden.cancelada without optional audit fields (backward compatible)", () => {
    expect(() => validateEventPayload("orden.cancelada", { ordenId })).not.toThrow();
  });

  it("rejects orden.cancelada with an invalid ordenId or audit types", () => {
    expect(() =>
      validateEventPayload("orden.cancelada", { ordenId: "not-a-uuid", canceladaEn: "2026-01-01" })
    ).toThrow();
    expect(() =>
      validateEventPayload("orden.cancelada", {
        ordenId,
        canceladaEn: 1_767_268_800,
        canceladaPor: "sistema:saga-stock",
      })
    ).toThrow();
  });

  it("exposes stock consumption and alert resolution contracts", () => {
    expect(() =>
      validateEventPayload("stock.consumido", {
        ordenId,
        items: [{ productoId, cantidad: 2 }],
      })
    ).not.toThrow();
    expect(() =>
      validateEventPayload("stock.alerta.resuelta", {
        productoId,
        sku: "SKU-1",
        disponible: 10,
        umbral: 5,
      })
    ).not.toThrow();
  });
});
