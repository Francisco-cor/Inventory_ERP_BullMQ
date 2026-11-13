import { describe, expect, it } from "vitest";
import {
  CURRENT_SCHEMA_VERSION,
  OUTBOX_MAX_RETRY_DELAY_MS,
  isCurrentSchemaVersion,
  nextRetryDelayMs,
  unsupportedSchemaVersionMessage,
} from "@erp/event-bus";

describe("nextRetryDelayMs", () => {
  it("empieza en 1s y duplica por intento", () => {
    expect(nextRetryDelayMs(0)).toBe(1_000);
    expect(nextRetryDelayMs(1)).toBe(2_000);
    expect(nextRetryDelayMs(2)).toBe(4_000);
    expect(nextRetryDelayMs(8)).toBe(256_000);
  });

  it("aplica el tope de 5 minutos", () => {
    expect(nextRetryDelayMs(9)).toBe(OUTBOX_MAX_RETRY_DELAY_MS);
    expect(nextRetryDelayMs(30)).toBe(OUTBOX_MAX_RETRY_DELAY_MS);
    expect(nextRetryDelayMs(1_000)).toBe(OUTBOX_MAX_RETRY_DELAY_MS);
  });

  it("normaliza intentos negativos o fraccionarios", () => {
    expect(nextRetryDelayMs(-5)).toBe(1_000);
    expect(nextRetryDelayMs(2.9)).toBe(4_000);
  });

  it("rechaza valores no finitos", () => {
    expect(() => nextRetryDelayMs(Number.NaN)).toThrow(RangeError);
    expect(() => nextRetryDelayMs(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("schema version selection", () => {
  it("acepta exactamente la versión actual", () => {
    expect(isCurrentSchemaVersion(CURRENT_SCHEMA_VERSION)).toBe(true);
  });

  it("rechaza versiones antiguas, nulas o desconocidas", () => {
    expect(isCurrentSchemaVersion("0.9")).toBe(false);
    expect(isCurrentSchemaVersion("")).toBe(false);
    expect(isCurrentSchemaVersion(null)).toBe(false);
    expect(isCurrentSchemaVersion(undefined)).toBe(false);
  });

  it("explica el fallo incluyendo la versión actual", () => {
    const message = unsupportedSchemaVersionMessage("0.9", "producto.creado");
    expect(message).toContain("0.9");
    expect(message).toContain(CURRENT_SCHEMA_VERSION);
    expect(message).toContain("producto.creado");
    expect(message).toContain("DLQ");
  });
});
