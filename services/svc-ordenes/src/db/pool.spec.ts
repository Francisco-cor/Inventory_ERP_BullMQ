import type { CircuitBreaker } from "@erp/resilience";
import type pg from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";

let poolModule: {
  dbBreaker: CircuitBreaker;
  pool: { query: (sql: string) => Promise<unknown> };
  rollbackTransaction: (client: pg.PoolClient, cause?: unknown) => Promise<void>;
  withIdempotentRelease: (client: pg.PoolClient) => pg.PoolClient;
};

beforeAll(async () => {
  // El módulo valida el entorno y crea (sin conectar) el Pool real al importar.
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/pool_spec";
  poolModule = await import("./pool.js");
});

interface FakeClient {
  client: pg.PoolClient;
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

function makeClient(rollbackError?: Error): FakeClient {
  const query = vi.fn(async (sql: string) => {
    if (sql === "ROLLBACK" && rollbackError) throw rollbackError;
    return { rows: [], rowCount: 0 };
  });
  const release = vi.fn();
  return {
    client: { query, release } as unknown as pg.PoolClient,
    query,
    release,
  };
}

describe("db pool transaction control", () => {
  it("keeps auto-commit pool.query behind the breaker", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await poolModule.dbBreaker
        .exec(() =>
          Promise.reject(Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }))
        )
        .catch(() => undefined);
    }
    expect(poolModule.dbBreaker.getState()).toBe("open");

    await expect(poolModule.pool.query("SELECT 1")).rejects.toThrow(/Circuit open/);
  });

  it("runs ROLLBACK on the raw client even when the breaker is open", async () => {
    expect(poolModule.dbBreaker.getState()).toBe("open");
    const fake = makeClient();

    await poolModule.rollbackTransaction(fake.client);

    expect(fake.query).toHaveBeenCalledWith("ROLLBACK");
    expect(fake.release).not.toHaveBeenCalled();
  });

  it("destroys the connection when ROLLBACK fails and never releases it twice", async () => {
    const rollbackError = new Error("server closed the connection unexpectedly");
    const fake = makeClient(rollbackError);
    const client = poolModule.withIdempotentRelease(fake.client);

    await poolModule.rollbackTransaction(client);

    expect(fake.release).toHaveBeenCalledTimes(1);
    expect(fake.release.mock.calls[0][0]).toBe(rollbackError);

    // `finally { client.release() }` del llamador: debe ser un no-op para no
    // devolver al pool una conexión ya destruida.
    client.release();
    expect(fake.release).toHaveBeenCalledTimes(1);
  });

  it("releases a healthy client once after a successful rollback", async () => {
    const fake = makeClient();
    const client = poolModule.withIdempotentRelease(fake.client);

    await poolModule.rollbackTransaction(client);
    client.release();

    expect(fake.release).toHaveBeenCalledTimes(1);
    expect(fake.release).toHaveBeenCalledWith();
  });
});
