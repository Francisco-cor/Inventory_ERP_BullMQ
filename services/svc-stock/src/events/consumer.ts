import { createLogger } from "@erp/logger";
import { EVENTS } from "@erp/event-bus";
import type {
  DomainEvent,
  OrdenCreadaPayload,
  OrdenCanceladaPayload,
  OrdenEnviadaPayload,
} from "@erp/shared-types";
import type { PoolClient } from "pg";
import { z } from "zod";
import { pool, rollbackTransaction } from "../db/pool.js";
import { publishEvent } from "./publisher.js";
import { eventBus } from "./bus.js";
import { evaluarReserva, tipoAlertaStock } from "../domain/stock-policy.js";

const log = createLogger({ service: "svc-stock" });

const STOCK_UMBRAL = Number(process.env.STOCK_ALERTA_UMBRAL ?? 10);

const OrdenCreadaSchema = z.object({
  orden: z.object({
    id: z.string().uuid(),
    estado: z.string(),
    lineas: z.array(
      z.object({
        productoId: z.string().uuid(),
        sku: z.string().min(1),
        cantidad: z.number().int().min(1),
        precioUnitario: z.number().min(0),
        unidad: z.string().optional(),
      })
    ),
    total: z.number().min(0),
    moneda: z.string().length(3).optional(),
    creadaEn: z.string(),
    actualizadaEn: z.string().optional(),
  }),
});

const OrdenEnviadaSchema = z.object({
  ordenId: z.string().uuid(),
  enviadaEn: z.string(),
});

const OrdenCanceladaSchema = z.object({
  ordenId: z.string().uuid(),
  motivo: z.string().optional(),
});

