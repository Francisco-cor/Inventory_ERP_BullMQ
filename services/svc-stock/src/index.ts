import Fastify, { type FastifyBaseLogger } from "fastify";
import rateLimit from "@fastify/rate-limit";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { registerSecurity } from "@erp/auth";
import { pool, waitForDatabase, getPoolMetrics } from "./db/pool.js";
import { runMigrations } from "./db/migrate.js";
import { stockRoutes } from "./routes/stock.js";
import { alertasRoutes } from "./routes/alertas.js";
import { healthRoutes } from "./routes/health.js";
import { adminRoutes } from "./routes/admin.js";
import { registerSwagger } from "./routes/swagger.js";
import { startEventConsumer } from "./events/consumer.js";
import { eventBus } from "./events/bus.js";
import { startOutboxRelay, stopOutboxRelay } from "./jobs/outbox-relay.js";
import { startRetentionJob, stopRetentionJob } from "./jobs/retention.js";
import { createLogger, correlationStore, normalizeCorrelationId } from "@erp/logger";
import { attachBusErrorHandler } from "@erp/event-bus";
import "./config.js";
import {
  createMetrics,
  registerHttpMetrics,
  createMetricsHandler,
  startMetricsUpdater,
} from "@erp/metrics";
import { initTracing, shutdownTracing } from "@erp/tracing";
import { isShuttingDown, setShuttingDown } from "./state.js";
import { requireAdmin } from "./plugins/auth.js";

const PORT = Number(process.env.PORT ?? 3003);
const HOST = process.env.HOST ?? "0.0.0.0";

const logger: FastifyBaseLogger = createLogger({ service: "svc-stock" });
const metrics = createMetrics("svc-stock");
const app = Fastify({
  loggerInstance: logger,
  // Detrás de nginx: confía en 1 proxy para que request.ip sea el cliente real
  // y el rate limit no colapse a una sola IP.
  trustProxy: (_address, hop) => hop === 0,
  bodyLimit: 262_144,
});
let metricsUpdater: NodeJS.Timeout | null = null;

