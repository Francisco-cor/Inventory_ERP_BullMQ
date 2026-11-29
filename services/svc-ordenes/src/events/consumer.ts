import { createLogger } from "@erp/logger";
import { EVENTS } from "@erp/event-bus";
import type {
  DomainEvent,
  StockReservadoPayload,
  StockInsuficientePayload,
} from "@erp/shared-types";
import { z } from "zod";
import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import { publishEvent } from "./publisher.js";
import { eventBus } from "./bus.js";
import type { ServiceMetrics } from "@erp/metrics";

function observeConfirmation(
  metrics: ServiceMetrics | undefined,
  result: "confirmada" | "cancelada",
  creadaEn: Date
): void {
  if (!metrics) return;
  const latencySeconds = Math.max(0, (Date.now() - new Date(creadaEn).getTime()) / 1000);
  metrics.orderConfirmationLatency.observe({ service: "svc-ordenes", result }, latencySeconds);
}

const log = createLogger({ service: "svc-ordenes" });

const StockReservadoSchema = z.object({
  ordenId: z.string().uuid(),
  items: z.array(z.object({ productoId: z.string().uuid(), cantidad: z.number().int().min(1) })),
});

const StockInsuficienteSchema = z.object({
  ordenId: z.string().uuid(),
  sku: z.string().min(1),
  disponible: z.number().int().min(0),
  requerido: z.number().int().min(1),
});

