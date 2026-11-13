import { CURRENT_SCHEMA_VERSION } from "./bus.js";

/** Upper bound for the exponential retry backoff (5 minutes). */
export const OUTBOX_MAX_RETRY_DELAY_MS = 5 * 60_000;

/** First retry waits 1s; each failure doubles the delay up to the cap. */
export function nextRetryDelayMs(attempts: number): number {
  if (!Number.isFinite(attempts)) {
    throw new RangeError("attempts debe ser un número finito");
  }
  // Beyond 30 attempts 2^attempts already exceeds the cap by a wide margin;
  // clamping also keeps the exponent safe for incremental replay resets.
  const safeAttempts = Math.min(Math.max(0, Math.floor(attempts)), 30);
  return Math.min(2 ** safeAttempts * 1000, OUTBOX_MAX_RETRY_DELAY_MS);
}

export function isCurrentSchemaVersion(version: string | null | undefined): boolean {
  return version === CURRENT_SCHEMA_VERSION;
}

export function unsupportedSchemaVersionMessage(
  version: string | null | undefined,
  eventName?: string
): string {
  const received = version === null || version === undefined ? "desconocida" : version;
  const event = eventName ? ` para ${eventName}` : "";
  return `schema_version ${received}${event} no soportada (actual ${CURRENT_SCHEMA_VERSION}); entrega enviada a DLQ sin publicar para no romper el contrato`;
}
