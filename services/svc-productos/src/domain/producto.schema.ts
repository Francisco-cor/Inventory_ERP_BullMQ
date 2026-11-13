import { z } from "zod";

export const MAX_SKU = 100;
export const MAX_NOMBRE_PRODUCTO = 255;
export const MAX_DESCRIPCION_PRODUCTO = 2000;
export const MAX_PRECIO_PRODUCTO = 99_999_999.99;

export const CrearProductoSchema = z.object({
  sku: z.string().min(1).max(MAX_SKU),
  nombre: z.string().min(1).max(MAX_NOMBRE_PRODUCTO),
  descripcion: z.string().max(MAX_DESCRIPCION_PRODUCTO).optional(),
  precio: z.number().min(0).max(MAX_PRECIO_PRODUCTO),
  unidad: z.string().min(1).max(50).default("unidad"),
});

export const ActualizarProductoSchema = z.object({
  nombre: z.string().min(1).max(MAX_NOMBRE_PRODUCTO).optional(),
  descripcion: z.string().max(MAX_DESCRIPCION_PRODUCTO).optional(),
  precio: z.number().min(0).max(MAX_PRECIO_PRODUCTO).optional(),
  unidad: z.string().min(1).max(50).optional(),
  activo: z.boolean().optional(),
});

export type CrearProductoDTO = z.infer<typeof CrearProductoSchema>;
export type ActualizarProductoDTO = z.infer<typeof ActualizarProductoSchema>;