const ProductoCreadoSchema = z.object({
  producto: z.object({ id: z.string().uuid(), sku: z.string().min(1) }),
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

// Serializes all saga steps for one order. orden.creada and orden.cancelada
// can be processed concurrently (worker concurrency > 1), so without this lock
// a cancellation could observe no reservation, let the creation reserve after
// it commits, and leave stock reserved for a cancelled order forever.
async function lockOrden(client: PoolClient, ordenId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [ordenId]);
}

// Low-stock alerts must converge in both directions: creating them when stock
// falls below the threshold and closing them when it is replenished.
async function resolverAlertaSiCorresponde(
  client: PoolClient,
  productoId: string,
  disponible: number
): Promise<void> {
  if (disponible < STOCK_UMBRAL) return;
  const { rows } = await client.query<{ sku: string }>(
    `UPDATE alertas_stock
     SET resuelta = true, resuelta_en = NOW()
     WHERE producto_id = $1 AND resuelta = false
     RETURNING sku`,
    [productoId]
  );
  for (const row of rows) {
    await publishEvent(
      EVENTS.STOCK_ALERTA_RESUELTA,
      { productoId, sku: row.sku, disponible, umbral: STOCK_UMBRAL },
      undefined,
      client
    );
  }
}

// Inserts the event id inside an active transaction so that a rollback also
// reverts the idempotency record, preventing events from being silently
// skipped when the surrounding transaction failed and the job is retried.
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

// Consumers only apply effects from the service that owns the aggregate.
// Redis is an internal bus, but a compromised producer must not be able to
// reserve inventory or cancel orders by writing arbitrary events.
function assertExpectedSource(event: DomainEvent, expected: string): void {
  if (event.source !== expected) {
    throw new Error(
      `ValidationError: ${event.name} debe provenir de ${expected}, recibido de ${event.source}`
    );
  }
}

// orden.creada → intentar reservar stock
async function onOrdenCreada(event: DomainEvent<OrdenCreadaPayload>): Promise<void> {
  validateOrThrow(OrdenCreadaSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-ordenes");
  const { orden } = event.payload;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await lockOrden(client, orden.id);

    // Idempotency check runs inside the transaction so a later ROLLBACK also
    // rolls back this record, letting the job be safely retried on failure.
    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      log.info(`[consumer:stock] Skipping duplicate ${event.id}`);
      return;
    }

    // If cancellation won the race, never reserve stock for this order.
    const { rows: canceladas } = await client.query(
      "SELECT 1 FROM ordenes_canceladas WHERE orden_id = $1",
      [orden.id]
    );
    if (canceladas.length > 0) {
      await client.query("COMMIT");
      log.warn(`[consumer:stock] Orden ${orden.id} ya cancelada — no se reserva stock`);
      return;
    }

    // A distinct event id for an order that already has an active reservation
    // must not reserve twice. The advisory lock serializes concurrent events.
    const { rows: existingReservations } = await client.query(
      "SELECT 1 FROM reservas WHERE orden_id = $1 AND estado = 'activa' LIMIT 1",
      [orden.id]
    );
    if (existingReservations.length > 0) {
      await client.query("COMMIT");
      log.info(`[consumer:stock] Orden ${orden.id} ya tiene reservas activas — se omite`);
      return;
    }

    // SAVEPOINT before touching stock rows so we can undo reservation changes
    // on insufficient-stock but still COMMIT the idempotency record.
    await client.query("SAVEPOINT pre_reservation");

    // Deterministic lock order prevents deadlocks between concurrent orders
    // that contain the same product twice, or the same products in a
    // different order. Duplicate lines are merged before locking.
    const merged = new Map<string, (typeof orden.lineas)[number]>();
    for (const linea of orden.lineas) {
      const previous = merged.get(linea.productoId);
      merged.set(
        linea.productoId,
        previous ? { ...previous, cantidad: previous.cantidad + linea.cantidad } : { ...linea }
      );
    }
    const lineas = [...merged.values()].sort((a, b) => a.productoId.localeCompare(b.productoId));

    for (const linea of lineas) {
      // Upsert stock row if product not yet known
      await client.query(
        `INSERT INTO stock (producto_id, sku, disponible, reservado)
         VALUES ($1, $2, 0, 0)
         ON CONFLICT (producto_id) DO NOTHING`,
        [linea.productoId, linea.sku]
      );

      const { rows } = await client.query(
        "SELECT disponible FROM stock WHERE producto_id = $1 FOR UPDATE",
        [linea.productoId]
      );

      const decision = evaluarReserva(rows[0]?.disponible ?? 0, linea.cantidad);
      if (rows.length === 0 || !decision.suficiente) {
        // Roll back only the stock changes; keep the idempotency record.
        await client.query("ROLLBACK TO SAVEPOINT pre_reservation");
        await client.query("RELEASE SAVEPOINT pre_reservation");
        log.warn(`[consumer:stock] Stock insuficiente para ${linea.sku} (orden ${orden.id})`);

        await publishEvent(
          EVENTS.STOCK_INSUFICIENTE,
          {
            ordenId: orden.id,
            sku: linea.sku,
            disponible: rows[0]?.disponible ?? 0,
            requerido: linea.cantidad,
          },
          event.correlationId,
          client
        );
        await client.query("COMMIT");
        return;
      }

      await client.query(
        `UPDATE stock
         SET disponible = disponible - $1,
             reservado  = reservado  + $1,
             actualizado_en = NOW()
         WHERE producto_id = $2`,
        [linea.cantidad, linea.productoId]
      );

      await client.query(
        `INSERT INTO reservas (orden_id, producto_id, cantidad) VALUES ($1, $2, $3)`,
        [orden.id, linea.productoId, linea.cantidad]
      );

      await client.query(
        `INSERT INTO movimientos_stock (producto_id, tipo, delta, referencia_id, motivo)
         VALUES ($1, 'reserva', $2, $3, $4)`,
        [linea.productoId, -linea.cantidad, orden.id, `Reserva por orden ${orden.id}`]
      );
    }

    await client.query("RELEASE SAVEPOINT pre_reservation");

    // Derived events and low-stock alerts share the reservation transaction.
    // If Redis is unavailable, the outbox remains pending and the order event
    // can be retried without losing the state transition.
    await publishEvent(
      EVENTS.STOCK_RESERVADO,
      {
        ordenId: orden.id,
        items: lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad })),
      },
      event.correlationId,
      client
    );

    for (const linea of lineas) {
      const { rows: s } = await client.query(
        "SELECT disponible, sku FROM stock WHERE producto_id = $1",
        [linea.productoId]
      );
      if (s.length > 0) {
        await resolverAlertaSiCorresponde(client, linea.productoId, s[0].disponible);
      }
      if (s.length > 0 && s[0].disponible < STOCK_UMBRAL) {
        const tipo = tipoAlertaStock(s[0].disponible, STOCK_UMBRAL);
        if (!tipo) continue;
        // Keep the original detection time on updates; only a new alert or a
        // severity change is a new observable event.
        const { rows: previous } = await client.query<{ tipo: string }>(
          "SELECT tipo FROM alertas_stock WHERE producto_id = $1 AND resuelta = false",
          [linea.productoId]
        );
        await client.query(
          `INSERT INTO alertas_stock (producto_id, sku, nivel_actual, umbral, tipo)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (producto_id) WHERE resuelta = false
           DO UPDATE SET nivel_actual = EXCLUDED.nivel_actual,
                         tipo         = EXCLUDED.tipo`,
          [linea.productoId, s[0].sku, s[0].disponible, STOCK_UMBRAL, tipo]
        );
        if (previous.length === 0 || previous[0].tipo !== tipo) {
          await publishEvent(
            EVENTS.STOCK_ALERTA,
            {
              productoId: linea.productoId,
              sku: s[0].sku,
              disponible: s[0].disponible,
              umbral: STOCK_UMBRAL,
              tipo,
            },
            event.correlationId,
            client
          );
        }
      }
    }

    await client.query("COMMIT");
    log.info(`[consumer:stock] Stock reservado para orden ${orden.id}`);
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

