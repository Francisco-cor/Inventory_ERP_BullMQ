import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";

export interface IdempotencyContext {
  /** Operation namespace, e.g. `orden:crear` or `stock:ajustar`. */
  scope: string;
  /** Stable caller identity: API key kid or dashboard user id. */
  actor: string;
  key: string;
}

export function hashBody(body: unknown): string {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(sortKeys(body ?? {})))
    .digest("hex");
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, sortKeys(child)])
    );
  }
  return value;
}

function lockName(ctx: IdempotencyContext): string {
  return `${ctx.scope}\u0000${ctx.actor}\u0000${ctx.key}`;
}

/** Serializes access to one scoped key for the lifetime of the current transaction. */
export async function lockIdempotencyKey(
  client: PoolClient,
  ctx: IdempotencyContext
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockName(ctx)]);
}

export async function removeExpiredIdempotencyKey(
  ctx: IdempotencyContext,
  client?: PoolClient
): Promise<void> {
  await (client ?? pool).query(
    `DELETE FROM idempotency_keys
     WHERE scope = $1 AND actor_id = $2 AND key = $3 AND expires_at <= NOW()`,
    [ctx.scope, ctx.actor, ctx.key]
  );
}

export async function getIdempotent(
  ctx: IdempotencyContext,
  requestHash: string,
  client?: PoolClient
): Promise<{ status: number; body: unknown } | { conflict: true } | null> {
  const { rows } = await (client ?? pool).query(
    `SELECT request_hash, response_status, response_body
     FROM idempotency_keys
     WHERE scope = $1 AND actor_id = $2 AND key = $3 AND expires_at > NOW()`,
    [ctx.scope, ctx.actor, ctx.key]
  );
  if (rows.length === 0) return null;
  if (rows[0].request_hash !== requestHash) return { conflict: true };
  return { status: rows[0].response_status, body: rows[0].response_body };
}

export async function saveIdempotent(
  ctx: IdempotencyContext,
  requestHash: string,
  status: number,
  body: unknown,
  client?: PoolClient
): Promise<void> {
  await (client ?? pool).query(
    `INSERT INTO idempotency_keys (scope, actor_id, key, request_hash, response_status, response_body)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (scope, actor_id, key) DO NOTHING`,
    [ctx.scope, ctx.actor, ctx.key, requestHash, status, JSON.stringify(body)]
  );
}
