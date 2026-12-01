import { describe, it, expect, beforeAll, afterEach, afterAll } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setupServer } from "msw/node";
import { http, HttpResponse } from "msw";
import { StockPage } from "./StockPage.js";
import { I18nProvider } from "../i18n/index.js";

interface LevelRow {
  productoId: string;
  sku: string;
  disponible: number;
  reservado: number;
  total: number;
  actualizadoEn: string;
}

const levels: LevelRow[] = [
  {
    productoId: "p-1",
    sku: "SKU-001",
    disponible: 4,
    reservado: 1,
    total: 5,
    actualizadoEn: new Date().toISOString(),
  },
  {
    productoId: "p-2",
    sku: "SKU-002",
    disponible: 80,
    reservado: 5,
    total: 85,
    actualizadoEn: new Date().toISOString(),
  },
];

const server = setupServer(
  http.get("/api/v1/stock", ({ request }) => {
    const url = new URL(request.url);
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 50);
    return HttpResponse.json({
      data: levels,
      meta: { total: levels.length, page, pageSize, totalPages: 1 },
    });
  }),
  http.get("/api/v1/stock/alertas", () =>
    HttpResponse.json({
      data: [
        {
          id: "a-1",
          productoId: "p-1",
          sku: "SKU-001",
          nivelActual: 4,
          umbral: 10,
          tipo: "stock_bajo",
          resuelta: false,
          creadaEn: new Date().toISOString(),
        },
      ],
    })
  )
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="es">{children}</I18nProvider>
    </QueryClientProvider>
  );
}

describe("StockPage", () => {
  it("renders real stock levels and merges the alert threshold", async () => {
    render(<StockPage />, { wrapper });

    const table = await screen.findByRole("table", { name: "Niveles de stock por producto" });
    await waitFor(() => expect(within(table).getByText("SKU-001")).toBeInTheDocument());
    expect(within(table).getByText("SKU-002")).toBeInTheDocument();

    const lowRow = within(table).getByText("SKU-001").closest("tr");
    const highRow = within(table).getByText("SKU-002").closest("tr");
    expect(lowRow).not.toBeNull();
    expect(highRow).not.toBeNull();
    // Available, reserved and the threshold merged from the active alert.
    expect(within(lowRow as HTMLElement).getByText("4")).toBeInTheDocument();
    expect(within(lowRow as HTMLElement).getByText("1")).toBeInTheDocument();
    expect(within(lowRow as HTMLElement).getByText("10")).toBeInTheDocument();
    expect(within(highRow as HTMLElement).getByText("80")).toBeInTheDocument();
    // No alert for SKU-002: the threshold cell shows the neutral placeholder.
    expect(within(highRow as HTMLElement).getByText("—")).toBeInTheDocument();

    // Alerts remain a separate section.
    expect(screen.getByText("Alertas de Stock")).toBeInTheDocument();
  });

  it("paginates through the stock endpoint", async () => {
    const many: LevelRow[] = Array.from({ length: 55 }, (_, index) => ({
      productoId: `p-${index + 1}`,
      sku: `SKU-${String(index + 1).padStart(3, "0")}`,
      disponible: 100 - index,
      reservado: 0,
      total: 100 - index,
      actualizadoEn: new Date().toISOString(),
    }));
    const requests: number[] = [];
    server.use(
      http.get("/api/v1/stock", ({ request }) => {
        const url = new URL(request.url);
        const page = Number(url.searchParams.get("page") ?? 1);
        const pageSize = Number(url.searchParams.get("pageSize") ?? 50);
        requests.push(page);
        const start = (page - 1) * pageSize;
        return HttpResponse.json({
          data: many.slice(start, start + pageSize),
          meta: {
            total: many.length,
            page,
            pageSize,
            totalPages: Math.ceil(many.length / pageSize),
          },
        });
      })
    );

    render(<StockPage />, { wrapper });
    const table = await screen.findByRole("table", { name: "Niveles de stock por producto" });
    await waitFor(() => expect(within(table).getByText("SKU-001")).toBeInTheDocument());
    expect(within(table).queryByText("SKU-051")).not.toBeInTheDocument();
    expect(screen.getByText("Página 1 de 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Página siguiente de stock" }));
    await waitFor(() => expect(within(table).getByText("SKU-051")).toBeInTheDocument());
    expect(within(table).queryByText("SKU-001")).not.toBeInTheDocument();
    expect(screen.getByText("Página 2 de 2")).toBeInTheDocument();
    expect(requests).toEqual([1, 2]);
  });

  it("shows the empty states when there is no stock or alert", async () => {
    server.use(
      http.get("/api/v1/stock", () =>
        HttpResponse.json({
          data: [],
          meta: { total: 0, page: 1, pageSize: 50, totalPages: 0 },
        })
      ),
      http.get("/api/v1/stock/alertas", () => HttpResponse.json({ data: [] }))
    );

    render(<StockPage />, { wrapper });
    expect(await screen.findByText("Sin filas de stock")).toBeInTheDocument();
    expect(await screen.findByText("✓ Sin alertas activas")).toBeInTheDocument();
  });

  it("surfaces stock request failures", async () => {
    server.use(
      http.get("/api/v1/stock", () => HttpResponse.json({ message: "db caída" }, { status: 500 }))
    );

    render(<StockPage />, { wrapper });
    expect(await screen.findByText(/Error al cargar stock/)).toHaveTextContent("db caída");
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeInTheDocument();
  });
});
