import { describe, expect, it, vi } from "vitest";

describe("projection writer currency fallback", () => {
  it("uses config.ERP_CURRENCY when the event has no moneda", async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/currency_spec";
    process.env.ERP_CURRENCY = "EUR";
    const { applyProductoCreado } = await import("./projection-writer.js");

    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const client = { query } as unknown as Parameters<typeof applyProductoCreado>[0];

    await applyProductoCreado(client, "evt-1", new Date().toISOString(), {
      id: "11111111-1111-4111-8111-111111111001",
      sku: "SKU-1",
      precio: 10,
      activo: true,
    });

    const params = query.mock.calls[0][1] as unknown[];
    expect(params[3]).toBe("EUR");
  });

  it("prefers the currency carried by the event", async () => {
    const { applyProductoCreado } = await import("./projection-writer.js");
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const client = { query } as unknown as Parameters<typeof applyProductoCreado>[0];

    await applyProductoCreado(client, "evt-2", new Date().toISOString(), {
      id: "11111111-1111-4111-8111-111111111002",
      sku: "SKU-2",
      precio: 10,
      moneda: "MXN",
      activo: true,
    });

    expect((query.mock.calls[0][1] as unknown[])[3]).toBe("MXN");
  });
});
