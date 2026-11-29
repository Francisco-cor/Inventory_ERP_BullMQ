import { createLogger } from "@erp/logger";
import { z } from "zod";
import type { PoolClient } from "pg";
import {
  bufferCatalogEvent,
  deletePendingCatalogEvents,
  listPendingCatalogEvents,
  type PendingCatalogEvent,
} from "./projection-buffer.js";
import {
  applyProductoCreado,
  applyProductoActualizado,
  applyProductoEliminado,
  type ProductoProjectionChanges,
} from "./projection-writer.js";

const log = createLogger({ service: "svc-ordenes" });

export const ProductoCreadoSchema = z.object({
  producto: z
    .object({
      id: z.string().uuid(),
      sku: z.string().min(1),
      precio: z.coerce.number().nonnegative(),
      moneda: z.string().length(3).optional(),
      unidad: z.string().optional(),
      activo: z.boolean().default(true),
      actualizado_en: z.string().optional(),
      actualizadoEn: z.string().optional(),
    })
    .passthrough(),
});

export const ProductoActualizadoSchema = z.object({
  productoId: z.string().uuid(),
  cambios: z.record(z.string(), z.unknown()),
  // Producer-side timestamp of the row that produced the event. It orders
  // out-of-order deliveries; when absent (older producers) the event
  // timestamp is used instead.
  actualizadoEn: z.string().optional(),
});

export const ProductoEliminadoSchema = z.object({
  productoId: z.string().uuid(),
  actualizadoEn: z.string().optional(),
});

export interface CatalogEventRef {
  id: string;
  timestamp: string;
}

export function validateCatalogPayload<T>(
  schema: z.ZodSchema<T>,
  payload: unknown,
  eventName: string
): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `ValidationError: payload inválido para ${eventName}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
  return parsed.data;
}

export function parseProductoCambios(cambios: Record<string, unknown>): ProductoProjectionChanges {
  const precio =
    cambios.precio === undefined || cambios.precio === null ? null : Number(cambios.precio);
  if (precio !== null && (!Number.isFinite(precio) || precio < 0)) {
    throw new Error("Precio inválido en producto.actualizado");
  }
  return {
    sku: typeof cambios.sku === "string" ? cambios.sku : null,
    precio,
    activo: typeof cambios.activo === "boolean" ? cambios.activo : null,
    unidad: typeof cambios.unidad === "string" ? cambios.unidad : null,
  };
}

function productSourceTimestamp(
  product: { actualizado_en?: string; actualizadoEn?: string },
  event: CatalogEventRef
): string {
  return product.actualizado_en ?? product.actualizadoEn ?? event.timestamp;
}

/**
 * Validation failures are producer bugs: replaying the event forever cannot
 * fix them, so the inbox entry is dropped with an error log instead of
 * blocking `producto.creado` until the job lands in the DLQ.
 */
function isPermanentCatalogEventError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.message.startsWith("ValidationError:") || err.message.startsWith("Precio inválido");
}

export async function handleProductoCreado(
  client: PoolClient,
  event: CatalogEventRef,
  payload: unknown
): Promise<void> {
  const { producto } = validateCatalogPayload(ProductoCreadoSchema, payload, "producto.creado");
  await applyProductoCreado(client, event.id, productSourceTimestamp(producto, event), {
    id: producto.id,
    sku: producto.sku,
    precio: producto.precio,
    moneda: producto.moneda,
    unidad: producto.unidad,
    activo: producto.activo ?? true,
  });
  // Updates/deletes that arrived before this create were buffered; apply them
  // now so the projection converges without a manual replay.
  await replayPendingCatalogEvents(client, producto.id);
}

export async function handleProductoActualizado(
  client: PoolClient,
  event: CatalogEventRef,
  payload: unknown
): Promise<void> {
  const { productoId, cambios, actualizadoEn } = validateCatalogPayload(
    ProductoActualizadoSchema,
    payload,
    "producto.actualizado"
  );
  const sourceUpdatedAt = actualizadoEn ?? event.timestamp;
  const result = await applyProductoActualizado(
    client,
    event.id,
    sourceUpdatedAt,
    productoId,
    parseProductoCambios(cambios)
  );
  if (result !== "missing") return;
  await bufferCatalogEvent(client, {
    eventId: event.id,
    productoId,
    nombreEvento: "producto.actualizado",
    payload: { productoId, cambios, ...(actualizadoEn ? { actualizadoEn } : {}) },
    eventTimestamp: new Date(sourceUpdatedAt),
  });
  log.warn(
    `[consumer:ordenes] buffered producto.actualizado for ${productoId}: projection row not created yet`
  );
}

export async function handleProductoEliminado(
  client: PoolClient,
  event: CatalogEventRef,
  payload: unknown
): Promise<void> {
  const { productoId, actualizadoEn } = validateCatalogPayload(
    ProductoEliminadoSchema,
    payload,
    "producto.eliminado"
  );
  const sourceUpdatedAt = actualizadoEn ?? event.timestamp;
  const result = await applyProductoEliminado(client, event.id, sourceUpdatedAt, productoId);
  if (result !== "missing") return;
  await bufferCatalogEvent(client, {
    eventId: event.id,
    productoId,
    nombreEvento: "producto.eliminado",
    payload: { productoId, ...(actualizadoEn ? { actualizadoEn } : {}) },
    eventTimestamp: new Date(sourceUpdatedAt),
  });
  log.warn(
    `[consumer:ordenes] buffered producto.eliminado for ${productoId}: projection row not created yet`
  );
}

async function applyPendingCatalogEvent(
  client: PoolClient,
  item: PendingCatalogEvent
): Promise<void> {
  if (item.nombreEvento === "producto.actualizado") {
    const payload = validateCatalogPayload(
      ProductoActualizadoSchema,
      item.payload,
      item.nombreEvento
    );
    await applyProductoActualizado(
      client,
      item.eventId,
      payload.actualizadoEn ?? item.eventTimestamp.toISOString(),
      payload.productoId,
      parseProductoCambios(payload.cambios)
    );
    return;
  }

  const payload = validateCatalogPayload(ProductoEliminadoSchema, item.payload, item.nombreEvento);
  await applyProductoEliminado(
    client,
    item.eventId,
    payload.actualizadoEn ?? item.eventTimestamp.toISOString(),
    payload.productoId
  );
}

export async function replayPendingCatalogEvents(
  client: PoolClient,
  productoId: string
): Promise<void> {
  const pending = await listPendingCatalogEvents(client, productoId);
  if (pending.length === 0) return;

  const done: string[] = [];
  for (const item of pending) {
    try {
      await applyPendingCatalogEvent(client, item);
    } catch (err) {
      if (!isPermanentCatalogEventError(err)) throw err;
      log.error(
        { err, eventId: item.eventId, productoId, eventName: item.nombreEvento },
        "discarding invalid buffered catalog event"
      );
    }
    done.push(item.eventId);
  }
  await deletePendingCatalogEvents(client, done);
  log.info(
    `[consumer:ordenes] replayed ${done.length} buffered catalog event(s) for ${productoId}`
  );
}
