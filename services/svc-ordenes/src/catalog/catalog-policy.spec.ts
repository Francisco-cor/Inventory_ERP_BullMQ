import { describe, expect, it } from "vitest";
import {
  canonicalizarDesdeProyeccion,
  CatalogProjectionMismatchError,
  CatalogProjectionStaleError,
  CatalogUnknownProductError,
} from "./catalog-policy.js";

const PRODUCT_ID = "11111111-1111-4111-8111-111111111001";
const line = { productoId: PRODUCT_ID, sku: "SKU-001", cantidad: 2, precioUnitario: 89.99 };

describe("catalog read model policy", () => {
  it("canonicalizes from the local snapshot and preserves price version", async () => {
    const result = await canonicalizarDesdeProyeccion([line], async () => [
      { productoId: PRODUCT_ID, sku: "SKU-001", precio: 89.99, activo: true, versionPrecio: 4 },
    ]);

    expect(result[0]).toMatchObject({ ...line, versionPrecio: 4 });
  });

  it("rejects an unknown product instead of treating it as a stale projection", async () => {
    await expect(canonicalizarDesdeProyeccion([line], async () => [])).rejects.toBeInstanceOf(
      CatalogUnknownProductError
    );
  });

  it("preserves the currency and unit snapshot from the local catalog", async () => {
    const result = await canonicalizarDesdeProyeccion([line], async () => [
      {
        productoId: PRODUCT_ID,
        sku: "SKU-001",
        precio: 89.99,
        moneda: "EUR",
        unidad: "kg",
        activo: true,
        versionPrecio: 2,
      },
    ]);

    expect(result[0]).toMatchObject({ moneda: "EUR", unidad: "kg" });
  });

  it("rejects inactive products and stale client pricing", async () => {
    await expect(
      canonicalizarDesdeProyeccion([line], async () => [
        { productoId: PRODUCT_ID, sku: "SKU-001", precio: 89.99, activo: false, versionPrecio: 1 },
      ])
    ).rejects.toBeInstanceOf(CatalogProjectionMismatchError);

    await expect(
      canonicalizarDesdeProyeccion([{ ...line, precioUnitario: 1 }], async () => [
        { productoId: PRODUCT_ID, sku: "SKU-001", precio: 89.99, activo: true, versionPrecio: 1 },
      ])
    ).rejects.toBeInstanceOf(CatalogProjectionMismatchError);
  });

  it("rejects a projection older than the configured freshness bound", async () => {
    await expect(
      canonicalizarDesdeProyeccion(
        [line],
        async () => [
          {
            productoId: PRODUCT_ID,
            sku: "SKU-001",
            precio: 89.99,
            activo: true,
            versionPrecio: 1,
            ageMs: 120_000,
          },
        ],
        { maxStalenessMs: 60_000 }
      )
    ).rejects.toBeInstanceOf(CatalogProjectionStaleError);
  });

  it("does not treat an idle projection as stale when the bound is disabled", async () => {
    const result = await canonicalizarDesdeProyeccion(
      [line],
      async () => [
        {
          productoId: PRODUCT_ID,
          sku: "SKU-001",
          precio: 89.99,
          activo: true,
          versionPrecio: 1,
          ageMs: 86_400_000,
        },
      ],
      { maxStalenessMs: 0 }
    );

    expect(result[0].versionPrecio).toBe(1);
  });

  it("accepts a client price version that matches the projection", async () => {
    const result = await canonicalizarDesdeProyeccion([{ ...line, versionPrecio: 4 }], async () => [
      { productoId: PRODUCT_ID, sku: "SKU-001", precio: 89.99, activo: true, versionPrecio: 4 },
    ]);

    expect(result[0].versionPrecio).toBe(4);
  });

  it("rejects a client price version that no longer matches", async () => {
    await expect(
      canonicalizarDesdeProyeccion([{ ...line, versionPrecio: 2 }], async () => [
        { productoId: PRODUCT_ID, sku: "SKU-001", precio: 89.99, activo: true, versionPrecio: 4 },
      ])
    ).rejects.toBeInstanceOf(CatalogProjectionMismatchError);
  });

  it("coerces the price version when the driver returns a BIGINT string", async () => {
    const result = await canonicalizarDesdeProyeccion([{ ...line, versionPrecio: 4 }], async () => [
      {
        productoId: PRODUCT_ID,
        sku: "SKU-001",
        precio: 89.99,
        activo: true,
        versionPrecio: "4" as unknown as number,
      },
    ]);

    expect(result[0].versionPrecio).toBe("4");
  });
});