async function bootstrap() {
  await initTracing("svc-stock");
  await waitForDatabase();

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await runMigrations(client);
  } finally {
    await client.end();
  }

  app.addHook("onRequest", async (request, reply) => {
    const headers = request.headers as Record<string, string>;
    const correlationId = normalizeCorrelationId(
      (headers["x-correlation-id"] as string) ?? (headers["x-request-id"] as string)
    );
    const requestId = (headers["x-request-id"] as string) ?? correlationId;
    const ctx = {
      correlationId: correlationId ?? randomUUID(),
      requestId: requestId ?? correlationId ?? randomUUID(),
    };
    correlationStore.enterWith(ctx);
    reply.header("X-Correlation-Id", ctx.correlationId);
    reply.header("X-Request-Id", ctx.requestId);
  });

  registerHttpMetrics(app, "svc-stock", metrics);
  app.get("/metrics", createMetricsHandler(metrics));

  await registerSecurity(app);

  await app.register(rateLimit, {
    global: true,
    max: 200,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, context) => ({
      error: "TooManyRequests",
      message: `Demasiadas peticiones. Máximo ${context.max} por minuto.`,
      statusCode: 429,
      timestamp: new Date().toISOString(),
    }),
  });

  app.setErrorHandler((err, _req, reply) => {
    const e = err as { validation?: unknown; message?: string };
    if (e.validation) {
      return reply.status(400).send({
        error: "ValidationError",
        message: e.message ?? "Validation error",
        statusCode: 400,
        timestamp: new Date().toISOString(),
      });
    }
    app.log.error(err);
    return reply.status(500).send({
      error: "InternalServerError",
      message: "Error interno del servidor",
      statusCode: 500,
      timestamp: new Date().toISOString(),
    });
  });

  await registerSwagger(app);
  await app.register(healthRoutes);
  await app.register(stockRoutes, { prefix: "/api/v1/stock" });
  await app.register(alertasRoutes, { prefix: "/api/v1/stock/alertas" });
  await app.register(adminRoutes, { prefix: "/admin" });

  try {
    const { createBullBoard } = await import("@bull-board/api");
    const { BullMQAdapter } = await import("@bull-board/api/bullMQAdapter");
    const { FastifyAdapter } = await import("@bull-board/fastify");
    const { Queue } = await import("bullmq");
    const serverAdapter = new FastifyAdapter();
    serverAdapter.setBasePath("/admin/queues");
    const q = new Queue("events-svc-stock", {
      connection: {
        host: process.env.REDIS_HOST ?? "redis",
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: process.env.REDIS_PASSWORD || undefined,
      },
    });
    attachBusErrorHandler(q, { logger: app.log, label: `bull-board:${q.name}` });
    createBullBoard({ queues: [new BullMQAdapter(q)], serverAdapter });
    await app.register(async (adminApp) => {
      adminApp.addHook("preHandler", requireAdmin);
      await adminApp.register(serverAdapter.registerPlugin(), { prefix: "/admin/queues" });
    });
    app.log.info("Bull Board registered at /admin/queues");
  } catch (e) {
    app.log.warn({ err: e }, "Bull Board not available");
  }

  await startEventConsumer();
  startOutboxRelay();
  startRetentionJob();

  metricsUpdater = startMetricsUpdater(metrics, "svc-stock", {
    getPoolMetrics,
    getEventBusMetrics: () => eventBus.getMetrics(),
    getOutboxPending: async () => {
      try {
        const { rows } = await pool.query(
          "SELECT COUNT(*)::int AS pending FROM outbox WHERE published_at IS NULL AND estado = 'pending'"
        );
        return rows[0].pending as number;
      } catch {
        return null;
      }
    },
    getOutboxLag: async () => {
      try {
        const { rows } = await pool.query(
          "SELECT EXTRACT(EPOCH FROM (NOW() - MIN(created_at)))::int AS lag FROM outbox WHERE published_at IS NULL AND estado = 'pending'"
        );
        // Sin filas pendientes el lag es 0 (dato válido); si la consulta falla
        // el getter devuelve null y el updater cuenta el fallo.
        return (rows[0].lag as number) ?? 0;
      } catch {
        return null;
      }
    },
    getOutboxDeliveryMetrics: async () => {
      try {
        const { rows } = await pool.query(
          `SELECT destination,
                  COUNT(*) FILTER (WHERE estado = 'pending' AND published_at IS NULL)::int AS pending,
                  COALESCE(EXTRACT(EPOCH FROM (NOW() - MIN(created_at) FILTER
                    (WHERE estado = 'pending' AND published_at IS NULL)))::int, 0) AS "lagSeconds",
                  COUNT(*) FILTER (WHERE estado = 'dlq')::int AS dlq
           FROM outbox_deliveries GROUP BY destination`
        );
        return rows;
      } catch {
        return null;
      }
    },
  });

  await app.listen({ port: PORT, host: HOST });
  app.log.info(`svc-stock listening on http://${HOST}:${PORT}`);
  app.log.info(`Swagger UI: http://${HOST}:${PORT}/docs`);
  app.log.info(`Metrics: http://${HOST}:${PORT}/metrics`);
}

bootstrap().catch((err) => {
  logger.error({ err }, "[fatal] Failed to start svc-stock");
  process.exit(1);
});

async function gracefulShutdown(signal: string): Promise<void> {
  if (isShuttingDown) return;
  setShuttingDown(true);
  logger.info(`[shutdown] ${signal} received — draining (10s timeout)`);
  const timeout = setTimeout(() => {
    logger.error("[shutdown] forced exit after 10s");
    process.exit(1);
  }, 10_000);
  timeout.unref?.();

  try {
    if (metricsUpdater) clearInterval(metricsUpdater);
    await stopOutboxRelay().catch((e) => logger.error({ err: e }, "[shutdown] stopOutboxRelay"));
    await stopRetentionJob().catch((e) => logger.error({ err: e }, "[shutdown] stopRetentionJob"));
    try {
      await app.close();
    } catch (e) {
      logger.error({ err: e }, "[shutdown] app.close");
    }
    try {
      const server = app.server as unknown as {
        closeAllConnections?: () => void;
        closeIdleConnections?: () => void;
      };
      server.closeAllConnections?.();
      server.closeIdleConnections?.();
    } catch {
      void 0;
    }
    await eventBus.close().catch((e) => logger.error({ err: e }, "[shutdown] eventBus.close"));
    await shutdownTracing().catch((e) => logger.error({ err: e }, "[shutdown] tracing"));
    await pool.end().catch((e) => logger.error({ err: e }, "[shutdown] pool.end"));
    logger.info("[shutdown] graceful exit");
    clearTimeout(timeout);
    process.exit(0);
  } catch (e) {
    logger.error({ err: e }, "[shutdown] failed");
    clearTimeout(timeout);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
process.on("SIGUSR2", () => void gracefulShutdown("SIGUSR2"));
