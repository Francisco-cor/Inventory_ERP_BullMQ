import { randomUUID } from "node:crypto";
import {
  getEventBusDestinations,
  isCurrentSchemaVersion,
  nextRetryDelayMs,
  unsupportedSchemaVersionMessage,
} from "@erp/event-bus";
import type { DomainEvent, EventName, ServiceName } from "@erp/shared-types";
import type pg from "pg";

export interface OutboxRelayLogger {
  info(objOrMessage: string | Record<string, unknown>, message?: string): void;
  error(objOrMessage: string | Record<string, unknown>, message?: string): void;
}

export interface OutboxRelayEventBus {
  publishRawToDestination(event: DomainEvent, destination: ServiceName): Promise<void>;
}

export interface OutboxRelayOptions {
  serviceName: ServiceName;
  pool: pg.Pool;
  eventBus: OutboxRelayEventBus;
  logger: OutboxRelayLogger;
  pollIntervalMs?: number;
  leaseMs?: number;
  maxAttempts?: number;
  batchSize?: number;
}

interface DeliveryRow {
  id: string;
  nombre_evento: string;
  payload: unknown;
  correlation_id: string;
  created_at: Date;
  schema_version: string;
  destination: ServiceName;
  leaseToken: string;
}

export interface OutboxRelay {
  start(): void;
  stop(): Promise<void>;
  /** Runs a single claim/publish cycle. Exposed for deterministic tests. */
  tick(): Promise<void>;
}

const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 20;

