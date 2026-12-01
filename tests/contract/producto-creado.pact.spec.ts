import { describe, it, expect } from "vitest";
import { CURRENT_SCHEMA_VERSION, validateEventPayload } from "@erp/event-bus";
import {
  toProductoActualizadoEvent,
  toProductoCreadoEvent,
  toProductoEliminadoEvent,
} from "../../services/svc-productos/src/domain/producto-event.js";

/**
 * Contract test — producto.creado
 * Producer: svc-productos (emite producto.creado)
 * Consumers: svc-ordenes (proyección de catálogo) y svc-stock (stock inicial)
 *
 * No hay Pact broker real en este repositorio: el contrato se valida con el
 * schema Zod compartido de @erp/event-bus y con el conversor real del productor.
 */

describe("contract — producto.creado (schema compartido + conversor real)", () => {
  const productoRow = {
    id: "11111111-1111-4111-8111-111111111001",
    sku: "SKU-CONTRACT-001",
    nombre: "Producto Contrato",
    descripcion: "Descripción de contrato",
    precio: "99.99",
    unidad: "pza",
    activo: true,
  };

  it("producer: el conversor real genera un payload que valida el contrato", () => {
    const payload = toProductoCreadoEvent(productoRow);

    expect(() => validateEventPayload("producto.creado", payload)).not.toThrow();
    expect(payload.producto).toMatchObject({
      id: productoRow.id,
      sku: productoRow.sku,
      nombre: productoRow.nombre,
      descripcion: productoRow.descripcion,
      precio: 99.99,
      unidad: "pza",
      activo: true,
    });
  });

  it("consumer: el payload real es aceptado por el schema compartido", () => {
    const payload = toProductoCreadoEvent(productoRow);

    expect(() => validateEventPayload("producto.creado", payload)).not.toThrow();
    expect(payload.producto.sku).toBe("SKU-CONTRACT-001");
  });

  it("contrato: unidad NULL se omite y sigue siendo válido", () => {
    const payload = toProductoCreadoEvent({ ...productoRow, unidad: null });

    expect(payload.producto).not.toHaveProperty("unidad");
    expect(() => validateEventPayload("producto.creado", payload)).not.toThrow();
  });

  it("contrato: descripcion NULL se omite y sigue siendo válido", () => {
    const payload = toProductoCreadoEvent({ ...productoRow, descripcion: null });

    expect(payload.producto).not.toHaveProperty("descripcion");
    expect(() => validateEventPayload("producto.creado", payload)).not.toThrow();
  });

  it("contrato: sku vacío es rechazado por el consumer", () => {
    const payload = toProductoCreadoEvent(productoRow);
    const invalid = { producto: { ...payload.producto, sku: "" } };

    expect(() => validateEventPayload("producto.creado", invalid)).toThrow();
  });

  it("contrato: precio negativo es rechazado", () => {
    const payload = toProductoCreadoEvent(productoRow);
    const invalid = { producto: { ...payload.producto, precio: -1 } };

    expect(() => validateEventPayload("producto.creado", invalid)).toThrow();
  });

  it("contrato: id no-uuid es rechazado", () => {
    const payload = toProductoCreadoEvent(productoRow);
    const invalid = { producto: { ...payload.producto, id: "not-uuid" } };

    expect(() => validateEventPayload("producto.creado", invalid)).toThrow();
  });

  it("contrato: campo extra no rompe (backward compatible)", () => {
    const payload = toProductoCreadoEvent(productoRow);
    const withExtra = { producto: { ...payload.producto, extra: "ignorado" } };

    expect(() => validateEventPayload("producto.creado", withExtra)).not.toThrow();
  });

  it("contrato: la versión de schema es la actual", () => {
    expect(CURRENT_SCHEMA_VERSION).toBe("1.0");
  });

  it("contrato: producto.actualizado incluye el timestamp del productor", () => {
    const payload = toProductoActualizadoEvent(
      productoRow.id,
      { precio: 109.99 },
      "2026-01-02T00:00:00.000Z"
    );

    expect(() => validateEventPayload("producto.actualizado", payload)).not.toThrow();
    expect(payload.actualizadoEn).toBe("2026-01-02T00:00:00.000Z");
  });

  it("contrato: producto.actualizado propaga la moneda vigente de la fila", () => {
    const payload = toProductoActualizadoEvent(
      productoRow.id,
      { precio: 109.99 },
      "2026-01-02T00:00:00.000Z",
      "MXN"
    );

    expect(payload.cambios).toMatchObject({ precio: 109.99, moneda: "MXN" });
    expect(() => validateEventPayload("producto.actualizado", payload)).not.toThrow();
  });

  it("contrato: producto.actualizado rechaza una moneda inválida", () => {
    for (const moneda of ["EURO", "eur", "MXN ", 978]) {
      expect(() =>
        validateEventPayload("producto.actualizado", {
          productoId: productoRow.id,
          cambios: { moneda },
          actualizadoEn: "2026-01-02T00:00:00.000Z",
        })
      ).toThrow(/moneda/);
    }
  });

  // BUG CONOCIDO: a diferencia de producto.actualizado, el schema de
  // producto.creado solo comprueba length(3), así que acepta "eur" o "EU1".
  // Queda como fallo esperado para que el lead decida unificar el contrato.
  it.fails("contrato: producto.creado también debería rechazar monedas no ISO-4217", () => {
    const payload = toProductoCreadoEvent({ ...productoRow, moneda: "eur" });
    expect(() => validateEventPayload("producto.creado", payload)).toThrow(/moneda/);
  });

  it("contrato: producto.eliminado incluye el timestamp del productor", () => {
    const payload = toProductoEliminadoEvent(productoRow.id, "2026-01-03T00:00:00.000Z");

    expect(() => validateEventPayload("producto.eliminado", payload)).not.toThrow();
    expect(payload).toEqual({
      productoId: productoRow.id,
      actualizadoEn: "2026-01-03T00:00:00.000Z",
    });
  });
});
