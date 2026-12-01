import type { ProductoProjectionChanges } from "./projection-writer.js";

/**
 * Normaliza el mapa `cambios` de `producto.actualizado`. Vive aparte del
 * handler para poder probarlo sin cargar el pool/config del servicio.
 */
export function parseProductoCambios(cambios: Record<string, unknown>): ProductoProjectionChanges {
  const precio =
    cambios.precio === undefined || cambios.precio === null ? null : Number(cambios.precio);
  if (precio !== null && (!Number.isFinite(precio) || precio < 0)) {
    throw new Error("Precio inválido en producto.actualizado");
  }
  let moneda: string | null = null;
  if (cambios.moneda !== undefined && cambios.moneda !== null) {
    if (typeof cambios.moneda !== "string" || !/^[A-Z]{3}$/.test(cambios.moneda)) {
      throw new Error("Moneda inválida en producto.actualizado");
    }
    moneda = cambios.moneda;
  }
  return {
    sku: typeof cambios.sku === "string" ? cambios.sku : null,
    precio,
    activo: typeof cambios.activo === "boolean" ? cambios.activo : null,
    unidad: typeof cambios.unidad === "string" ? cambios.unidad : null,
    moneda,
  };
}
