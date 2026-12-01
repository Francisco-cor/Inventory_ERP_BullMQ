import type { FastifyInstance } from "fastify";
import { pool, getPoolMetrics } from "../db/pool.js";
import { eventBus } from "../events/bus.js";
import { isShuttingDown } from "../state.js";
import { withTimeout } from "@erp/resilience";

// Un probe no debe colgarse hasta el timeout de nginx (504): con 1s
// la dependencia caída se reporta como 503 de inmediato.
const PROBE_TIMEOUT_MS = 1_000;

export async function healthRoutes(app: FastifyInstance) {
  app.get(
    "/health",
    {
      schema: {
        tags: ["health"],
        summary: "Health check",
        response: {
          200: {
            type: "object",
            properties: {
              status: { type: "string" },
              service: { type: "string" },
              db: { type: "string" },
              redis: { type: "string" },
              uptime: { type: "number" },
              pool: { type: "object" },
              outboxPending: { type: "number" },
            },
          },
          503: {
            type: "object",
            properties: {
              status: { type: "string" },
              service: { type: "string" },
              db: { type: "string" },
              redis: { type: "string" },
              uptime: { type: "number" },
              pool: { type: "object" },
              outboxPending: { type: "number" },
            },
          },
        },
      },
    },
    async (_req, reply) => {
      let dbStatus = "ok";
      let redisStatus = "ok";
      let outboxPending = 0;

      try {
        await withTimeout(pool.query("SELECT 1"), PROBE_TIMEOUT_MS, "db probe");
      } catch {
        dbStatus = "error";
      }

      try {
        await withTimeout(eventBus.ping(), PROBE_TIMEOUT_MS, "redis probe");
      } catch {
        redisStatus = "error";
      }

      try {
        const { rows } = await pool.query(
          `SELECT COUNT(*)::int AS pending FROM outbox WHERE published_at IS NULL AND estado = 'pending'`
        );
        outboxPending = rows[0].pending;
      } catch {
        void 0;
      }

      const healthy = dbStatus === "ok" && redisStatus === "ok";
      if (!healthy) reply.status(503);

      return {
        status: healthy ? "ok" : "degraded",
        service: "svc-productos",
        db: dbStatus,
        redis: redisStatus,
        uptime: process.uptime(),
        pool: getPoolMetrics(),
        outboxPending,
      };
    }
  );

  app.get("/health/ready", async (_req, reply) => {
    if (isShuttingDown) {
      return reply.status(503).send({ status: "draining", reason: "shutdown" });
    }
    try {
      await withTimeout(pool.query("SELECT 1"), PROBE_TIMEOUT_MS, "db probe");
    } catch {
      return reply.status(503).send({ status: "error", reason: "db" });
    }
    try {
      await withTimeout(eventBus.ping(), PROBE_TIMEOUT_MS, "redis probe");
    } catch {
      return reply.status(503).send({ status: "error", reason: "redis" });
    }
    return reply.send({ status: "ok", service: "svc-productos" });
  });

  app.get("/health/live", async (_req, reply) => {
    return reply.send({ status: "ok", service: "svc-productos", uptime: process.uptime() });
  });
}
