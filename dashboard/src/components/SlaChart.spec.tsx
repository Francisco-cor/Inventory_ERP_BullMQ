import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { SlaChart } from "./SlaChart.js";
import { I18nProvider } from "../i18n/index.js";
import type { OrdenSla } from "../types.js";

function order(duration: number, estadoSla: OrdenSla["estadoSla"] = "confirmada"): OrdenSla {
  return {
    ordenId: `order-${duration}`,
    creadaEn: new Date().toISOString(),
    resueltaEn: null,
    estadoSla,
    duracionSegundos: duration,
  };
}

function renderChart(ordenes: OrdenSla[]) {
  return render(
    <I18nProvider initialLocale="es">
      <SlaChart ordenes={ordenes} />
    </I18nProvider>
  );
}

describe("SlaChart", () => {
  it("shows an empty state without orders", () => {
    renderChart([]);
    expect(screen.getByText("Aún no hay órdenes para el gráfico")).toBeInTheDocument();
  });

  it("uses the duration buckets as the legend, not order states", () => {
    renderChart([order(2), order(4), order(10), order(16), order(70)]);

    const legend = screen.getByRole("list", { name: "Leyenda de tramos de duración" });
    expect(within(legend).getByText("0-5s · 2")).toBeInTheDocument();
    expect(within(legend).getByText("5-15s · 1")).toBeInTheDocument();
    expect(within(legend).getByText("15-30s · 1")).toBeInTheDocument();
    expect(within(legend).getByText("30-60s · 0")).toBeInTheDocument();
    expect(within(legend).getByText(">60s · 1")).toBeInTheDocument();

    // The old legend listed order states that never matched the bar colours.
    expect(within(legend).queryByText("Pendiente")).not.toBeInTheDocument();
    expect(within(legend).queryByText("Confirmada")).not.toBeInTheDocument();
    expect(within(legend).queryByText("Cancelada")).not.toBeInTheDocument();

    // Axis titles explain what the bars measure. Recharts does not render its
    // SVG in jsdom (no layout), so the card keeps a visible axis caption.
    expect(screen.getByText("Eje X: duración (s) · Eje Y: órdenes")).toBeInTheDocument();
  });
});
