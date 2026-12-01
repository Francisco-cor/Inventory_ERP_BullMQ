import { createDbPool } from "@erp/db";
import { config } from "../config.js";

const db = createDbPool({
  service: "svc-obs",
  connectionString: config.DATABASE_URL,
  // svc-obs arranca junto al resto de servicios y agrega su health: espera algo
  // más de tiempo a que PostgreSQL esté listo.
  waitRetries: 20,
  readyLogMessage: "[db] PostgreSQL ready",
});

export const pool = db.pool;
export const dbBreaker = db.dbBreaker;
export const withIdempotentRelease = db.withIdempotentRelease;
export const rollbackTransaction = db.rollbackTransaction;
export const waitForDatabase = db.waitForDatabase;
export const getPoolMetrics = db.getPoolMetrics;
