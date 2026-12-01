import { createLogger } from "@erp/logger";
import { EVENTS } from "@erp/event-bus";
import type {
  DomainEvent,
  StockReservadoPayload,
  StockInsuficientePayload,
} from "@erp/shared-types";
import { z } from "zod";
import type { PoolClient } from "pg";
import { pool, rollbackTransaction } from "../db/pool.js";
import {
  CANCELADA_POR_SAGA_STOCK,
  cancelarOrdenPorStockInsuficiente,
} from "../domain/cancellation.js";
import { publishEvent } from "./publisher.js";
import { eventBus } from "./bus.js";
import type { ServiceMetrics } from "@erp/metrics";
import {
  handleProductoActualizado,
  handleProductoCreado,
  handleProductoEliminado,
} from "../catalog/catalog-inbox.js";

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
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

async function onProductoCreado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  await storeCatalogEvent(event, async (client) => {
    await handleProductoCreado(client, { id: event.id, timestamp: event.timestamp }, event.payload);
  });
}

async function onProductoActualizado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  await storeCatalogEvent(event, async (client) => {
    await handleProductoActualizado(
      client,
      { id: event.id, timestamp: event.timestamp },
      event.payload
    );
  });
}

async function onProductoEliminado(event: DomainEvent): Promise<void> {
  assertExpectedSource(event, "svc-productos");
  await storeCatalogEvent(event, async (client) => {
    await handleProductoEliminado(
      client,
      { id: event.id, timestamp: event.timestamp },
      event.payload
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
    await rollbackTransaction(client);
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

    const motivo = `Stock insuficiente para SKU ${sku}`;
    const cancelacion = await cancelarOrdenPorStockInsuficiente(client, ordenId, motivo);

    if (cancelacion) {
      observeConfirmation(metrics, "cancelada", cancelacion.creadaEn);
      await publishEvent(
        EVENTS.ORDEN_CANCELADA,
        {
          ordenId,
          motivo,
          canceladaEn: cancelacion.canceladaEn.toISOString(),
          canceladaPor: CANCELADA_POR_SAGA_STOCK,
        },
        event.correlationId,
        client
      );
      log.info(`[consumer:ordenes] Orden ${ordenId} cancelada — stock insuficiente (${sku})`);
    }
    await client.query("COMMIT");
  } catch (err) {
    await rollbackTransaction(client);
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
