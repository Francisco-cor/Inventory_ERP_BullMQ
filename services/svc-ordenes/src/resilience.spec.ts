import { describe, expect, it } from "vitest";
import {
  CircuitBreaker,
  CircuitOpenError,
  isInfrastructureFailure,
  withTimeout,
} from "@erp/resilience";

function errorWithCode(code: string, message = code): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

describe("isInfrastructureFailure", () => {
  it("classifies connection and shutdown SQLSTATEs as infrastructure", () => {
    expect(isInfrastructureFailure(errorWithCode("08000"))).toBe(true);
    expect(isInfrastructureFailure(errorWithCode("08006"))).toBe(true);
    expect(isInfrastructureFailure(errorWithCode("08003"))).toBe(true);
    expect(isInfrastructureFailure(errorWithCode("57P01"))).toBe(true);
    expect(isInfrastructureFailure(errorWithCode("57P02"))).toBe(true);
  });

  it("classifies socket-level failures by code", () => {
    for (const code of ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE"]) {
      expect(isInfrastructureFailure(errorWithCode(code))).toBe(true);
    }
  });

  it("does not classify statement_timeout (57014) as infrastructure", () => {
    expect(
      isInfrastructureFailure(
        errorWithCode("57014", "canceling statement due to statement timeout")
      )
    ).toBe(false);
  });

  it("does not classify validation or domain SQL errors by message", () => {
    expect(
      isInfrastructureFailure(
        errorWithCode("23505", "duplicate key value violates unique constraint")
      )
    ).toBe(false);
    expect(isInfrastructureFailure(errorWithCode("22001", "value too long"))).toBe(false);
    // Legacy heuristic matched /timeout/i; a message alone must never open the
    // breaker now.
    expect(isInfrastructureFailure(errorWithCode("XX000", "query timeout exceeded"))).toBe(false);
    expect(isInfrastructureFailure(new Error("connection refused"))).toBe(false);
    expect(isInfrastructureFailure(null)).toBe(false);
    expect(isInfrastructureFailure(undefined)).toBe(false);
  });
});

describe("database breaker failure policy", () => {
  it("counts connection failures but ignores domain SQL errors", async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      failurePredicate: isInfrastructureFailure,
    });

    await expect(
      breaker.exec(async () => {
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      })
    ).rejects.toThrow("duplicate key");
    await expect(
      breaker.exec(async () => {
        throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
      })
    ).rejects.toThrow("connection refused");
    await expect(
      breaker.exec(async () => {
        throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
      })
    ).rejects.toThrow("connection refused");
    await expect(breaker.exec(async () => Promise.resolve())).rejects.toThrow(CircuitOpenError);

    expect(breaker.getState()).toBe("open");
  });

  it("never opens the circuit for statement_timeout (57014)", async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      failurePredicate: isInfrastructureFailure,
    });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        breaker.exec(async () => {
          throw errorWithCode("57014", "canceling statement due to statement timeout");
        })
      ).rejects.toThrow(/statement timeout/);
    }

    expect(breaker.getState()).toBe("closed");
  });
});

describe("withTimeout", () => {
  it("resolves a fast operation", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 100)).resolves.toBe("ok");
  });

  it("rejects with the label when the operation does not settle", async () => {
    const never = new Promise<string>(() => {});
    await expect(withTimeout(never, 10, "redis readiness")).rejects.toThrow(
      "redis readiness timed out after 10ms"
    );
  });

  it("keeps the original rejection when it settles first", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 100)).rejects.toThrow("boom");
  });

  it("does not add a timeout when ms is not positive", async () => {
    await expect(withTimeout(Promise.resolve(1), 0)).resolves.toBe(1);
  });
});
