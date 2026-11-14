import Fastify, { type FastifyBaseLogger, type FastifyInstance, type FastifyReply } from "fastify";
import rateLimit from "@fastify/rate-limit";
import {
  clearSessionCookies,
  CSRF_COOKIE,
  getSessionTtlSeconds,
  readCookie,
  registerSecurity,
  requireAuth,
  setSessionCookies,
  signSession,
  type AuthUser,
} from "@erp/auth";
import { createLogger, correlationStore, normalizeCorrelationId } from "@erp/logger";
import { validateAuthEnv } from "@erp/env";
import { randomUUID } from "node:crypto";
import { authenticateUser, loadUsers, type AuthUserRecord } from "./users.js";

const env = validateAuthEnv(process.env);
const logger: FastifyBaseLogger = createLogger({ service: "svc-auth" });
const users: AuthUserRecord[] = loadUsers(env.AUTH_USERS);

export interface BuildAppOptions {
  users?: AuthUserRecord[];
  loggerInstance?: FastifyBaseLogger;
}

function unauthorized(reply: FastifyReply, message: string): void {
  reply.status(401).send({
    error: "Unauthorized",
    message,
    statusCode: 401,
    timestamp: new Date().toISOString(),
  });
}

function serviceUnavailable(reply: FastifyReply, message: string): void {
  reply.status(503).send({
    error: "ServiceUnavailable",
    message,
    statusCode: 503,
    timestamp: new Date().toISOString(),
  });
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const activeUsers = options.users ?? users;
  const app = Fastify({
    loggerInstance: options.loggerInstance ?? logger,
    trustProxy: (_address, hop) => hop === 0,
    bodyLimit: 16 * 1024,
  });

  app.addHook("onRequest", async (request, reply) => {
    const headers = request.headers as Record<string, string>;
    const correlationId = normalizeCorrelationId(
      headers["x-correlation-id"] ?? headers["x-request-id"]
    );
    const ctx = {
      correlationId: correlationId ?? randomUUID(),
      requestId: headers["x-request-id"] ?? correlationId ?? randomUUID(),
    };
    correlationStore.enterWith(ctx);
    reply.header("X-Correlation-Id", ctx.correlationId);
    reply.header("X-Request-Id", ctx.requestId);
  });

  await registerSecurity(app);

  await app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: "1 minute",
    errorResponseBuilder: (_req, context) => ({
      error: "TooManyRequests",
      message: `Demasiadas peticiones. Máximo ${context.max} por minuto.`,
      statusCode: 429,
      timestamp: new Date().toISOString(),
    }),
  });

  app.setErrorHandler((err, request, reply) => {
    request.log.error({ err }, "[svc-auth] unhandled error");
    if (reply.sent) return;
    // Errores de validación/rate-limit traen statusCode 4xx: no los convierta
    // en 500 (el handler por defecto de Fastify sí los respeta).
    const error = err as { statusCode?: number; code?: string; message?: string };
    const statusCode = error.statusCode ?? 500;
    if (statusCode >= 400 && statusCode < 500) {
      reply.status(statusCode).send({
        error: error.code ?? "BadRequest",
        message: error.message,
        statusCode,
        timestamp: new Date().toISOString(),
      });
      return;
    }
    reply.status(500).send({
      error: "InternalServerError",
      message: "Error interno del servidor",
      statusCode: 500,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/health", async () => ({
    status: "ok",
    service: "svc-auth",
    checks: { users: activeUsers.length > 0 ? "configured" : "disabled" },
    timestamp: new Date().toISOString(),
  }));

  app.post<{ Body: { username?: unknown; password?: unknown } }>(
    "/api/v1/auth/login",
    {
      config: {
        // Fuerza bruta: 5 intentos por IP y minuto, además del scrypt.
        rateLimit: { max: 5, timeWindow: "1 minute" },
      },
      schema: {
        body: {
          type: "object",
          required: ["username", "password"],
          additionalProperties: false,
          properties: {
            username: { type: "string", minLength: 1, maxLength: 64 },
            password: { type: "string", minLength: 1, maxLength: 256 },
          },
        },
        response: {
          200: {
            type: "object",
            properties: {
              user: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  role: { type: "string" },
                },
              },
              csrfToken: { type: "string" },
              expiresAt: { type: "string" },
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (activeUsers.length === 0) {
        return serviceUnavailable(reply, "Login deshabilitado: AUTH_USERS no está configurado");
      }
      if (!process.env.JWT_SECRET) {
        return serviceUnavailable(reply, "Login deshabilitado: JWT_SECRET no está configurado");
      }

      const { username, password } = request.body as { username: string; password: string };
      const user = authenticateUser(activeUsers, username, password);
      if (!user) {
        request.log.warn({ ip: request.ip }, "[svc-auth] login fallido");
        return unauthorized(reply, "Credenciales inválidas");
      }

      const session = signSession(user, { ttlSeconds: getSessionTtlSeconds() });
      setSessionCookies(reply, session);
      request.log.info({ user: user.id, role: user.role, ip: request.ip }, "[svc-auth] login ok");
      return reply.send({
        user: { id: user.id, role: user.role },
        csrfToken: session.csrfToken,
        expiresAt: session.expiresAt,
      });
    }
  );

  app.post("/api/v1/auth/logout", async (_request, reply) => {
    clearSessionCookies(reply);
    return reply.status(204).send();
  });

  app.get("/api/v1/auth/session", { preHandler: requireAuth }, async (request, reply) => {
    // `requireAuth` también acepta API key/Bearer; este endpoint describe la
    // sesión del navegador, así que exige explícitamente la cookie.
    if (request.auth?.kind !== "session") {
      return unauthorized(reply, "Sesión no iniciada");
    }
    const csrfToken = readCookie(request, CSRF_COOKIE);
    return reply.send({
      user: request.auth.user ?? { id: "unknown", role: request.auth.role },
      csrfToken: csrfToken ?? null,
      expiresAt: null,
    });
  });

  return app;
}

async function start(): Promise<void> {
  const app = await buildApp();
  if (users.length === 0) {
    app.log.warn("[svc-auth] AUTH_USERS vacío: login del dashboard deshabilitado");
  }
  if (!env.JWT_SECRET) {
    app.log.warn("[svc-auth] JWT_SECRET ausente: no se pueden emitir sesiones");
  }
  await app.listen({ port: env.PORT, host: env.HOST });
  app.log.info(`svc-auth listening on http://${env.HOST}:${env.PORT}`);

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info(`[shutdown] ${signal} received`);
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

if (process.env.NODE_ENV !== "test") {
  start().catch((err) => {
    logger.error({ err }, "[fatal] Failed to start svc-auth");
    process.exit(1);
  });
}

export type { AuthUser };