// orden.cancelada → liberar reservas
async function onOrdenCancelada(event: DomainEvent<OrdenCanceladaPayload>): Promise<void> {
  validateOrThrow(OrdenCanceladaSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-ordenes");
  const { ordenId } = event.payload;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await lockOrden(client, ordenId);

    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      log.info(`[consumer:stock] Skipping duplicate ${event.id}`);
      return;
    }

    // Persist the cancellation so a late orden.creada cannot reserve stock.
    await client.query(
      "INSERT INTO ordenes_canceladas (orden_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [ordenId]
    );

    const { rows: reservas } = await client.query(
      `SELECT producto_id, cantidad FROM reservas
       WHERE orden_id = $1 AND estado = 'activa'
       ORDER BY producto_id`,
      [ordenId]
    );

    for (const reserva of reservas) {
      const { rows: stockActualizado } = await client.query(
        `UPDATE stock
         SET disponible = disponible + $1,
             reservado  = reservado  - $1,
             actualizado_en = NOW()
         WHERE producto_id = $2
         RETURNING disponible`,
        [reserva.cantidad, reserva.producto_id]
      );
      await resolverAlertaSiCorresponde(
        client,
        reserva.producto_id,
        stockActualizado[0]?.disponible ?? 0
      );

      await client.query(
        `INSERT INTO movimientos_stock (producto_id, tipo, delta, referencia_id, motivo)
         VALUES ($1, 'liberacion', $2, $3, $4)`,
        [
          reserva.producto_id,
          reserva.cantidad,
          ordenId,
          `Liberación por cancelación de orden ${ordenId}`,
        ]
      );
    }

    await client.query(
      "UPDATE reservas SET estado = 'liberada', liberada_en = NOW() WHERE orden_id = $1",
      [ordenId]
    );

    if (reservas.length > 0) {
      await publishEvent(
        EVENTS.STOCK_LIBERADO,
        {
          ordenId,
          items: reservas.map((r) => ({ productoId: r.producto_id, cantidad: r.cantidad })),
        },
        event.correlationId,
        client
      );
    }

    await client.query("COMMIT");

    log.info(`[consumer:stock] Stock liberado para orden cancelada ${ordenId}`);
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

// orden.enviada → consumir las reservas activas (el stock reservado ya salió)
async function onOrdenEnviada(event: DomainEvent<OrdenEnviadaPayload>): Promise<void> {
  validateOrThrow(OrdenEnviadaSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-ordenes");
  const { ordenId } = event.payload;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await lockOrden(client, ordenId);

    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      log.info(`[consumer:stock] Skipping duplicate ${event.id}`);
      return;
    }

    const { rows: reservas } = await client.query(
      `SELECT producto_id, cantidad FROM reservas
       WHERE orden_id = $1 AND estado = 'activa'
       ORDER BY producto_id
       FOR UPDATE`,
      [ordenId]
    );

    for (const reserva of reservas) {
      const { rowCount } = await client.query(
        `UPDATE stock
         SET reservado = reservado - $1, actualizado_en = NOW()
         WHERE producto_id = $2 AND reservado >= $1`,
        [reserva.cantidad, reserva.producto_id]
      );
      if ((rowCount ?? 0) === 0) {
        throw new Error(
          `Stock reservado inconsistente para producto ${reserva.producto_id} (orden ${ordenId})`
        );
      }

      await client.query(
        `UPDATE reservas
         SET estado = 'consumida', consumida_en = NOW()
         WHERE orden_id = $1 AND producto_id = $2 AND estado = 'activa'`,
        [ordenId, reserva.producto_id]
      );

      await client.query(
        `INSERT INTO movimientos_stock (producto_id, tipo, delta, referencia_id, motivo)
         VALUES ($1, 'consumo', 0, $2, $3)`,
        [reserva.producto_id, ordenId, `Consumo por envío de la orden ${ordenId}`]
      );
    }

    if (reservas.length > 0) {
      await publishEvent(
        EVENTS.STOCK_CONSUMIDO,
        {
          ordenId,
          items: reservas.map((r) => ({ productoId: r.producto_id, cantidad: r.cantidad })),
        },
        event.correlationId,
        client
      );
    }

    await client.query("COMMIT");
    log.info(`[consumer:stock] Reservas consumidas para orden ${ordenId}`);
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

// producto.creado → inicializar stock
async function onProductoCreado(
  event: DomainEvent<{ producto: { id: string; sku: string } }>
): Promise<void> {
  validateOrThrow(ProductoCreadoSchema, event.payload, event.name);
  assertExpectedSource(event, "svc-productos");
  const { producto } = event.payload;
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    if (await isAlreadyProcessed(client, event.id, event.name)) {
      await client.query("COMMIT");
      return;
    }

    await client.query(
      `INSERT INTO stock (producto_id, sku, disponible, reservado)
       VALUES ($1, $2, 0, 0)
       ON CONFLICT (producto_id) DO NOTHING`,
      [producto.id, producto.sku]
    );

    await client.query("COMMIT");
    log.info(`[consumer:stock] Stock inicializado para producto ${producto.sku}`);
  } catch (err) {
    await rollbackTransaction(client);
    throw err;
  } finally {
    client.release();
  }
}

export function startEventConsumer(): void {
  eventBus.subscribe(EVENTS.ORDEN_CREADA, onOrdenCreada);
  eventBus.subscribe(EVENTS.ORDEN_CANCELADA, onOrdenCancelada);
  eventBus.subscribe(EVENTS.ORDEN_ENVIADA, onOrdenEnviada);
  eventBus.subscribe(EVENTS.PRODUCTO_CREADO, onProductoCreado);
  eventBus.startWorker();
}
