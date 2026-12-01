import { createDbPool } from "@erp/db";
import { config } from "../config.js";

const db = createDbPool({
  service: "svc-productos",
  connectionString: config.DATABASE_URL,
});

export const pool = db.pool;
export const dbBreaker = db.dbBreaker;
export const withIdempotentRelease = db.withIdempotentRelease;
export const rollbackTransaction = db.rollbackTransaction;
export const waitForDatabase = db.waitForDatabase;
export const getPoolMetrics = db.getPoolMetrics;
