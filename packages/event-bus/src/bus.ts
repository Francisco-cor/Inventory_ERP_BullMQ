import { Job, Queue, UnrecoverableError, Worker } from "bullmq";
import { randomUUID } from "node:crypto";
import type { DomainEvent, EventName, ServiceName } from "@erp/shared-types";
import { validateEventPayload } from "./schemas.js";
import { createLogger } from "@erp/logger";
import { attachBusErrorHandler, getBusErrorCount } from "./errors.js";

export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
}

export interface EventBusConfig {
  serviceName: ServiceName;
  redis: RedisConfig;
}

export type EventHandler<T = unknown> = (event: DomainEvent<T>) => Promise<void>;

export const CURRENT_SCHEMA_VERSION = "1.0";

// ─── Metrics (in-memory, exposed via getMetrics) ─────────────────────────────
interface EventCounters {
  published: number;
  consumed: number;
  failed: number;
}

const metrics: EventCounters & {
  unsupportedVersion: number;
  dlq: number;
  byEvent: Record<string, EventCounters>;
} = {
  published: 0,
  failed: 0,
  consumed: 0,
  unsupportedVersion: 0,
  dlq: 0,
  byEvent: {},
};

function countersFor(eventName: string): EventCounters {
  const existing = metrics.byEvent[eventName];
  if (existing) return existing;
  const created = { published: 0, consumed: 0, failed: 0 };
  metrics.byEvent[eventName] = created;
  return created;
}

export function getBusMetrics() {
  const byEvent: Record<string, EventCounters> = {};
  for (const [name, counters] of Object.entries(metrics.byEvent)) {
    byEvent[name] = { ...counters };
  }
  return {
    published: metrics.published,
    failed: metrics.failed,
    consumed: metrics.consumed,
    unsupportedVersion: metrics.unsupportedVersion,
    dlq: metrics.dlq,
    errors: getBusErrorCount(),
    byEvent,
  };
}

const TRANSIENT_KEYWORDS = [
  "econnrefused",
  "etimedout",
  "econnreset",
  "connect",
  "timeout",
  "unavailable",
  "redis",
  "network",
] as const;

function extractErrorType(reason: string): string {
  const colonIdx = reason.indexOf(":");
  if (colonIdx > 0 && colonIdx < 40) return reason.slice(0, colonIdx).trim();
  return reason.slice(0, 50).trim();
}

function classifyError(reason: string): "transient" | "permanent" {
  const lower = reason.toLowerCase();
  return TRANSIENT_KEYWORDS.some((k) => lower.includes(k)) ? "transient" : "permanent";
}

export interface FailedJob {
  id: string;
  eventName: string;
  failedReason: string;
  attemptsMade: number;
  timestamp: number;
  correlationId?: string;
}

export interface DlqErrorStat {
  errorType: string;
  count: number;
  classification: "transient" | "permanent";
}

export interface DlqStats {
  total: number;
  transient: number;
  permanent: number;
  byErrorType: DlqErrorStat[];
}

// Default destinations are the services that actually run a consumer worker.
// svc-productos only publishes today: routing events to its queue would leave
// jobs waiting forever and grow Redis without bound. Add a service here only
// after it subscribes to events and calls startWorker().
const ALL_SERVICES_DEFAULT: ServiceName[] = ["svc-ordenes", "svc-stock", "svc-obs"];

function getAllServices(): ServiceName[] {
  const env = process.env.EVENT_BUS_SERVICES;
  if (env && env.trim().length > 0) {
    return [
      ...new Set(
        env
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean) as ServiceName[]
      ),
    ];
  }
  return [...ALL_SERVICES_DEFAULT];
}

export function getEventBusDestinations(_sourceService?: ServiceName): ServiceName[] {
  // Do not add the source service automatically: publishing to a queue without
  // a worker (svc-productos today) creates jobs that are never consumed.
  // Services that consume their own events (svc-obs) are part of the default
  // destination list; keep EVENT_BUS_SERVICES aligned with real workers.
  return getAllServices();
}

function queueName(service: ServiceName): string {
  return `events-${service}`;
}

export function registerService(service: ServiceName): void {
  if (!ALL_SERVICES_DEFAULT.includes(service)) {
    ALL_SERVICES_DEFAULT.push(service);
  }
}

