import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EventLog } from "./EventLog.js";
import type { EventEntry } from "../types.js";
import { I18nProvider } from "../i18n/index.js";

const mockEvents: EventEntry[] = [
  {
    eventId: "evt-1",
    eventName: "orden.creada",
    source: "svc-ordenes",
    correlationId: "corr-12345678",
    timestamp: new Date().toISOString(),
    payload: { ordenId: "11111111-1111-1111-1111-111111111111" },
  },
  {
    eventId: "evt-2",
    eventName: "stock.reservado",
    source: "svc-stock",
    correlationId: "corr-12345678",
    timestamp: new Date().toISOString(),
    payload: { ordenId: "11111111-1111-1111-1111-111111111111" },
  },
];

function renderLog(events: EventEntry[], connected: boolean) {
  return render(
    <I18nProvider initialLocale="es">
      <EventLog events={events} connected={connected} />
    </I18nProvider>
  );
}

describe("EventLog", () => {
  it("renders events and connected badge", () => {
    renderLog(mockEvents, true);
    expect(screen.getByText("Event Log")).toBeInTheDocument();
    expect(screen.getByText("orden.creada")).toBeInTheDocument();
    expect(screen.getByText("stock.reservado")).toBeInTheDocument();
    expect(screen.getByText("● conectado")).toBeInTheDocument();
    // The SSE indicator is a live region so a screen reader announces the drop.
    expect(screen.getByRole("status")).toHaveTextContent("● conectado");
  });

  it("shows disconnected when not connected", () => {
    renderLog([], false);
    expect(screen.getByText("○ desconectado")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("○ desconectado");
  });

  it("filters events by the search input", async () => {
    renderLog(mockEvents, true);
    fireEvent.change(screen.getByLabelText(/Filtrar eventos/), {
      target: { value: "stock" },
    });

    await waitFor(() => expect(screen.queryByText("orden.creada")).not.toBeInTheDocument());
    expect(screen.getByText("stock.reservado")).toBeInTheDocument();
  });

  it("empty state shows esperando", () => {
    renderLog([], true);
    expect(screen.getByText("Esperando eventos…")).toBeInTheDocument();
  });
});
