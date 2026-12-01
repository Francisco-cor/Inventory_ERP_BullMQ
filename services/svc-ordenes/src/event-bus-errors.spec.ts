import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { attachBusErrorHandler, getBusErrorCount } from "@erp/event-bus";

describe("attachBusErrorHandler", () => {
  it("keeps the process alive on a synthetic Redis/queue error and counts it", () => {
    const emitter = new EventEmitter();
    const logged: Array<{ obj: unknown; message?: string }> = [];
    const before = getBusErrorCount();

    attachBusErrorHandler(emitter, {
      logger: { error: (obj, message) => logged.push({ obj, message }) },
      label: "queue:events-svc-ordenes",
    });

    const error = new Error("Redis connection lost");
    expect(() => emitter.emit("error", error)).not.toThrow();

    expect(getBusErrorCount()).toBe(before + 1);
    expect(logged).toHaveLength(1);
    expect(logged[0].message).toMatch(/event bus connection error/);
    expect(emitter.listenerCount("error")).toBe(1);
  });

  it("a plain EventEmitter without the handler throws on error (regression)", () => {
    const emitter = new EventEmitter();
    expect(() => emitter.emit("error", new Error("boom"))).toThrow("boom");
  });

  it("forwards the error to the optional hook", () => {
    const emitter = new EventEmitter();
    const seen: unknown[] = [];
    attachBusErrorHandler(emitter, {
      logger: { error: () => undefined },
      label: "worker:test",
      onError: (err) => seen.push(err),
    });

    emitter.emit("error", "blip");

    expect(seen).toEqual(["blip"]);
  });
});
