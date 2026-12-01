import { createLogger } from "@erp/logger";
import { Queue, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import { EVENTS, attachBusErrorHandler } from "@erp/event-bus";
import { pool, rollbackTransaction } from "../db/pool.js";
import { publishEvent } from "../events/publisher.js";
import { config } from "../config.js";
import { segundosPendiente } from "./sla-policy.js";
import type { ServiceMetrics } from "@erp/metrics";

const log = createLogger({ service: "svc-obs" });

const SLA_THRESHOLD_SECONDS = config.SLA_THRESHOLD_SECONDS;
const CHECK_INTERVAL_MS = config.SLA_CHECK_INTERVAL_MS;

const QUEUE_NAME = "sla-checker";
const LOCK_KEY = "svc-obs:sla-checker:lock";
// Keep the lock alive for the configured interval plus a safety margin. A TTL
// shorter than the interval lets a slow check overlap with another replica.
const LOCK_TTL_MS = Math.max(config.SLA_LOCK_TTL_MS, CHECK_INTERVAL_MS + 10_000);

let queue: Queue | undefined;
let worker: Worker | undefined;

export async function startSlaChecker(
  redis: {
    host: string;
    port: number;
    password?: string;
  },
  metrics?: ServiceMetrics
): Promise<void> {
  const connection = {
    host: redis.host,
    port: redis.port,
    ...(redis.password ? { password: redis.password } : {}),
  };

  queue = new Queue(QUEUE_NAME, { connection });
  attachBusErrorHandler(queue, { logger: log, label: `queue:${QUEUE_NAME}` });

  // Remove any existing repeatable jobs from previous runs
  const repeatableJobs = await queue.getRepeatableJobs();
  for (const job of repeatableJobs) {
    await queue.removeRepeatableByKey(job.key);
  }

  // Schedule the repeating job
  await queue.add("check-sla", {}, { repeat: { every: CHECK_INTERVAL_MS } });

  worker = new Worker(
    QUEUE_NAME,
    async () => {
      // Distributed lock: only one svc-obs instance runs the check per interval.
      // Uses SET NX PX so the lock auto-expires if the process crashes mid-check.
      const redisClient = await queue!.client;
      const lockValue = randomUUID();
      // BullMQ's IRedisClient exposes a minimal SET signature without NX and
      // does not guarantee ioredis varargs across adapters. runCommand keeps
      // the atomic SET NX PX semantics for any supported Redis client.
      const acquired = await redisClient.runCommand("set", [
        LOCK_KEY,
        lockValue,
        "PX",
        String(LOCK_TTL_MS),
        "NX",
      ]);

      if (acquired !== "OK") {
        log.info("[sla-checker] Lock held by another instance — skipping run");
        return;
      }

      try {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          // Claim and mark in one statement. RETURNING is essential: an order
          // can be confirmed/cancelled between the SELECT and the UPDATE, and
          // publishing rows that were not actually transitioned produces false
          // SLA warnings and duplicates across replicas/iterations.
          const { rows } = await client.query<{
            orden_id: string;
            creada_en: Date;
          }>(
            `UPDATE ordenes_sla
             SET estado_sla = 'sla_warning'
             WHERE estado_sla = 'pendiente'
               AND creada_en < NOW() - ($1 * INTERVAL '1 second')
             RETURNING orden_id, creada_en`,
            [SLA_THRESHOLD_SECONDS]
          );

          if (rows.length === 0) {
            await client.query("COMMIT");
            return;
          }

          // Publish through the outbox so SLA warnings have the same delivery
          // guarantees and audit trail as every other domain event.
          for (const row of rows) {
            const alert = {
              ordenId: row.orden_id,
              creadaEn: row.creada_en.toISOString(),
              segundosPendiente: segundosPendiente(row.creada_en),
            };
            log.info(`[sla-checker] SLA_WARNING: orden ${row.orden_id}`);
            metrics?.slaWarnings.inc({ service: "svc-obs" });
            await publishEvent(EVENTS.SLA_WARNING, alert, row.orden_id, client);
          }
          await client.query("COMMIT");
        } catch (err) {
          try {
            await rollbackTransaction(client);
          } catch {
            void 0;
          }
          throw err;
        } finally {
          client.release();
        }
      } finally {
        // Release the lock only if we still hold it (guards against TTL expiry + re-acquisition)
        const current = await redisClient.get(LOCK_KEY);
        if (current === lockValue) {
          await redisClient.del(LOCK_KEY);
        }
      }
    },
    { connection }
  );

  attachBusErrorHandler(worker, { logger: log, label: `worker:${QUEUE_NAME}` });

  worker.on("failed", (job, err) => {
    log.error({ err, jobId: job?.id }, "[sla-checker] job failed");
  });

  log.info(
    `[sla-checker] Started — threshold: ${SLA_THRESHOLD_SECONDS}s, interval: ${CHECK_INTERVAL_MS}ms`
  );
}

export async function stopSlaChecker(): Promise<void> {
  await worker?.close();
  await queue?.close();
}
