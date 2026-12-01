import { useQuery, keepPreviousData } from "@tanstack/react-query";
import type { Product } from "../types.js";
import { apiFetch } from "../lib/api.js";

export interface StockAlertItem {
  id: string;
  productoId: string;
  sku: string;
  nivelActual: number;
  umbral: number;
  tipo: "stock_bajo" | "stock_agotado";
  resuelta: boolean;
  creadaEn: string;
  resueltaEn?: string;
}

interface StockAlertsResponse {
  data?: StockAlertItem[];
}

async function fetchStockAlerts(apiBase: string): Promise<StockAlertItem[]> {
  const res = await apiFetch(`${apiBase}/api/v1/stock/alertas`);
  const json = (await res.json()) as StockAlertsResponse;
  return Array.isArray(json.data) ? json.data : [];
}

export function useStockAlerts(apiBase: string, enabled = true) {
  return useQuery({
    queryKey: ["stock-alerts"],
    queryFn: () => fetchStockAlerts(apiBase),
    enabled,
    // No polling — invalidated by SSE (replaces StockAlerts.tsx:38 15s interval)
    refetchOnWindowFocus: false,
    staleTime: 5_000,
  });
}

/** One row of `GET /api/v1/stock`. */
export interface StockLevelItem {
  productoId: string;
  sku: string;
  disponible: number;
  reservado: number;
  total: number;
  actualizadoEn?: string;
  /** Merged from the active stock alert when the API does not return it. */
  umbral?: number;
}

export interface StockLevelsMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface StockLevelsPage {
  data: StockLevelItem[];
  meta: StockLevelsMeta;
}

interface StockLevelsResponse {
  data?: StockLevelItem[];
  meta?: Partial<StockLevelsMeta>;
}

async function fetchStockLevels(
  apiBase: string,
  page: number,
  pageSize: number
): Promise<StockLevelsPage> {
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  const res = await apiFetch(`${apiBase}/api/v1/stock?${params.toString()}`);
  const json = (await res.json()) as StockLevelsResponse;
  const data = Array.isArray(json.data) ? json.data : [];
  const meta = json.meta ?? {};
  return {
    data,
    meta: {
      total: typeof meta.total === "number" ? meta.total : data.length,
      page: typeof meta.page === "number" ? meta.page : page,
      pageSize: typeof meta.pageSize === "number" ? meta.pageSize : pageSize,
      totalPages: typeof meta.totalPages === "number" ? meta.totalPages : 1,
    },
  };
}

/**
 * Real stock levels from `GET /api/v1/stock` (paginated). The threshold is a
 * property of the active alert, not of the stock row: callers merge it from
 * `useStockAlerts` when they need to mark low rows.
 */
export function useStockLevels(apiBase: string, page = 1, pageSize = 50) {
  return useQuery({
    queryKey: ["stock-levels", page, pageSize],
    queryFn: () => fetchStockLevels(apiBase, page, pageSize),
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });
}

interface ProductsResponse {
  data?: Product[];
}

export function useProducts(apiBase: string) {
  return useQuery({
    queryKey: ["products"],
    queryFn: async (): Promise<Product[]> => {
      const res = await apiFetch(`${apiBase}/api/v1/productos`);
      const json = (await res.json()) as ProductsResponse;
      return Array.isArray(json.data) ? json.data : [];
    },
    staleTime: 10_000,
  });
}
