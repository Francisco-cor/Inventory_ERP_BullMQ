import { afterEach, describe, expect, it, vi } from "vitest";
import { performOrderAction } from "./useOrders.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("performOrderAction", () => {
  it("posts a ship action with an idempotency key", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ data: { id: "order-1", estado: "enviada" } })
    );
    vi.stubGlobal("fetch", fetchMock);

    const order = await performOrderAction("", "order-1", "enviar");

    expect(order.estado).toBe("enviada");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/ordenes/order-1/enviar");
    expect(init.method).toBe("POST");
    const headers = new Headers(init.headers);
    expect(headers.get("Idempotency-Key")).toContain("enviar-");
    expect(init.body).toBeUndefined();
  });

  it("sends the cancellation reason in the body", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ data: { id: "order-1", estado: "cancelada" } })
    );
    vi.stubGlobal("fetch", fetchMock);

    await performOrderAction("", "order-1", "cancelar", "duplicado");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.body).toBe(JSON.stringify({ motivo: "duplicado" }));
  });

  it("surfaces the HTTP status as ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ message: "estado inválido" }, 409))
    );
    await expect(performOrderAction("", "order-1", "enviar")).rejects.toMatchObject({
      name: "ApiError",
      status: 409,
    });
  });
});
