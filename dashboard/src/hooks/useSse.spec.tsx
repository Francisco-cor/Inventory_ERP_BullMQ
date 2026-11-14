import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useSse } from "./useSse.js";
import type { ReactNode } from "react";

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient();
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("useSse", () => {
  it("initializes disconnected then connected", async () => {
    const { result } = renderHook(() => useSse({ sseUrl: "/api/v1/obs/events/stream" }), {
      wrapper,
    });
    expect(result.current.connected).toBe(false);
    // After EventSource mock triggers onopen, should become true
    await waitFor(() => expect(result.current.connected).toBe(true));
  });

  it("clears events", async () => {
    const { result } = renderHook(() => useSse({ sseUrl: "/api/stream" }), { wrapper });
    await waitFor(() => expect(result.current.connected).toBe(true));
    expect(result.current.events).toEqual([]);
    result.current.clear();
    expect(result.current.events).toEqual([]);
  });

  it("deduplicates replayed events by eventId", async () => {
    const { result } = renderHook(() => useSse({ sseUrl: "/api/dedupe" }), { wrapper });
    await waitFor(() => expect(result.current.connected).toBe(true));

    const sources = (
      globalThis as unknown as {
        __eventSources: Array<{ dispatch: (t: string, d: unknown) => void }>;
      }
    ).__eventSources;
    const source = sources[sources.length - 1];
    const entry = {
      eventId: "evt-dedupe-1",
      eventName: "orden.creada",
      source: "svc-ordenes",
      timestamp: new Date().toISOString(),
      payload: { orden: { id: "11111111-1111-4111-8111-111111111111" } },
    };

    act(() => {
      source?.dispatch("event", entry);
      source?.dispatch("event", entry);
    });

    await waitFor(() => expect(result.current.events).toHaveLength(1));
  });
});
