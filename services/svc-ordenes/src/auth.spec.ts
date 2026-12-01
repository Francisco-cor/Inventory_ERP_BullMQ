import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { requireAdmin, requireAuth, signSession, setSessionCookies } from "@erp/auth";

const originalApiKey = process.env.ADMIN_API_KEY;
const originalApiKeys = process.env.API_KEYS;
const originalJwtSecret = process.env.JWT_SECRET;
const originalCookieSecure = process.env.SESSION_COOKIE_SECURE;
const originalNodeEnv = process.env.NODE_ENV;
const originalAllowDevAuth = process.env.ALLOW_DEV_AUTH;

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = originalApiKey;
  if (originalApiKeys === undefined) delete process.env.API_KEYS;
  else process.env.API_KEYS = originalApiKeys;
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
  if (originalCookieSecure === undefined) delete process.env.SESSION_COOKIE_SECURE;
  else process.env.SESSION_COOKIE_SECURE = originalCookieSecure;
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalAllowDevAuth === undefined) delete process.env.ALLOW_DEV_AUTH;
  else process.env.ALLOW_DEV_AUTH = originalAllowDevAuth;
});

async function buildApp() {
  const app = Fastify();
  app.get("/admin/docs", { preHandler: requireAdmin }, async () => ({ ok: true }));
  app.get("/read", { preHandler: requireAuth }, async () => ({ ok: true }));
  await app.ready();
  return app;
}

const ADMIN_KEY = "a".repeat(32);
const READ_KEY = "b".repeat(32);

describe("admin authentication", () => {
  it("rejects requests without credentials", async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/admin/docs" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("accepts the configured legacy API key as the admin actor", async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
    const app = await buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/admin/docs",
      headers: { "x-api-key": ADMIN_KEY },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    await app.close();
  });

  it("does not grant admin implicitly to a read-only API key", async () => {
    delete process.env.ADMIN_API_KEY;
    delete process.env.JWT_SECRET;
    process.env.API_KEYS = JSON.stringify([{ kid: "readonly", key: READ_KEY, scopes: ["read"] }]);
    const app = await buildApp();

    const read = await app.inject({
      method: "GET",
      url: "/read",
      headers: { "x-api-key": READ_KEY },
    });
    expect(read.statusCode).toBe(200);

    const admin = await app.inject({
      method: "GET",
      url: "/admin/docs",
      headers: { "x-api-key": READ_KEY },
    });
    expect(admin.statusCode).toBe(403);
    await app.close();
  });

  it("authenticates a session cookie and rejects a tampered one", async () => {
    process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
    process.env.SESSION_COOKIE_SECURE = "false";
    const app = Fastify();
    app.get("/me", { preHandler: requireAuth }, async (request) => request.user ?? null);
    app.get("/issue", async (_request, reply) => {
      const session = signSession({ id: "ana", role: "lector" });
      setSessionCookies(reply, session);
      return { csrfToken: session.csrfToken };
    });
    await app.ready();

    const issued = await app.inject({ method: "GET", url: "/issue" });
    const cookies = issued.headers["set-cookie"] as string[];
    const cookieHeader = cookies.map((cookie) => cookie.split(";")[0]).join("; ");

    const ok = await app.inject({ method: "GET", url: "/me", headers: { cookie: cookieHeader } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ id: "ana", role: "lector" });

    const tampered = await app.inject({
      method: "GET",
      url: "/me",
      headers: { cookie: `erp_session=${"x".repeat(20)}` },
    });
    expect(tampered.statusCode).toBe(401);
    await app.close();
  });
});

describe("development auth bypass", () => {
  function configureDevEnvironment() {
    process.env.NODE_ENV = "development";
    delete process.env.ADMIN_API_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
  }

  it("fails closed in development when ALLOW_DEV_AUTH is not true", async () => {
    configureDevEnvironment();
    delete process.env.ALLOW_DEV_AUTH;
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/admin/docs" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("grants admin only with an explicit ALLOW_DEV_AUTH=true", async () => {
    configureDevEnvironment();
    process.env.ALLOW_DEV_AUTH = "true";
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/admin/docs" });

    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it("ignores the flag outside NODE_ENV=development (staging without NODE_ENV)", async () => {
    process.env.NODE_ENV = "staging";
    process.env.ALLOW_DEV_AUTH = "true";
    delete process.env.ADMIN_API_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/read" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("never enables the bypass in production, even with the flag", async () => {
    process.env.NODE_ENV = "production";
    process.env.ALLOW_DEV_AUTH = "true";
    delete process.env.ADMIN_API_KEY;
    delete process.env.API_KEYS;
    delete process.env.JWT_SECRET;
    const app = await buildApp();

    const response = await app.inject({ method: "GET", url: "/read" });

    expect(response.statusCode).toBe(401);
    await app.close();
  });
});
