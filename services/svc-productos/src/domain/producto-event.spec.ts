import { describe, expect, it } from "vitest";
import {
  toProductoActualizadoEvent,
  toProductoCreadoEvent,
  toProductoEliminadoEvent,
} from "./producto-event.js";

describe("toProductoCreadoEvent", () => {
  it("normaliza precio numérico y omite descripción nula", () => {
    const result = toProductoCreadoEvent({
      id: "00000000-0000-4000-8000-000000000001",
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: null,
      precio: "19.90",
      unidad: "pza",
      activo: true,
    });

    expect(result.producto.precio).toBe(19.9);
    expect(result.producto).not.toHaveProperty("descripcion");
  });

  it("preserva descripción y unidad cuando PostgreSQL las devuelve", () => {
    const result = toProductoCreadoEvent({
      id: "00000000-0000-4000-8000-000000000001",
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: "Descripción",
      precio: 19.9,
      unidad: "pza",
      activo: true,
    });

    expect(result.producto).toMatchObject({ descripcion: "Descripción", unidad: "pza" });
  });

  it("omite la unidad cuando PostgreSQL devuelve NULL", () => {
    const result = toProductoCreadoEvent({
      id: "00000000-0000-4000-8000-000000000001",
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: "Descripción",
      precio: 10,
      unidad: null,
      activo: true,
    });

    expect(result.producto).not.toHaveProperty("unidad");
  });
});

describe("producer timestamps", () => {
  it("includes the row timestamp in created events", () => {
    const event = toProductoCreadoEvent({
      id: "00000000-0000-4000-8000-000000000001",
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: null,
      precio: 10,
      unidad: "pza",
      activo: true,
      actualizado_en: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(event.producto).toMatchObject({ actualizadoEn: "2026-01-01T00:00:00.000Z" });
  });

  it("includes the row timestamp in update and delete events", () => {
    expect(
      toProductoActualizadoEvent(
        "00000000-0000-4000-8000-000000000001",
        { precio: 11 },
        "2026-01-02T00:00:00.000Z"
      )
    ).toEqual({
      productoId: "00000000-0000-4000-8000-000000000001",
      cambios: { precio: 11 },
      actualizadoEn: "2026-01-02T00:00:00.000Z",
    });

    expect(
      toProductoEliminadoEvent(
        "00000000-0000-4000-8000-000000000001",
        new Date("2026-01-03T00:00:00.000Z")
      )
    ).toEqual({
      productoId: "00000000-0000-4000-8000-000000000001",
      actualizadoEn: "2026-01-03T00:00:00.000Z",
    });
  });
});

describe("moneda propagation", () => {
  it("includes the row currency in producto.actualizado", () => {
    const event = toProductoActualizadoEvent(
      "00000000-0000-4000-8000-000000000001",
      { precio: 11 },
      "2026-01-02T00:00:00.000Z",
      "EUR"
    );

    expect(event.cambios).toEqual({ precio: 11, moneda: "EUR" });
  });

  it("includes the row currency in producto.creado when PostgreSQL returns it", () => {
    const event = toProductoCreadoEvent({
      id: "00000000-0000-4000-8000-000000000001",
      sku: "SKU-1",
      nombre: "Producto",
      descripcion: null,
      precio: 10,
      moneda: "EUR",
      unidad: "pza",
      activo: true,
    });

    expect(event.producto.moneda).toBe("EUR");
  });
});
