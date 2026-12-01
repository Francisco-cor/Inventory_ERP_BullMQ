import { z } from "zod";

// Schemas for each domain event payload — used for validation in publisher and consumer.
// Keep in sync with @erp/shared-types.

export const ProductoCreadoSchema = z.object({
  producto: z.object({
    id: z.string().uuid(),
    sku: z.string().min(1),
    nombre: z.string().min(1),
    precio: z.number().min(0),
    moneda: z
      .string()
      .regex(/^[A-Z]{3}$/, "moneda debe ser un código ISO-4217 de 3 letras mayúsculas")
      .optional(),
    unidad: z.string().optional(),
    descripcion: z.string().optional(),
    activo: z.boolean().optional(),
    actualizadoEn: z.string().optional(),
  }),
});

export const ProductoActualizadoSchema = z
  .object({
    productoId: z.string().uuid(),
    cambios: z.record(z.string(), z.unknown()),
    // Producer-side row timestamp: orders uses it to order out-of-order
    // deliveries and to skip older snapshots.
    actualizadoEn: z.string().optional(),
  })
  .superRefine((value, ctx) => {
    const moneda = (value.cambios as Record<string, unknown>).moneda;
    if (moneda !== undefined && (typeof moneda !== "string" || !/^[A-Z]{3}$/.test(moneda))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cambios", "moneda"],
        message: "moneda debe ser un código ISO-4217 de 3 letras mayúsculas",
      });
    }
  });

export const ProductoEliminadoSchema = z.object({
  productoId: z.string().uuid(),
  actualizadoEn: z.string().optional(),
});

export const OrdenCreadaSchema = z.object({
  orden: z.object({
    id: z.string().uuid(),
    estado: z.string(),
    lineas: z.array(
      z.object({
        productoId: z.string().uuid(),
        sku: z.string(),
        cantidad: z.number().int().min(1),
        precioUnitario: z.number().min(0),
        unidad: z.string().optional(),
      })
    ),
    total: z.number(),
    moneda: z
      .string()
      .regex(/^[A-Z]{3}$/, "moneda debe ser un código ISO-4217 de 3 letras mayúsculas")
      .optional(),
    creadaEn: z.string(),
    actualizadaEn: z.string().optional(),
  }),
});

export const OrdenConfirmadaSchema = z.object({
  ordenId: z.string().uuid(),
  confirmadaEn: z.string(),
});

export const OrdenEnviadaSchema = z.object({
  ordenId: z.string().uuid(),
  enviadaEn: z.string(),
});

export const OrdenEntregadaSchema = z.object({
  ordenId: z.string().uuid(),
  entregadaEn: z.string(),
});

export const OrdenCanceladaSchema = z.object({
  ordenId: z.string().uuid(),
  motivo: z.string().optional(),
  canceladaEn: z.string().optional(),
  canceladaPor: z.string().optional(),
});

export const StockReservadoSchema = z.object({
  ordenId: z.string().uuid(),
  items: z.array(z.object({ productoId: z.string().uuid(), cantidad: z.number().int().min(1) })),
});

export const StockInsuficienteSchema = z.object({
  ordenId: z.string().uuid(),
  sku: z.string(),
  disponible: z.number().int().min(0),
  requerido: z.number().int().min(1),
});

export const StockConsumidoSchema = z.object({
  ordenId: z.string().uuid(),
  items: z.array(z.object({ productoId: z.string().uuid(), cantidad: z.number().int().min(1) })),
});

export const StockLiberadoSchema = z.object({
  ordenId: z.string().uuid(),
  items: z.array(z.object({ productoId: z.string().uuid(), cantidad: z.number().int().min(1) })),
});

export const StockAjustadoSchema = z.object({
  productoId: z.string().uuid(),
  delta: z.number().int(),
  motivo: z.string().min(1),
});

export const StockAlertaSchema = z.object({
  productoId: z.string().uuid(),
  sku: z.string(),
  disponible: z.number().int(),
  umbral: z.number().int(),
  tipo: z.string(),
});

export const StockAlertaResueltaSchema = z.object({
  productoId: z.string().uuid(),
  sku: z.string(),
  disponible: z.number().int(),
  umbral: z.number().int(),
});

export const SlaWarningSchema = z.object({
  ordenId: z.string().uuid(),
  creadaEn: z.string(),
  segundosPendiente: z.number().int().min(0),
});

export const eventSchemas: Record<string, z.ZodSchema> = {
  "producto.creado": ProductoCreadoSchema,
  "producto.actualizado": ProductoActualizadoSchema,
  "producto.eliminado": ProductoEliminadoSchema,
  "orden.creada": OrdenCreadaSchema,
  "orden.confirmada": OrdenConfirmadaSchema,
  "orden.enviada": OrdenEnviadaSchema,
  "orden.entregada": OrdenEntregadaSchema,
  "orden.cancelada": OrdenCanceladaSchema,
  "stock.reservado": StockReservadoSchema,
  "stock.consumido": StockConsumidoSchema,
  "stock.insuficiente": StockInsuficienteSchema,
  "stock.liberado": StockLiberadoSchema,
  "stock.ajustado": StockAjustadoSchema,
  "stock.alerta": StockAlertaSchema,
  "stock.alerta.resuelta": StockAlertaResueltaSchema,
  "sla.warning": SlaWarningSchema,
};

export function validateEventPayload(eventName: string, payload: unknown): void {
  const schema = eventSchemas[eventName];
  if (!schema) {
    throw new Error(`ValidationError: evento desconocido ${eventName}`);
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `ValidationError: payload inválido para ${eventName}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
}
