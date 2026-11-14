import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, requireAuth } from "@erp/auth";
import { createLogger } from "@erp/logger";
import { buildApp } from "./index.js";
import type { AuthUserRecord } from "./users.js";

const PASSWORD = "secret-password";
const users: AuthUserRecord[] = [
  { username: "ana", role: "admin", passwordHash: hashPassword(PASSWORD) },
  { username: "leo", role: "lector", passwordHash: hashPassword(PASSWORD) },
];

const silentLogger = createLogger({ service: "svc-auth-test", level: "silent" });
const originalJwtSecret = process.env.JWT_SECRET;
const originalCookieSecure = process.env.SESSION_COOKIE_SECURE;

beforeAll(() => {
  process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
  process.env.SESSION_COOKIE_SECURE = "false";
});

afterAll(() => {
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
  if (originalCookieSecure === undefined) delete process.env.SESSION_COOKIE_SECURE;
  else process.env.SESSION_COOKIE_SECURE = originalCookieSecure;
});

function cookieHeader(setCookie: string[] | string | undefined): string {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  return list.map((cookie) => cookie.split(";")[0]).join("; ");
}

function cookieValue(setCookie: string[] | string | undefined, name: string): string | undefined {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = list.find((cookie) => cookie.startsWith(`${name}=`));
  return match?.split(";")[0]?.split("=").slice(1).join("=");
}

describe("svc-auth", () => {
  it("logs in, exposes the session and clears it on logout", async () => {
    const app = await buildApp({ users, loggerInstance: silentLogger });

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "ana", password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    expect(login.json().user).toEqual({ id: "ana", role: "admin" });
    const cookies = login.headers["set-cookie"];
    const sessionCookie = cookieValue(cookies, "erp_session");
    const csrfCookie = cookieValue(cookies, "erp_csrf");
    expect(sessionCookie).toBeTruthy();
    expect(csrfCookie).toBeTruthy();
    expect(String(cookies)).toContain("HttpOnly");
    expect(String(cookies)).toContain("SameSite=Strict");

    const session = await app.inject({
      method: "GET",
      url: "/api/v1/auth/session",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(session.statusCode).toBe(200);
    expect(session.json().user).toEqual({ id: "ana", role: "admin" });

    const logout = await app.inject({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(logout.statusCode).toBe(204);
    expect(String(logout.headers["set-cookie"])).toContain("Max-Age=0");
    await app.close();
  });

  it("rejects invalid credentials and unauthenticated sessions", async () => {
    const app = await buildApp({ users, loggerInstance: silentLogger });

    const badLogin = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "ana", password: "wrong" },
    });
    expect(badLogin.statusCode).toBe(401);

    const noSession = await app.inject({ method: "GET", url: "/api/v1/auth/session" });
    expect(noSession.statusCode).toBe(401);
    await app.close();
  });

  it("requires a matching CSRF token for cookie-authenticated mutations", async () => {
    const app = await buildApp({ users, loggerInstance: silentLogger });
    app.post("/test/mutate", { preHandler: requireAuth }, async () => ({ ok: true }));

    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "ana", password: PASSWORD },
    });
    const cookies = login.headers["set-cookie"] as string[];
    const csrfToken = cookieValue(cookies, "erp_csrf")!;

    const withoutCsrf = await app.inject({
      method: "POST",
      url: "/test/mutate",
      headers: { cookie: cookieHeader(cookies) },
    });
    expect(withoutCsrf.statusCode).toBe(403);

    const withCsrf = await app.inject({
      method: "POST",
      url: "/test/mutate",
      headers: {
        cookie: cookieHeader(cookies),
        "x-csrf-token": csrfToken,
      },
    });
    expect(withCsrf.statusCode).toBe(200);
    await app.close();
  });

  it("rate limits repeated login attempts", async () => {
    const app = await buildApp({ users, loggerInstance: silentLogger });
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { username: "ana", password: "wrong" },
      });
      statuses.push(response.statusCode);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[5]).toBe(429);
    await app.close();
  });

  it("disables login when no users are configured", async () => {
    const app = await buildApp({ users: [], loggerInstance: silentLogger });
    const response = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: { username: "ana", password: PASSWORD },
    });
    expect(response.statusCode).toBe(503);
    await app.close();
  });
});
