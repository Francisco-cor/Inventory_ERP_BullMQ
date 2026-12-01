import type * as EventBusModule from "@erp/event-bus";
import type pg from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOutboxRelay, type OutboxRelayEventBus, type OutboxRelayLogger } from "./index.js";

vi.mock("@erp/event-bus", async (importOriginal) => {
  const actual = await importOriginal<typeof EventBusModule>();
  return {
    ...actual,
    getEventBusDestinations: () => ["svc-ordenes", "svc-stock"],
  };
});

interface FakeClient {
  query: ReturnType<typeof vi.fn>;
  release: ReturnType<typeof vi.fn>;
}

interface FakePool {
  pool: pg.Pool;
  client: FakeClient;
  connect: ReturnType<typeof vi.fn>;
  query: ReturnType<typeof vi.fn>;
}

function makePool(
  options: { rows?: Record<string, unknown>[]; failUpdate?: boolean } = {}
): FakePool {
  const rows = options.rows ?? [];
  const client: FakeClient = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes("FROM outbox_deliveries d JOIN outbox o")) return { rows };
      if (sql.includes("RETURNING outbox_id, destination, attempts")) {
        if (options.failUpdate) return { rows: [] };
        return {
          rows: rows.map((row) => ({
            outbox_id: row.id,
            destination: row.destination,
            attempts: 1,
          })),
        };
      }
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  const connect = vi.fn(async () => client);
  const query = vi.fn(async () => ({ rows: [] }));
  return {
    pool: { connect, query } as unknown as pg.Pool,
    client,
    connect,
    query,
  };
}

function makeEventBus(rejectWith?: Error): OutboxRelayEventBus & {
  publishRawToDestination: ReturnType<typeof vi.fn>;
} {
  return {
    publishRawToDestination: vi.fn(async () => {
      if (rejectWith) throw rejectWith;
    }),
  };
}

function makeLogger(): OutboxRelayLogger & {
  info: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} {
  return { info: vi.fn(), error: vi.fn() } as unknown as OutboxRelayLogger & {
    info: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
}

const deliveryRow = {
  id: "outbox-1",
  nombre_evento: "producto.creado",
  payload: { id: "p-1" },
  correlation_id: "corr-1",
  created_at: new Date("2026-01-01T00:00:00.000Z"),
  schema_version: "1.0",
  destination: "svc-ordenes",
};

afterEach(() => {
  vi.useRealTimers();
});

describe("createOutboxRelay", () => {
  it("starts once and stops the timer", async () => {
    vi.useFakeTimers();
    const fake = makePool();
    const relay = createOutboxRelay({
      serviceName: "svc-ordenes",
      pool: fake.pool,
      eventBus: makeEventBus(),
      logger: makeLogger(),
      pollIntervalMs: 100,
    });

    relay.start();
    relay.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.connect).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(fake.connect).toHaveBeenCalledTimes(2);

    await relay.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.connect).toHaveBeenCalledTimes(2);
  });

  it("claims a delivery and publishes it", async () => {
    const fake = makePool({ rows: [deliveryRow] });
    const bus = makeEventBus();
    const logger = makeLogger();
    const relay = createOutboxRelay({
      serviceName: "svc-ordenes",
      pool: fake.pool,
      eventBus: bus,
      logger,
    });

    await relay.tick();

    expect(bus.publishRawToDestination).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "outbox-1",
        name: "producto.creado",
        payload: { id: "p-1" },
        source: "svc-ordenes",
        correlationId: "corr-1",
        schemaVersion: "1.0",
        timestamp: "2026-01-01T00:00:00.000Z",
      }),
      "svc-ordenes"
    );
    expect(fake.query).toHaveBeenCalledWith(
      expect.stringContaining("UPDATE outbox_deliveries"),
      expect.arrayContaining(["outbox-1", "svc-ordenes"])
    );
    expect(fake.client.query).toHaveBeenCalledWith("COMMIT");
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("marks a failed publication without throwing", async () => {
    const fake = makePool({ rows: [deliveryRow] });
    const bus = makeEventBus(new Error("redis down"));
    const logger = makeLogger();
    const relay = createOutboxRelay({
      serviceName: "svc-ordenes",
      pool: fake.pool,
      eventBus: bus,
      logger,
    });

    await expect(relay.tick()).resolves.toBeUndefined();

    expect(fake.client.query).toHaveBeenCalledWith(
      expect.stringContaining("attempts = attempts + 1"),
      expect.arrayContaining(["outbox-1", "svc-ordenes"])
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ outboxId: "outbox-1", error: "redis down" }),
      "outbox delivery failed"
    );
  });

  it("dead-letters an event with an unsupported schema version", async () => {
    const fake = makePool({ rows: [{ ...deliveryRow, schema_version: "0.9" }] });
    const bus = makeEventBus();
    const logger = makeLogger();
    const relay = createOutboxRelay({
      serviceName: "svc-ordenes",
      pool: fake.pool,
      eventBus: bus,
      logger,
    });

    await relay.tick();

    expect(bus.publishRawToDestination).not.toHaveBeenCalled();
    expect(fake.client.query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO outbox_delivery_dlq"),
      expect.any(Array)
    );
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ schemaVersion: "0.9" }),
      "outbox delivery dead-lettered: unsupported schema version"
    );
  });
});
