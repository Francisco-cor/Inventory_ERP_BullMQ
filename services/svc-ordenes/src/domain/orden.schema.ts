import { z } from "zod";

export const MAX_LINEAS_ORDEN = 100;
export const MAX_CANTIDAD_LINEA = 1_000_000;
export const MAX_PRECIO_UNITARIO = 100_000_000;

/** Un importe monetario tiene como máximo 2 decimales: 12.345 no se redondea en silencio. */
export function hasAtMostTwoDecimals(value: number): boolean {
  const text = value.toString();
  if (text.includes("e") || text.includes("E")) return false;
  const decimals = text.split(".")[1] ?? "";
  return decimals.length <= 2;
}

export const LineaOrdenSchema = z.object({
  productoId: z.string().uuid(),
  sku: z.string().min(1).max(100),
  cantidad: z.number().int().min(1).max(MAX_CANTIDAD_LINEA),
  precioUnitario: z
    .number()
    .min(0)
    .max(MAX_PRECIO_UNITARIO)
    .refine(
      hasAtMostTwoDecimals,
      "precioUnitario no puede tener más de 2 decimales (el importe se rechaza, no se redondea)"
    ),
  // Optional optimistic concurrency: the catalog price version the client
  // priced against. A mismatch is a 409, never a silently stale snapshot.
  versionPrecio: z.number().int().positive().optional(),
});

export const CrearOrdenSchema = z.object({
  lineas: z.array(LineaOrdenSchema).min(1).max(MAX_LINEAS_ORDEN),
});

export type CrearOrdenDTO = z.infer<typeof CrearOrdenSchema>;
