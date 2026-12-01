export interface EventSourceRef {
  name: string;
  source: string;
}

/**
 * Productor dueño de cada familia de eventos. Redis es un bus interno, pero un
 * productor comprometido o un bug de publicación no puede inyectar eventos con
 * `source` arbitrario en `event_log`/`ordenes_sla`.
 */
export function expectedSourceForEvent(eventName: string): string | null {
  if (eventName.startsWith("orden.")) return "svc-ordenes";
  if (eventName.startsWith("stock.")) return "svc-stock";
  if (eventName.startsWith("producto.")) return "svc-productos";
  if (eventName === "sla.warning") return "svc-obs";
  return null;
}

export function assertExpectedSource(event: EventSourceRef): void {
  const expected = expectedSourceForEvent(event.name);
  if (!expected) return;
  if (event.source !== expected) {
    throw new Error(
      `ValidationError: ${event.name} debe provenir de ${expected}, recibido de ${event.source}`
    );
  }
}
