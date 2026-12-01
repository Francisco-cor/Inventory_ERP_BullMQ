import { createLogger } from "@erp/logger";
import { CircuitBreaker, isInfrastructureFailure, waitForWithJitter } from "@erp/resilience";
import type { CircuitState } from "@erp/resilience";
import pg from "pg";

// node-postgres entrega NUMERIC (OID 1700) como string para no perder
// precisión. En este dominio los importes son dinero con 2 decimales y caben
// holgadamente en un double (< 2^53), así que se exponen como number para
// evitar conversiones manuales (y comparaciones erróneas) en las rutas.
pg.types.setTypeParser(1700, (value: string) => Number(value));

const { Pool } = pg;

export interface DbLogger {
  info(objOrMessage: string | Record<string, unknown>, message?: string): void;
  error(objOrMessage: string | Record<string, unknown>, message?: string): void;
}

export interface DbPoolOptions {
  /** Service name used for log context (`@erp/logger`). */
  service: string;
  connectionString: string;
  /** `waitForDatabase` retries before giving up. Default 10. */
  waitRetries?: number;
  /** Base delay between `waitForDatabase` retries. Default 500. */
  waitBaseDelayMs?: number;
  /** Message logged once the first connection succeeds. */
  readyLogMessage?: string;
}

export interface DbPoolMetrics {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
  breakerState: CircuitState;
}

export interface DbPool {
  pool: pg.Pool;
  dbBreaker: CircuitBreaker;
  withIdempotentRelease(client: pg.PoolClient): pg.PoolClient;
  rollbackTransaction(client: pg.PoolClient, cause?: unknown): Promise<void>;
  waitForDatabase(retries?: number, baseDelayMs?: number): Promise<void>;
  getPoolMetrics(): DbPoolMetrics;
}

/**
 * Marca el cliente para que `release()` sea idempotente. Es necesario porque
 * `rollbackTransaction` puede destruir la conexión (`release(err)`) y el
 * `finally` del llamador vuelve a liberar el mismo cliente.
 */
export function withIdempotentRelease(client: pg.PoolClient): pg.PoolClient {
  let released = false;
  const originalRelease = client.release.bind(client);
  client.release = ((err?: Error | boolean) => {
    if (released) return;
    released = true;
    if (err === undefined) originalRelease();
    else originalRelease(err);
  }) as pg.PoolClient["release"];
  return client;
}

export function createDbPool(options: DbPoolOptions): DbPool {
  const {
    service,
    connectionString,
    waitRetries = 10,
    waitBaseDelayMs = 500,
    readyLogMessage = "[db] Connection established",
  } = options;

  const log: DbLogger = createLogger({ service });

  const rawPool = new Pool({
    connectionString,
    max: Number(process.env.DB_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 5000),
    idle_in_transaction_session_timeout: Number(process.env.DB_IDLE_TX_TIMEOUT_MS ?? 30000),
    query_timeout: Number(process.env.DB_QUERY_TIMEOUT_MS ?? 5000),
  });

  const dbBreaker = new CircuitBreaker({
    failureThreshold: 5,
    resetTimeoutMs: 10_000,
    halfOpenMaxCalls: 2,
    failurePredicate: isInfrastructureFailure,
  });

  /**
   * Revierte una transacción SIN pasar por el circuit breaker. Las sentencias
   * de control (BEGIN/COMMIT/ROLLBACK) no se envuelven: si el breaker abriera a
   * mitad de transacción, el rollback de limpieza debe ejecutarse igualmente.
   * Si el rollback falla, la conexión se destruye con `release(err)` para que
   * nunca vuelva al pool con una transacción y locks abiertos.
   */
  async function rollbackTransaction(client: pg.PoolClient, cause?: unknown): Promise<void> {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackErr) {
      log.error({ err: rollbackErr, cause }, "[db] rollback failed — destroying pooled connection");
      client.release(rollbackErr as Error);
    }
  }

  const pool = new Proxy(rawPool, {
    get(target, property, receiver) {
      if (property === "query") {
        const query = target.query.bind(target) as (...queryArgs: unknown[]) => Promise<unknown>;
        return (...args: unknown[]) => dbBreaker.exec(() => query(...args));
      }
      if (property === "connect") {
        // El breaker protege la adquisición de conexión, pero el cliente se
        // entrega sin envolver `query`: las transacciones se gestionan con
        // sentencias crudas y un breaker abierto no puede dejar un ROLLBACK sin
        // ejecutar. El autocommit (`pool.query`) sí sigue protegido.
        return () => dbBreaker.exec(async () => withIdempotentRelease(await target.connect()));
      }
      return Reflect.get(target, property, receiver);
    },
  }) as pg.Pool;

  rawPool.on("error", (err) => {
    log.error({ err }, "[db] unexpected error on idle client");
  });

  rawPool.on("connect", (client) => {
    // One query avoids concurrent queries on the same client (rejected by pg 9).
    void client
      .query(
        `SET statement_timeout = '${Number(process.env.DB_STATEMENT_TIMEOUT_MS ?? 5000)}';
         SET idle_in_transaction_session_timeout = '${Number(process.env.DB_IDLE_TX_TIMEOUT_MS ?? 30000)}'`
      )
      .catch((err) => log.error({ err }, "[db] failed to set session timeouts"));
  });

  async function waitForDatabase(
    retries = waitRetries,
    baseDelayMs = waitBaseDelayMs
  ): Promise<void> {
    try {
      await waitForWithJitter(
        async () => {
          const client = await rawPool.connect();
          try {
            await client.query("SELECT 1");
          } finally {
            client.release();
          }
          log.info(readyLogMessage);
        },
        retries,
        baseDelayMs,
        5000
      );
    } catch (err) {
      log.error({ err }, "[db] PostgreSQL not available after retries");
      throw err;
    }
  }

  function getPoolMetrics(): DbPoolMetrics {
    return {
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
      breakerState: dbBreaker.getState(),
    };
  }

  return {
    pool,
    dbBreaker,
    withIdempotentRelease,
    rollbackTransaction,
    waitForDatabase,
    getPoolMetrics,
  };
}
