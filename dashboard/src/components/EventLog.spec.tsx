import { describe, it, expect } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EventLog } from "./EventLog.js";
import type { EventEntry } from "../types.js";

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

describe("EventLog", () => {
  it("renders events and connected badge", () => {
    render(<EventLog events={mockEvents} connected={true} />);
    expect(screen.getByText("Event Log")).toBeInTheDocument();
    expect(screen.getByText("orden.creada")).toBeInTheDocument();
    expect(screen.getByText("stock.reservado")).toBeInTheDocument();
    expect(screen.getByText("● conectado")).toBeInTheDocument();
  });

  it("shows disconnected when not connected", () => {
    render(<EventLog events={[]} connected={false} />);
    expect(screen.getByText("○ desconectado")).toBeInTheDocument();
  });

  it("filters events by the search input", async () => {
    render(<EventLog events={mockEvents} connected={true} />);
    fireEvent.change(screen.getByLabelText(/Filtrar eventos/), {
      target: { value: "stock" },
    });

    await waitFor(() => expect(screen.queryByText("orden.creada")).not.toBeInTheDocument());
    expect(screen.getByText("stock.reservado")).toBeInTheDocument();
  });

  it("empty state shows esperando", () => {
    render(<EventLog events={[]} connected={true} />);
    expect(screen.getByText("Esperando eventos…")).toBeInTheDocument();
  });
});
