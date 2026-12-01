import client from "prom-client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

type MetricsRequest = FastifyRequest & { __metricsStart?: bigint };

export interface ServiceMetrics {
  registry: client.Registry;
  httpRequestsTotal: client.Counter<string>;
  httpDuration: client.Histogram<string>;
  eventsPublished: client.Counter<string>;
  eventsConsumed: client.Counter<string>;
  eventsFailed: client.Counter<string>;
  eventsUnsupportedVersion: client.Counter<string>;
  eventsDlq: client.Counter<string>;
  eventsBusErrors: client.Counter<string>;
  outboxMetricsScrapeFailed: client.Counter<string>;
  outboxPending: client.Gauge<string>;
  outboxLag: client.Gauge<string>;
  outboxDeliveryPending: client.Gauge<string>;
  outboxDeliveryLag: client.Gauge<string>;
  outboxDeliveryDlq: client.Gauge<string>;
  sseClients: client.Gauge<string>;
  dbPoolTotal: client.Gauge<string>;
  dbPoolIdle: client.Gauge<string>;
  dbPoolWaiting: client.Gauge<string>;
  dbBreakerState: client.Gauge<string>;
  slaWarnings: client.Counter<string>;
  orderConfirmationLatency: client.Histogram<string>;
}

export function createMetrics(service: string): ServiceMetrics {
  const registry = new client.Registry();
  // Default Node.js metrics (process, nodejs)
  client.collectDefaultMetrics({ register: registry, prefix: `${service.replace(/-/g, "_")}_` });

  const httpRequestsTotal = new client.Counter({
    name: "http_requests_total",
    help: "Total HTTP requests",
    labelNames: ["method", "route", "status", "service"] as const,
    registers: [registry],
  });

  const httpDuration = new client.Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP request duration",
    labelNames: ["method", "route", "status", "service"] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [registry],
  });

  const eventsPublished = new client.Counter({
    name: "events_published_total",
    help: "Events published via event bus",
    labelNames: ["event_name", "service"] as const,
    registers: [registry],
  });

  const eventsConsumed = new client.Counter({
    name: "events_consumed_total",
    help: "Events consumed via event bus",
    labelNames: ["event_name", "service"] as const,
    registers: [registry],
  });

  const eventsFailed = new client.Counter({
    name: "events_failed_total",
    help: "Events failed (DLQ)",
    labelNames: ["event_name", "service", "error_type"] as const,
    registers: [registry],
  });

  const eventsUnsupportedVersion = new client.Counter({
    name: "events_unsupported_version_total",
    help: "Events rejected because their schema version is unsupported",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const eventsDlq = new client.Counter({
    name: "events_dlq_total",
    help: "Events moved permanently to the DLQ",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const eventsBusErrors = new client.Counter({
    name: "events_bus_errors_total",
    help: "Errors emitted by BullMQ Queue/Worker connections",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const outboxMetricsScrapeFailed = new client.Counter({
    name: "outbox_metrics_scrape_failed_total",
    help: "Outbox metric scrapes that failed (DB unavailable); the gauge is left unset",
    labelNames: ["service", "metric"] as const,
    registers: [registry],
  });

  const outboxPending = new client.Gauge({
    name: "outbox_pending",
    help: "Pending outbox messages",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const outboxLag = new client.Gauge({
    name: "outbox_lag_seconds",
    help: "Age of oldest pending outbox message in seconds",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const outboxDeliveryPending = new client.Gauge({
    name: "outbox_delivery_pending",
    help: "Pending outbox deliveries by destination",
    labelNames: ["service", "destination"] as const,
    registers: [registry],
  });

  const outboxDeliveryLag = new client.Gauge({
    name: "outbox_delivery_lag_seconds",
    help: "Age of the oldest pending outbox delivery by destination",
    labelNames: ["service", "destination"] as const,
    registers: [registry],
  });

  const outboxDeliveryDlq = new client.Gauge({
    name: "outbox_delivery_dlq",
    help: "Outbox deliveries in the service-owned DLQ by destination",
    labelNames: ["service", "destination"] as const,
    registers: [registry],
  });

  const sseClients = new client.Gauge({
    name: "sse_clients",
    help: "Connected SSE clients",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const dbPoolTotal = new client.Gauge({
    name: "db_pool_total",
    help: "DB pool total connections",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const dbPoolIdle = new client.Gauge({
    name: "db_pool_idle",
    help: "DB pool idle connections",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const dbPoolWaiting = new client.Gauge({
    name: "db_pool_waiting",
    help: "DB pool waiting requests",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const dbBreakerState = new client.Gauge({
    name: "db_breaker_state",
    help: "Current database circuit breaker state (one for the active state)",
    labelNames: ["service", "state"] as const,
    registers: [registry],
  });

  const slaWarnings = new client.Counter({
    name: "sla_warnings_total",
    help: "SLA warnings generated",
    labelNames: ["service"] as const,
    registers: [registry],
  });

  const orderConfirmationLatency = new client.Histogram({
    name: "order_confirmation_latency_seconds",
    help: "Order confirmation latency (from created to confirmed/cancelled)",
    labelNames: ["service", "result"] as const,
    buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60],
    registers: [registry],
  });

  return {
    registry,
    httpRequestsTotal,
    httpDuration,
    eventsPublished,
    eventsConsumed,
    eventsFailed,
    eventsUnsupportedVersion,
    eventsDlq,
    eventsBusErrors,
    outboxMetricsScrapeFailed,
    outboxPending,
    outboxLag,
    outboxDeliveryPending,
    outboxDeliveryLag,
    outboxDeliveryDlq,
    sseClients,
    dbPoolTotal,
    dbPoolIdle,
    dbPoolWaiting,
    dbBreakerState,
    slaWarnings,
    orderConfirmationLatency,
  };
}

/**
 * Registra hooks Fastify para métricas HTTP.
 * Debe llamarse antes de registrar rutas.
 */
export function registerHttpMetrics(
  app: FastifyInstance,
  service: string,
  metrics: ServiceMetrics
): void {
  app.addHook("onRequest", async (req) => {
    (req as MetricsRequest).__metricsStart = process.hrtime.bigint();
  });

  app.addHook("onResponse", async (req, reply) => {
    const start = (req as MetricsRequest).__metricsStart;
    const durationSec = start ? Number(process.hrtime.bigint() - start) / 1e9 : 0;
    // Never label with the raw URL: unmatched paths are attacker-controlled and
    // would create one Prometheus series per request (cardinality DoS).
    const route = req.routeOptions?.url ?? "unmatched";
    const labels = {
      method: req.method,
      route,
      status: String(reply.statusCode),
      service,
    };
    metrics.httpRequestsTotal.inc(labels);
    metrics.httpDuration.observe(labels, durationSec);
  });
}

/**
 * Handler para GET /metrics (prometheus scrape).
 * Protegido opcionalmente por ADMIN_API_KEY en prod (se deja abierto para Prometheus interno).
 */
export function createMetricsHandler(metrics: ServiceMetrics) {
  return async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header("Content-Type", metrics.registry.contentType);
    return reply.send(await metrics.registry.metrics());
  };
}

/**
 * Actualiza gauges de DB pool y outbox periódicamente.
 */
export function startMetricsUpdater(
  metrics: ServiceMetrics,
  service: string,
  getters: {
    getPoolMetrics?: () => {
      totalCount: number;
      idleCount: number;
      waitingCount: number;
      breakerState?: string;
    };
    // `null` significa "no se pudo leer" (DB caída): la serie no se actualiza
    // y se incrementa outbox_metrics_scrape_failed_total. Nunca se publica 0.
    getOutboxPending?: () => Promise<number | null>;
    getOutboxLag?: () => Promise<number | null>;
    getOutboxDeliveryMetrics?: () => Promise<Array<{
      destination: string;
      pending: number;
      lagSeconds: number;
      dlq: number;
    }> | null>;
    getSseClients?: () => number;
    getEventBusMetrics?: () => {
      published: number;
      consumed: number;
      failed: number;
      unsupportedVersion: number;
      dlq: number;
      errors?: number;
      byEvent?: Record<string, { published: number; consumed: number; failed: number }>;
    };
  },
  intervalMs = 5000
): NodeJS.Timeout {
  return setInterval(async () => {
    try {
      if (getters.getPoolMetrics) {
        const p = getters.getPoolMetrics();
        metrics.dbPoolTotal.set({ service }, p.totalCount);
        metrics.dbPoolIdle.set({ service }, p.idleCount);
        metrics.dbPoolWaiting.set({ service }, p.waitingCount);
        if (p.breakerState) {
          for (const state of ["closed", "open", "half_open"]) {
            metrics.dbBreakerState.set({ service, state }, p.breakerState === state ? 1 : 0);
          }
        }
      }
      if (getters.getOutboxPending) {
        const pending = await getters.getOutboxPending();
        if (pending === null) {
          metrics.outboxMetricsScrapeFailed.inc({ service, metric: "outbox_pending" });
        } else {
          metrics.outboxPending.set({ service }, pending);
        }
      }
      if (getters.getOutboxLag) {
        const lag = await getters.getOutboxLag();
        if (lag === null) {
          metrics.outboxMetricsScrapeFailed.inc({ service, metric: "outbox_lag" });
        } else {
          metrics.outboxLag.set({ service }, lag);
        }
      }
      if (getters.getOutboxDeliveryMetrics) {
        const deliveryMetrics = await getters.getOutboxDeliveryMetrics();
        if (deliveryMetrics === null) {
          metrics.outboxMetricsScrapeFailed.inc({
            service,
            metric: "outbox_delivery",
          });
        }
        for (const delivery of deliveryMetrics ?? []) {
          const labels = { service, destination: delivery.destination };
          metrics.outboxDeliveryPending.set(labels, delivery.pending);
          metrics.outboxDeliveryLag.set(labels, delivery.lagSeconds);
          metrics.outboxDeliveryDlq.set(labels, delivery.dlq);
        }
      }
      if (getters.getSseClients) {
        metrics.sseClients.set({ service }, getters.getSseClients());
      }
      if (getters.getEventBusMetrics) {
        const current = getters.getEventBusMetrics();
        const previous = eventBusMetricSnapshots.get(service) ?? {
          published: 0,
          consumed: 0,
          failed: 0,
          unsupportedVersion: 0,
          dlq: 0,
          errors: 0,
          byEvent: {},
        };
        const currentByEvent = current.byEvent ?? {};
        const previousByEvent = previous.byEvent ?? {};
        const eventNames = new Set([
          ...Object.keys(currentByEvent),
          ...Object.keys(previousByEvent),
        ]);
        if (eventNames.size === 0) {
          // Older event-bus versions do not expose per-event counters: keep the
          // aggregate signal visible instead of dropping it.
          incrementCounter(
            metrics.eventsPublished,
            { event_name: "unknown", service },
            current.published - previous.published
          );
          incrementCounter(
            metrics.eventsConsumed,
            { event_name: "unknown", service },
            current.consumed - previous.consumed
          );
          incrementCounter(
            metrics.eventsFailed,
            { event_name: "unknown", service, error_type: "bus" },
            current.failed - previous.failed
          );
        }
        for (const eventName of eventNames) {
          const next = currentByEvent[eventName] ?? { published: 0, consumed: 0, failed: 0 };
          const prev = previousByEvent[eventName] ?? { published: 0, consumed: 0, failed: 0 };
          incrementCounter(
            metrics.eventsPublished,
            { event_name: eventName, service },
            next.published - prev.published
          );
          incrementCounter(
            metrics.eventsConsumed,
            { event_name: eventName, service },
            next.consumed - prev.consumed
          );
          incrementCounter(
            metrics.eventsFailed,
            { event_name: eventName, service, error_type: "bus" },
            next.failed - prev.failed
          );
        }
        incrementCounter(
          metrics.eventsUnsupportedVersion,
          { service },
          current.unsupportedVersion - previous.unsupportedVersion
        );
        incrementCounter(metrics.eventsDlq, { service }, current.dlq - previous.dlq);
        incrementCounter(
          metrics.eventsBusErrors,
          { service },
          (current.errors ?? 0) - (previous.errors ?? 0)
        );
        eventBusMetricSnapshots.set(service, {
          ...current,
          errors: current.errors ?? 0,
          byEvent: currentByEvent,
        });
      }
    } catch {
      // ignore updater errors
    }
  }, intervalMs);
}

const eventBusMetricSnapshots = new Map<
  string,
  {
    published: number;
    consumed: number;
    failed: number;
    unsupportedVersion: number;
    dlq: number;
    errors: number;
    byEvent: Record<string, { published: number; consumed: number; failed: number }>;
  }
>();

function incrementCounter(
  counter: client.Counter<string>,
  labels: Record<string, string>,
  delta: number
): void {
  if (delta > 0) counter.inc(labels, delta);
}