// Retries must outlive a transient consumer outage (DB failover, deploy).
// 10 attempts with exponential backoff spans roughly 8.5 minutes before a job
// is declared failed; the outbox keeps its own lease/retry state and the
// failed job remains visible for replay in /admin/dlq.
const JOB_OPTIONS = {
  attempts: 10,
  backoff: { type: "exponential" as const, delay: 1_000 },
  removeOnComplete: { count: 1000 },
  // Keep enough failed jobs for triage and replay, but bound Redis growth.
  // Redis runs with noeviction, so an unbounded failed set would eventually
  // stop all writes instead of silently evicting jobs.
  removeOnFail: { count: 5000, age: 7 * 24 * 60 * 60 },
} as const;

export function createEventBus(config: EventBusConfig) {
  const { serviceName, redis } = config;
  const connection = {
    host: redis.host,
    port: redis.port,
    ...(redis.password ? { password: redis.password } : {}),
  };
  const logger = createLogger({ service: serviceName });

  // BullMQ emits `error` on every Queue/Worker; without a listener Node throws
  // and a transient Redis failure kills the process. Subscribe on creation and
  // count the failures for events_bus_errors_total.
  function createQueue(target: ServiceName): Queue {
    const q = new Queue(queueName(target), { connection });
    attachBusErrorHandler(q, { logger, label: `queue:${queueName(target)}` });
    return q;
  }

  // One publish queue per service for fan-out — dynamic via EVENT_BUS_SERVICES
  const initialServices = getAllServices();
  if (!initialServices.includes(serviceName)) initialServices.push(serviceName);
  const publishQueues = new Map<ServiceName, Queue>(
    initialServices.map((s) => [s, createQueue(s)])
  );

  // This service's own queue (used for the worker and DLQ reads)
  const myQueue = publishQueues.get(serviceName)!;

  let worker: Worker | undefined;

  // Registered handlers per event name
  const handlers = new Map<EventName, Array<EventHandler>>();

  function subscribe<T = unknown>(name: EventName, handler: EventHandler<T>): void {
    const existing = handlers.get(name) ?? [];
    handlers.set(name, [...existing, handler as EventHandler]);
  }

  function startWorker(concurrency = 5): void {
    worker = new Worker<DomainEvent>(
      queueName(serviceName),
      async (job) => {
        const event = job.data;
        // Schema version negotiation — skip unknown versions (permanent, no retry)
        if (event.schemaVersion !== CURRENT_SCHEMA_VERSION) {
          metrics.unsupportedVersion += 1;
          logger.warn(
            { eventId: event.id, eventName: event.name, schemaVersion: event.schemaVersion },
            "unknown schemaVersion — moving to DLQ"
          );
          throw new UnrecoverableError(
            `Unsupported schemaVersion ${event.schemaVersion} for ${event.name}`
          );
        }
        // Validate payload for known events (permanent error if invalid)
        try {
          validateEventPayload(event.name, event.payload);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          logger.error(
            { eventId: event.id, eventName: event.name, error: msg },
            "payload validation failed — permanent"
          );
          throw new UnrecoverableError(err instanceof Error ? err.message : String(err));
        }
        const eventHandlers = handlers.get(event.name) ?? [];
        for (const h of eventHandlers) {
          await h(event);
        }
        // Count only successful deliveries: a handler failure is retried and
        // must not inflate events_consumed_total.
        metrics.consumed += 1;
        countersFor(event.name).consumed += 1;
      },
      { connection, concurrency }
    );

    attachBusErrorHandler(worker, {
      logger,
      label: `worker:${queueName(serviceName)}`,
    });

    worker.on("failed", (job, err) => {
      metrics.failed += 1;
      if (job?.name) countersFor(job.name).failed += 1;
      // A job is in the DLQ when it will not be retried again: either the error
      // is explicitly unrecoverable or all configured attempts were consumed.
      const attempts = job?.opts.attempts ?? 1;
      const exhausted = (job?.attemptsMade ?? 0) >= attempts;
      if (err instanceof UnrecoverableError || exhausted) metrics.dlq += 1;
      logger.error(
        { jobId: job?.id, eventName: job?.name, attempts: job?.attemptsMade, error: err.message },
        "job failed"
      );
    });

    worker.on("completed", (job) => {
      logger.info({ jobId: job.id, eventName: job.name }, "job completed");
    });

    logger.info({ queue: queueName(serviceName) }, "worker started");
  }

  async function publish<T>(name: EventName, payload: T, correlationId?: string): Promise<string> {
    // Validate before publish (fail fast on bad payload)
    validateEventPayload(name, payload);
    const event: DomainEvent<T> = {
      id: randomUUID(),
      name,
      payload,
      timestamp: new Date().toISOString(),
      source: serviceName,
      correlationId: correlationId ?? randomUUID(),
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };

    // Fan-out: deliver to every service queue concurrently (dynamic)
    const targetServices = getEventBusDestinations(serviceName);
    await Promise.all(
      targetServices.map((s) => {
        let q = publishQueues.get(s);
        if (!q) {
          q = createQueue(s);
          publishQueues.set(s, q);
        }
        return q.add(name, event, { ...JOB_OPTIONS, jobId: event.id });
      })
    );

    metrics.published += 1;
    countersFor(name).published += 1;
    logger.info(
      { eventId: event.id, eventName: name, correlationId: event.correlationId },
      "event published"
    );

    return event.id;
  }

  async function enqueueToDestination(event: DomainEvent, destination: ServiceName): Promise<void> {
    let q = publishQueues.get(destination);
    if (!q) {
      q = createQueue(destination);
      publishQueues.set(destination, q);
    }
    await q.add(event.name, event, { ...JOB_OPTIONS, jobId: event.id });
  }

  // Publish a pre-constructed DomainEvent to one destination (used by the durable outbox relay).
  async function publishRawToDestination(
    event: DomainEvent,
    destination: ServiceName
  ): Promise<void> {
    validateEventPayload(event.name, event.payload);
    if (event.schemaVersion !== CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `ValidationError: cannot publishRaw with schemaVersion ${event.schemaVersion}`
      );
    }
    await enqueueToDestination(event, destination);
    metrics.published += 1;
    countersFor(event.name).published += 1;
  }

  // Publish a pre-constructed DomainEvent to every configured destination.
  async function publishRaw(event: DomainEvent): Promise<void> {
    validateEventPayload(event.name, event.payload);
    if (event.schemaVersion !== CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `ValidationError: cannot publishRaw with schemaVersion ${event.schemaVersion}`
      );
    }
    await Promise.all(
      getEventBusDestinations(serviceName).map((destination) =>
        enqueueToDestination(event, destination)
      )
    );
    metrics.published += 1;
    countersFor(event.name).published += 1;
  }

  async function getFailedJobs(start = 0, end = 99): Promise<FailedJob[]> {
    const jobs = await myQueue.getFailed(start, end);
    return jobs.map((job) => ({
      id: job.id ?? "unknown",
      eventName: job.name,
      failedReason: job.failedReason ?? "unknown",
      attemptsMade: job.attemptsMade,
      timestamp: job.timestamp,
      correlationId: (job.data as DomainEvent | undefined)?.correlationId,
    }));
  }

  async function getFailedJobStats(): Promise<DlqStats> {
    // Fetch up to 1 000 failed jobs to build stats (avoids loading unbounded data)
    const jobs = await myQueue.getFailed(0, 999);
    const counts = new Map<string, { count: number; classification: "transient" | "permanent" }>();
    for (const job of jobs) {
      const reason = job.failedReason ?? "unknown";
      const errorType = extractErrorType(reason);
      const classification = classifyError(reason);
      const existing = counts.get(errorType);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(errorType, { count: 1, classification });
      }
    }
    const byErrorType: DlqErrorStat[] = [...counts.entries()]
      .map(([errorType, { count, classification }]) => ({ errorType, count, classification }))
      .sort((a, b) => b.count - a.count);
    const transient = byErrorType
      .filter((e) => e.classification === "transient")
      .reduce((sum, e) => sum + e.count, 0);
    return { total: jobs.length, transient, permanent: jobs.length - transient, byErrorType };
  }

  async function retryJob(jobId: string): Promise<void> {
    const job = await Job.fromId(myQueue, jobId);
    if (!job) throw new Error(`Job ${jobId} not found in queue ${queueName(serviceName)}`);
    await job.retry("failed");
  }

  async function ping(): Promise<void> {
    // BullMQ 5.8x types Queue.client as the minimal IRedisClient interface,
    // which does not expose PING. Issuing a public queue command is adapter
    // agnostic and still proves Redis connectivity.
    await myQueue.getJobCounts("wait");
  }

  async function close(): Promise<void> {
    await worker?.close();
    await Promise.all([...publishQueues.values()].map((q) => q.close()));
  }

  return {
    publish,
    publishRaw,
    publishRawToDestination,
    getDestinations: () => getEventBusDestinations(serviceName),
    subscribe,
    startWorker,
    getFailedJobs,
    getFailedJobStats,
    retryJob,
    ping,
    close,
    getMetrics: getBusMetrics,
  };
}

export type EventBus = ReturnType<typeof createEventBus>;
