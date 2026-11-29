import { useQuery } from "@tanstack/react-query";
import type { Order, OrderAction, OrdenSla } from "../types.js";
import { apiFetch } from "../lib/api.js";

export interface OrdersSlaResponse {
  data: OrdenSla[];
}

async function fetchOrdersSla(apiBase: string): Promise<OrdenSla[]> {
  const res = await apiFetch(`${apiBase}/api/v1/obs/sla/ordenes`);
  const json = (await res.json()) as OrdersSlaResponse;
  return json.data ?? [];
}

export function useOrdersSla(apiBase: string, enabled = true) {
  return useQuery({
    queryKey: ["orders-sla"],
    queryFn: () => fetchOrdersSla(apiBase),
    enabled,
    // No polling — SSE invalidates.
    refetchOnWindowFocus: false,
    staleTime: 5_000,
    retry: 2,
  });
}

export async function fetchOrderDetail(apiBase: string, ordenId: string): Promise<Order> {
  const res = await apiFetch(`${apiBase}/api/v1/ordenes/${ordenId}`);
  const json = (await res.json()) as { data?: Order } | Order;
  return "data" in json && json.data ? json.data : (json as Order);
}

export function useOrderDetail(apiBase: string, ordenId: string | null) {
  return useQuery({
    queryKey: ["order-detail", ordenId],
    queryFn: () => fetchOrderDetail(apiBase, ordenId!),
    enabled: !!ordenId,
  });
}

function newIdempotencyKey(action: OrderAction): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${action}-${random}`;
}

/**
 * Lifecycle mutations are authenticated by the httpOnly session cookie; the
 * API client adds the CSRF header. The Idempotency-Key makes retries safe.
 */
export async function performOrderAction(
  apiBase: string,
  ordenId: string,
  action: OrderAction,
  motivo?: string
): Promise<Order> {
  const body = action === "cancelar" ? JSON.stringify({ motivo: motivo ?? null }) : undefined;
  const res = await apiFetch(`${apiBase}/api/v1/ordenes/${ordenId}/${action}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": newIdempotencyKey(action),
    },
    ...(body ? { body } : {}),
  });
  const json = (await res.json()) as { data?: Order } | Order;
  return "data" in json && json.data ? json.data : (json as Order);
}