export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const {
    serviceName,
    pool,
    eventBus,
    logger,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    leaseMs = DEFAULT_LEASE_MS,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    batchSize = DEFAULT_BATCH_SIZE,
  } = options;

  let timer: NodeJS.Timeout | null = null;
  let running = false;

  function start(): void {
    if (timer) return;
    logger.info(`[outbox-relay:${serviceName}] started — poll ${pollIntervalMs}ms`);
    timer = setInterval(
      () =>
        void tick().catch((e) =>
          logger.error({ err: e }, `[outbox-relay:${serviceName}] tick failed`)
        ),
      pollIntervalMs
    );
    void tick().catch(() => void 0);
  }

  async function stop(): Promise<void> {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      for (const row of await claimBatch()) {
        // The relay publishes with the version stored at write time. Publishing an
        // event whose contract no longer matches would silently corrupt consumers.
        if (!isCurrentSchemaVersion(row.schema_version)) {
          const message = unsupportedSchemaVersionMessage(row.schema_version, row.nombre_evento);
          await markFailed(row, message, { forceDlq: true });
          logger.error(
            {
              outboxId: row.id,
              destination: row.destination,
              schemaVersion: row.schema_version,
            },
            "outbox delivery dead-lettered: unsupported schema version"
          );
          continue;
        }

        const event: DomainEvent = {
          id: row.id,
          name: row.nombre_evento as EventName,
          payload: row.payload,
          timestamp: new Date(row.created_at).toISOString(),
          source: serviceName,
          correlationId: row.correlation_id,
          schemaVersion: row.schema_version,
        };
        try {
          await eventBus.publishRawToDestination(event, row.destination);
          await markPublished(row);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          await markFailed(row, message);
          logger.error(
            { outboxId: row.id, destination: row.destination, error: message },
            "outbox delivery failed"
          );
        }
      }
    } finally {
      running = false;
    }
  }

  async function claimBatch(): Promise<DeliveryRow[]> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const destinations = getEventBusDestinations(serviceName);
      // Only materialize deliveries for events still awaiting publication. Rows
      // already published or dead-lettered must never be revived here.
      await client.query(
        `INSERT INTO outbox_deliveries (outbox_id, destination)
         SELECT o.id, d.destination FROM outbox o
         CROSS JOIN unnest($1::text[]) AS d(destination)
         WHERE o.estado = 'pending' AND o.published_at IS NULL
         ON CONFLICT (outbox_id, destination) DO NOTHING`,
        [destinations]
      );
      const { rows } = await client.query(
        `SELECT o.id, o.nombre_evento, o.payload, o.correlation_id, o.created_at,
                o.schema_version, d.destination
         FROM outbox_deliveries d JOIN outbox o ON o.id = d.outbox_id
         WHERE d.published_at IS NULL AND d.estado = 'pending'
           AND o.estado = 'pending' AND o.published_at IS NULL
           AND (d.next_attempt_at IS NULL OR d.next_attempt_at <= NOW())
           AND (d.lease_until IS NULL OR d.lease_until < NOW())
         ORDER BY d.created_at ASC, o.created_at ASC LIMIT $1
         FOR UPDATE OF d SKIP LOCKED`,
        [batchSize]
      );
      const leaseToken = randomUUID();
      for (const row of rows) {
        await client.query(
          `UPDATE outbox_deliveries SET lease_token = $3,
           lease_until = NOW() + ($4 * INTERVAL '1 millisecond')
           WHERE outbox_id = $1 AND destination = $2`,
          [row.id, row.destination, leaseToken, leaseMs]
        );
      }
      await client.query("COMMIT");
      return rows.map((row) => ({
        ...row,
        destination: row.destination as ServiceName,
        leaseToken,
      }));
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        // Never return a connection with an open transaction/locks to the pool.
        client.release(rollbackErr as Error);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function markPublished(row: DeliveryRow): Promise<void> {
    await pool.query(
      `WITH delivered AS (
         UPDATE outbox_deliveries
         SET published_at = NOW(), estado = 'published',
             lease_token = NULL, lease_until = NULL, next_attempt_at = NULL
         WHERE outbox_id = $1 AND destination = $2 AND lease_token = $3
         RETURNING outbox_id
       )
       UPDATE outbox o
       SET estado = CASE
             WHEN EXISTS (SELECT 1 FROM outbox_deliveries x WHERE x.outbox_id = o.id AND x.estado = 'dlq')
               THEN 'failed'
             ELSE 'published'
           END,
           published_at = CASE
             WHEN EXISTS (SELECT 1 FROM outbox_deliveries x WHERE x.outbox_id = o.id AND x.estado = 'dlq')
               THEN o.published_at
               ELSE NOW()
             END
       FROM delivered d
       WHERE o.id = d.outbox_id
         AND NOT EXISTS (SELECT 1 FROM outbox_deliveries p WHERE p.outbox_id = o.id AND p.published_at IS NULL AND p.estado = 'pending')`,
      [row.id, row.destination, row.leaseToken]
    );
  }

  async function markFailed(
    row: DeliveryRow,
    message: string,
    options: { forceDlq?: boolean } = {}
  ): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `UPDATE outbox_deliveries
         SET attempts = attempts + 1, last_error = $4, lease_token = NULL, lease_until = NULL
         WHERE outbox_id = $1 AND destination = $2 AND lease_token = $3
         RETURNING outbox_id, destination, attempts`,
        [row.id, row.destination, row.leaseToken, message.slice(0, 1000)]
      );
      const failed = rows[0] as
        { outbox_id: string; destination: string; attempts: number } | undefined;
      if (!failed) {
        // The lease was lost; another relay instance owns this delivery now.
        await client.query("COMMIT");
        return;
      }

      if (options.forceDlq || failed.attempts >= maxAttempts) {
        await client.query(
          `INSERT INTO outbox_delivery_dlq
             (outbox_id, destination, nombre_evento, payload, correlation_id, attempts, last_error)
           SELECT $1, $2, nombre_evento, payload, correlation_id, $3, $4
           FROM outbox WHERE id = $1
           ON CONFLICT (outbox_id, destination) DO NOTHING`,
          [failed.outbox_id, failed.destination, failed.attempts, message.slice(0, 1000)]
        );
        await client.query(
          `UPDATE outbox_deliveries
           SET estado = 'dlq', dead_lettered_at = NOW(), next_attempt_at = NULL
           WHERE outbox_id = $1 AND destination = $2`,
          [failed.outbox_id, failed.destination]
        );
        await client.query(
          `UPDATE outbox SET estado = 'failed'
           WHERE id = $1
             AND EXISTS (SELECT 1 FROM outbox_deliveries WHERE outbox_id = $1 AND estado = 'dlq')
             AND NOT EXISTS (SELECT 1 FROM outbox_deliveries WHERE outbox_id = $1 AND estado = 'pending' AND published_at IS NULL)`,
          [failed.outbox_id]
        );
      } else {
        const delayMs = nextRetryDelayMs(failed.attempts);
        await client.query(
          `UPDATE outbox_deliveries
           SET next_attempt_at = NOW() + ($3 * INTERVAL '1 millisecond')
           WHERE outbox_id = $1 AND destination = $2`,
          [failed.outbox_id, failed.destination, delayMs]
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackErr) {
        // Never return a connection with an open transaction/locks to the pool.
        client.release(rollbackErr as Error);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  return { start, stop, tick };
}
