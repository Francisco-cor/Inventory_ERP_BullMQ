import { createLogger } from "@erp/logger";
import { createOutboxRelay } from "@erp/outbox-relay";
import type { ServiceName } from "@erp/shared-types";
import { pool } from "../db/pool.js";
import { eventBus } from "../events/bus.js";

const log = createLogger({ service: "svc-productos" });

const SERVICE_NAME: ServiceName = "svc-productos";

const relay = createOutboxRelay({
  serviceName: SERVICE_NAME,
  pool,
  eventBus,
  logger: log,
  pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS ?? 500),
  leaseMs: Math.max(1000, Number(process.env.OUTBOX_LEASE_MS ?? 30_000)),
  maxAttempts: Math.max(1, Number(process.env.OUTBOX_MAX_ATTEMPTS ?? 20)),
  batchSize: 10,
});

export function startOutboxRelay(): void {
  relay.start();
}

export async function stopOutboxRelay(): Promise<void> {
  await relay.stop();
}
