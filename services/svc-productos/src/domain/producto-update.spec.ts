import { describe, expect, it } from "vitest";
import {
  buildProductoUpdatePlan,
  PRODUCTO_UPDATE_COLUMNS,
  UnknownProductoFieldError,
} from "./producto-update.js";

describe("buildProductoUpdatePlan", () => {
  it("maps only allow-listed fields to fixed column names", () => {
    const plan = buildProductoUpdatePlan({ nombre: "Nuevo", precio: 12.5, activo: false });

    expect(plan.columns).toEqual(["nombre", "precio", "activo"]);
    expect(plan.values).toEqual(["Nuevo", 12.5, false]);
  });

  it("skips undefined values and keeps a deterministic order", () => {
    const plan = buildProductoUpdatePlan({ activo: true, nombre: undefined });
    expect(plan).toEqual({ columns: ["activo"], values: [true] });
  });

  it("does not derive column names from arbitrary input keys", () => {
    for (const field of ["id", "moneda; DROP TABLE productos", "creadoEn"]) {
      expect(() => buildProductoUpdatePlan({ [field]: "x" })).toThrow(UnknownProductoFieldError);
    }
    // Todas las columnas de la allow-list son constantes del código.
    for (const column of Object.values(PRODUCTO_UPDATE_COLUMNS)) {
      expect(column).toMatch(/^[a-z_]+$/);
    }
  });

  it("returns an empty plan when there is nothing to update", () => {
    expect(buildProductoUpdatePlan({})).toEqual({ columns: [], values: [] });
  });
});
