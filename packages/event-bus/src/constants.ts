/**
 * Typed event name constants — no magic strings in service code.
 * Import EVENTS and use EVENTS.ORDEN_CREADA instead of "orden.creada".
 */
export const EVENTS = {
  PRODUCTO_CREADO: "producto.creado",
  PRODUCTO_ACTUALIZADO: "producto.actualizado",
  PRODUCTO_ELIMINADO: "producto.eliminado",
  ORDEN_CREADA: "orden.creada",
  ORDEN_CONFIRMADA: "orden.confirmada",
  ORDEN_ENVIADA: "orden.enviada",
  ORDEN_ENTREGADA: "orden.entregada",
  ORDEN_CANCELADA: "orden.cancelada",
  STOCK_RESERVADO: "stock.reservado",
  STOCK_CONSUMIDO: "stock.consumido",
  STOCK_INSUFICIENTE: "stock.insuficiente",
  STOCK_LIBERADO: "stock.liberado",
  STOCK_AJUSTADO: "stock.ajustado",
  STOCK_ALERTA: "stock.alerta",
  STOCK_ALERTA_RESUELTA: "stock.alerta.resuelta",
  SLA_WARNING: "sla.warning",
} as const;
