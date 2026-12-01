import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveFileSecrets, validateEnv } from "@erp/env";

const tempDirectories: string[] = [];

afterEach(() => {
  for (const directory of tempDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function createSecretFiles() {
  const directory = mkdtempSync(join(tmpdir(), "inventory-erp-env-"));
  tempDirectories.push(directory);
  const files = {
    database: join(directory, "database-url"),
    apiKey: join(directory, "admin-api-key"),
    jwt: join(directory, "jwt-secret"),
    redis: join(directory, "redis-password"),
  };
  writeFileSync(files.database, "postgresql://user:password@db:5432/orders\n");
  writeFileSync(files.apiKey, "admin-key-from-file\n");
  writeFileSync(files.jwt, "jwt-secret-from-file-1234567890abcdef\n");
  writeFileSync(files.redis, "redis-secret-from-file\n");
  return files;
}

describe("file-backed environment secrets", () => {
  it("resolves database, auth and Redis secrets from *_FILE variables", () => {
    const files = createSecretFiles();
    const resolved = resolveFileSecrets({
      DATABASE_URL_FILE: files.database,
      ADMIN_API_KEY_FILE: files.apiKey,
      JWT_SECRET_FILE: files.jwt,
      REDIS_PASSWORD_FILE: files.redis,
    });

    expect(resolved.DATABASE_URL).toBe("postgresql://user:password@db:5432/orders");
    expect(resolved.ADMIN_API_KEY).toBe("admin-key-from-file");
    expect(resolved.JWT_SECRET).toBe("jwt-secret-from-file-1234567890abcdef");
    expect(resolved.REDIS_PASSWORD).toBe("redis-secret-from-file");
    expect(
      validateEnv({ ...resolved, ADMIN_API_KEY: "a".repeat(32), NODE_ENV: "production" })
        .REDIS_PASSWORD
    ).toBe("redis-secret-from-file");
  });

  it("fails clearly when a configured secret file cannot be read", () => {
    expect(() => resolveFileSecrets({ REDIS_PASSWORD_FILE: "/missing/redis-password" })).toThrow(
      /No se pudo leer REDIS_PASSWORD_FILE/
    );
  });

  it("requires JWT_SECRET and an API key registry in production", () => {
    const base = {
      DATABASE_URL: "postgres://user:pass@db:5432/db",
      NODE_ENV: "production" as const,
      ADMIN_API_KEY: "a".repeat(32),
      JWT_SECRET: "b".repeat(32),
    };
    expect(() => validateEnv(base)).not.toThrow();
    expect(() => validateEnv({ ...base, JWT_SECRET: undefined })).toThrow(/JWT_SECRET/);
    expect(() => validateEnv({ ...base, ADMIN_API_KEY: undefined, API_KEYS: undefined })).toThrow(
      /ADMIN_API_KEY o API_KEYS/
    );
  });

  it("rejects malformed API_KEYS and AUTH_USERS", () => {
    const base = {
      DATABASE_URL: "postgres://user:pass@db:5432/db",
      NODE_ENV: "production" as const,
      ADMIN_API_KEY: "a".repeat(32),
      JWT_SECRET: "b".repeat(32),
    };
    expect(() => validateEnv({ ...base, API_KEYS: "not-json" })).toThrow(/API_KEYS/);
    expect(() =>
      validateEnv({ ...base, API_KEYS: JSON.stringify([{ kid: "k", key: "short" }]) })
    ).toThrow(/API_KEYS/);
    expect(() =>
      validateEnv({
        ...base,
        AUTH_USERS: JSON.stringify([
          { username: "ana", role: "admin", passwordHash: "plain-text" },
        ]),
      })
    ).toThrow(/AUTH_USERS/);
  });

  it("validates and normalizes ERP_CURRENCY as ISO-4217", () => {
    const base = {
      DATABASE_URL: "postgres://user:pass@db:5432/db",
      NODE_ENV: "production" as const,
      ADMIN_API_KEY: "a".repeat(32),
      JWT_SECRET: "b".repeat(32),
    };
    expect(validateEnv(base).ERP_CURRENCY).toBe("USD");
    expect(validateEnv({ ...base, ERP_CURRENCY: "eur" }).ERP_CURRENCY).toBe("EUR");
    expect(() => validateEnv({ ...base, ERP_CURRENCY: "ZZZ" })).toThrow(/ERP_CURRENCY/);
  });
});

describe("ALLOW_DEV_AUTH", () => {
  const base = {
    DATABASE_URL: "postgres://user:pass@db:5432/db",
    NODE_ENV: "development" as const,
  };

  it("defaults to false", () => {
    expect(validateEnv(base).ALLOW_DEV_AUTH).toBe("false");
  });

  it("accepts an explicit true/false", () => {
    expect(validateEnv({ ...base, ALLOW_DEV_AUTH: "true" }).ALLOW_DEV_AUTH).toBe("true");
    expect(validateEnv({ ...base, ALLOW_DEV_AUTH: "false" }).ALLOW_DEV_AUTH).toBe("false");
  });

  it("rejects values that are not the exact strings true/false", () => {
    expect(() => validateEnv({ ...base, ALLOW_DEV_AUTH: "yes" })).toThrow(/ALLOW_DEV_AUTH/);
    expect(() => validateEnv({ ...base, ALLOW_DEV_AUTH: "1" })).toThrow(/ALLOW_DEV_AUTH/);
  });
});

describe("API_KEYS role/scopes coherence", () => {
  const base = {
    DATABASE_URL: "postgres://user:pass@db:5432/db",
    NODE_ENV: "development" as const,
  };
  const key = (extra: Record<string, unknown>) =>
    JSON.stringify([{ kid: "k1", key: "a".repeat(32), ...extra }]);

  it("rejects an admin role without the admin scope", () => {
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "admin", scopes: ["read", "write"] }) })
    ).toThrow(/rol 'admin' exige el scope 'admin'/);
    expect(() => validateEnv({ ...base, API_KEYS: key({ role: "admin" }) })).toThrow(
      /rol 'admin' exige el scope 'admin'/
    );
  });

  it("rejects an operador role without write or admin scope", () => {
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "operador", scopes: ["read"] }) })
    ).toThrow(/rol 'operador' exige el scope 'write' o 'admin'/);
  });

  it("accepts coherent roles and lector with any scope", () => {
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "admin", scopes: ["admin"] }) })
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "operador", scopes: ["read", "write"] }) })
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "lector", scopes: ["read"] }) })
    ).not.toThrow();
    expect(() =>
      validateEnv({ ...base, API_KEYS: key({ role: "lector", scopes: ["read", "write"] }) })
    ).not.toThrow();
  });

  it("leaves scope-derived roles unrestricted when role is absent", () => {
    expect(() => validateEnv({ ...base, API_KEYS: key({ scopes: ["read"] }) })).not.toThrow();
  });
});
