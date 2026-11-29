/**
 * Máquina de estados para órdenes.
 * Define las transiciones válidas de forma explícita en código.
 *
 *   pendiente  → confirmada | cancelada
 *   confirmada → enviada | cancelada
 *   enviada    → entregada
 *   entregada  → (terminal)
 *   cancelada  → (terminal)
 *
 * `confirmada → cancelada` se permite solo antes del envío: al cancelar, stock
 * libera las reservas activas. Una vez enviada, el stock ya se consumió y no se
 * puede compensar con una simple liberación.
 */

export const ESTADOS_ORDEN = [
  "pendiente",
  "confirmada",
  "enviada",
  "entregada",
  "cancelada",
] as const;
export type EstadoOrden = (typeof ESTADOS_ORDEN)[number];

const TRANSICIONES_VALIDAS: Record<EstadoOrden, readonly EstadoOrden[]> = {
  pendiente: ["confirmada", "cancelada"],
  confirmada: ["enviada", "cancelada"],
  enviada: ["entregada"],
  entregada: [],
  cancelada: [],
} as const;

export function puedeTransicionar(actual: EstadoOrden, siguiente: EstadoOrden): boolean {
  return (TRANSICIONES_VALIDAS[actual] as readonly string[]).includes(siguiente);
}

export function describir(estado: EstadoOrden): string {
  const validas = TRANSICIONES_VALIDAS[estado];
  return validas.length > 0
    ? `Estado '${estado}'. Transiciones válidas: [${validas.join(", ")}]`
    : `Estado '${estado}' es terminal (sin transiciones posibles)`;
}

export class TransicionInvalidaError extends Error {
  readonly actual: EstadoOrden;
  readonly siguiente: EstadoOrden;

  constructor(actual: EstadoOrden, siguiente: EstadoOrden) {
    const validas = TRANSICIONES_VALIDAS[actual];
    const msg =
      validas.length > 0
        ? `Transición inválida: '${actual}' → '${siguiente}'. Válidas desde '${actual}': [${validas.join(", ")}]`
        : `Orden en estado '${actual}' es terminal y no permite más transiciones`;
    super(msg);
    this.name = "TransicionInvalidaError";
    this.actual = actual;
    this.siguiente = siguiente;
  }
}
