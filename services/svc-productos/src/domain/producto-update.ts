/**
 * Allow-list explícita de columnas actualizables vía PATCH. El nombre de la
 * columna nunca se deriva de una clave recibida: un futuro `.passthrough()` o
 * un campo nuevo mal nombrado no puede generar SQL inesperado.
 */
export const PRODUCTO_UPDATE_COLUMNS = {
  nombre: "nombre",
  descripcion: "descripcion",
  precio: "precio",
  unidad: "unidad",
  activo: "activo",
} as const;

export type ProductoUpdateField = keyof typeof PRODUCTO_UPDATE_COLUMNS;

export class UnknownProductoFieldError extends Error {
  constructor(public readonly field: string) {
    super(`Campo no actualizable: ${field}`);
    this.name = "UnknownProductoFieldError";
  }
}

export interface ProductoUpdatePlan {
  columns: string[];
  values: unknown[];
}

/**
 * Traduce los cambios validados a columnas de la allow-list (en orden estable)
 * y valores alineados. Lanza `UnknownProductoFieldError` si llega una clave no
 * permitida; los `undefined` se omiten.
 */
export function buildProductoUpdatePlan(cambios: Record<string, unknown>): ProductoUpdatePlan {
  const columns: string[] = [];
  const values: unknown[] = [];
  for (const [field, column] of Object.entries(PRODUCTO_UPDATE_COLUMNS)) {
    const value = cambios[field];
    if (value === undefined) continue;
    columns.push(column);
    values.push(value);
  }
  for (const field of Object.keys(cambios)) {
    if (!(field in PRODUCTO_UPDATE_COLUMNS)) {
      throw new UnknownProductoFieldError(field);
    }
  }
  return { columns, values };
}