const ProductoCreadoSchema = z.object({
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

const ProductoActualizadoSchema = z.object({
  productoId: z.string().uuid(),
  cambios: z.record(z.unknown()),
});

const ProductoEliminadoSchema = z.object({ productoId: z.string().uuid() });

function validateOrThrow<T>(schema: z.ZodSchema<T>, payload: unknown, eventName: string): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(
      `ValidationError: payload inválido para ${eventName}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
  return parsed.data;
}

function assertExpectedSource(event: DomainEvent, expected: string): void {
  if (event.source !== expected) {
    throw new Error(
      `ValidationError: ${event.name} debe provenir de ${expected}, recibido de ${event.source}`
    );
  }
}

async function isAlreadyProcessed(
  client: PoolClient,
  eventId: string,
  eventName: string
): Promise<boolean> {
  const { rowCount } = await client.query(
    "INSERT INTO eventos_recibidos (event_id, nombre_evento) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING",
    [eventId, eventName]
  );
  return (rowCount ?? 0) === 0;
}

async function storeCatalogEvent(
  event: DomainEvent,
  apply: (client: PoolClient) => Promise<void>
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      return;
    }
    await apply(client);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

function productSourceTimestamp(
  product: { actualizado_en?: string; actualizadoEn?: string },
  event: DomainEvent
): string {
  return product.actualizado_en ?? product.actualizadoEn ?? event.timestamp;
}

async function onProductoCreado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  const { producto } = validateOrThrow(ProductoCreadoSchema, event.payload, event.name);
  await storeCatalogEvent(event, async (client) => {
    await client.query(
      `INSERT INTO catalogo_productos
         (producto_id, sku, precio, moneda, unidad, activo, version_precio, source_event_id, source_updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8)
       ON CONFLICT (producto_id) DO UPDATE SET
         sku = EXCLUDED.sku,
         precio = EXCLUDED.precio,
         moneda = EXCLUDED.moneda,
         unidad = EXCLUDED.unidad,
         activo = EXCLUDED.activo,
         version_precio = catalogo_productos.version_precio
           + CASE WHEN catalogo_productos.precio IS DISTINCT FROM EXCLUDED.precio THEN 1 ELSE 0 END,
         source_event_id = EXCLUDED.source_event_id,
         source_updated_at = EXCLUDED.source_updated_at,
         synced_at = NOW()
       WHERE catalogo_productos.source_updated_at <= EXCLUDED.source_updated_at`,
      [
        producto.id,
        producto.sku,
        producto.precio,
        producto.moneda ?? "USD",
        producto.unidad ?? "unidad",
        producto.activo,
        event.id,
        productSourceTimestamp(producto, event),
      ]
    );
  });
}

async function onProductoActualizado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  const { productoId, cambios } = validateOrThrow(
    ProductoActualizadoSchema,
    event.payload,
    event.name
  );
  const sku = typeof cambios.sku === "string" ? cambios.sku : null;
  const precio =
    cambios.precio === undefined || cambios.precio === null ? null : Number(cambios.precio);
  const activo = typeof cambios.activo === "boolean" ? cambios.activo : null;
  const unidad = typeof cambios.unidad === "string" ? cambios.unidad : null;
  if (precio !== null && (!Number.isFinite(precio) || precio < 0)) {
    throw new Error(`Precio inválido en ${event.name}`);
  }

  await storeCatalogEvent(event, async (client) => {
    const { rows } = await client.query<{ source_updated_at: Date }>(
      "SELECT source_updated_at FROM catalogo_productos WHERE producto_id = $1 FOR UPDATE",
      [productoId]
    );
    if (rows.length === 0) throw new Error(`Proyección de catálogo ausente para ${productoId}`);
    if (new Date(rows[0].source_updated_at) >= new Date(event.timestamp)) return;

    await client.query(
      `UPDATE catalogo_productos
       SET sku = COALESCE($2, sku),
           precio = COALESCE($3, precio),
           activo = COALESCE($4, activo),
           unidad = COALESCE($5, unidad),
           version_precio = version_precio +
             CASE WHEN $3 IS NOT NULL AND precio IS DISTINCT FROM $3 THEN 1 ELSE 0 END,
           source_event_id = $6, source_updated_at = $7, synced_at = NOW()
       WHERE producto_id = $1`,
      [productoId, sku, precio, activo, unidad, event.id, event.timestamp]
    );
  });
}

async function onProductoEliminado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  const { productoId } = validateOrThrow(ProductoEliminadoSchema, event.payload, event.name);
  await storeCatalogEvent(event, async (client) => {
    const { rows } = await client.query<{ source_updated_at: Date }>(
      "SELECT source_updated_at FROM catalogo_productos WHERE producto_id = $1 FOR UPDATE",
      [productoId]
    );
    if (rows.length === 0) throw new Error(`Proyección de catálogo ausente para ${productoId}`);
    if (new Date(rows[0].source_updated_at) >= new Date(event.timestamp)) return;
    await client.query(
      `UPDATE catalogo_productos
       SET activo = false, source_event_id = $2, source_updated_at = $3, synced_at = NOW()
       WHERE producto_id = $1`,
      [productoId, event.id, event.timestamp]
    );
  });
}

// stock.reservado → confirmar orden + emitir orden.confirmada
async function onStockReservado(
  event: DomainEvent<StockReservadoPayload>,
  metrics?: ServiceMetrics
): Promise<void> {
  validateOrThrow(StockReservadoSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-stock");

  const { ordenId } = event.payload;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      log.info(`[consumer:ordenes] Skipping duplicate ${event.id}`);
      return;
    }

    // Lock the order row so a concurrent cancellation cannot interleave
    // between reading the state and publishing the derived event.
    const { rows } = await client.query<{ estado: string }>(
      "SELECT estado FROM ordenes WHERE id = $1 FOR UPDATE",
      [ordenId]
    );
    const estado = rows[0]?.estado;

    if (estado === "cancelada") {
      // Cancellation won the race: stock reserved after the cancellation
      // event was consumed. Re-emit the cancellation so the stock consumer
      // releases the already-active reservation (it is idempotent by event id).
      await publishEvent(
        EVENTS.ORDEN_CANCELADA,
        {
          ordenId,
          motivo: "Compensación: reserva de stock tardía tras la cancelación",
        },
        event.correlationId,
        client
      );
      log.warn(
        `[consumer:ordenes] Reserva tardía para orden cancelada ${ordenId}; compensación emitida`
      );
    } else if (estado === "pendiente") {
      const { rows: updated } = await client.query<{ creada_en: Date }>(
        `UPDATE ordenes SET estado = 'confirmada', actualizada_en = NOW()
         WHERE id = $1 AND estado = 'pendiente'
         RETURNING creada_en`,
        [ordenId]
      );
      if (updated.length > 0) {
        observeConfirmation(metrics, "confirmada", updated[0].creada_en);
        await publishEvent(
          EVENTS.ORDEN_CONFIRMADA,
          { ordenId, confirmadaEn: new Date().toISOString() },
          event.correlationId,
          client
        );
        log.info(`[consumer:ordenes] Orden ${ordenId} confirmada`);
      }
    } else if (estado === undefined) {
      log.warn(`[consumer:ordenes] Orden ${ordenId} no existe; reserva sin compensar`);
    } else {
      log.warn(
        `[consumer:ordenes] stock.reservado duplicado para orden ${ordenId} en estado ${estado}`
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// stock.insuficiente → cancelar orden
async function onStockInsuficiente(
  event: DomainEvent<StockInsuficientePayload>,
  metrics?: ServiceMetrics
): Promise<void> {
  validateOrThrow(StockInsuficienteSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-stock");

  const { ordenId, sku } = event.payload;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      log.info(`[consumer:ordenes] Skipping duplicate ${event.id}`);
      return;
    }

    const { rows: updated } = await client.query<{ creada_en: Date }>(
      `UPDATE ordenes SET estado = 'cancelada', actualizada_en = NOW()
       WHERE id = $1 AND estado = 'pendiente'
       RETURNING creada_en`,
      [ordenId]
    );

    if (updated.length > 0) {
      observeConfirmation(metrics, "cancelada", updated[0].creada_en);
      await publishEvent(
        EVENTS.ORDEN_CANCELADA,
        { ordenId, motivo: `Stock insuficiente para SKU ${sku}` },
        event.correlationId,
        client
      );
      log.info(`[consumer:ordenes] Orden ${ordenId} cancelada — stock insuficiente (${sku})`);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export function startEventConsumer(metrics?: ServiceMetrics): void {
  eventBus.subscribe(EVENTS.PRODUCTO_CREADO, onProductoCreado);
  eventBus.subscribe(EVENTS.PRODUCTO_ACTUALIZADO, onProductoActualizado);
  eventBus.subscribe(EVENTS.PRODUCTO_ELIMINADO, onProductoEliminado);
  eventBus.subscribe<StockReservadoPayload>(EVENTS.STOCK_RESERVADO, (event) =>
    onStockReservado(event, metrics)
  );
  eventBus.subscribe<StockInsuficientePayload>(EVENTS.STOCK_INSUFICIENTE, (event) =>
    onStockInsuficiente(event, metrics)
  );
  eventBus.startWorker();
}
