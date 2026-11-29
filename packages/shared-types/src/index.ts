// ─── Event Bus Types ──────────────────────────────────────────────────────────

export type EventName =
  | "producto.creado"
  | "producto.actualizado"
  | "producto.eliminado"
  | "orden.creada"
  | "orden.confirmada"
  | "orden.enviada"
  | "orden.entregada"
  | "orden.cancelada"
  | "stock.reservado"
  | "stock.consumido"
  | "stock.insuficiente"
  | "stock.liberado"
  | "stock.ajustado"
  | "stock.alerta"
  | "stock.alerta.resuelta"
  | "sla.warning";

export interface DomainEvent<T = unknown> {
  id: string;
  name: EventName;
  payload: T;
  timestamp: string; // ISO 8601
  source: ServiceName;
  correlationId: string;
  schemaVersion: string; // e.g. "1.0"
}

export type ServiceName = "svc-productos" | "svc-ordenes" | "svc-stock" | "svc-obs";

// ─── Producto ─────────────────────────────────────────────────────────────────

export interface Producto {
  id: string;
  sku: string;
  nombre: string;
  descripcion?: string;
  precio: number;
  /** ISO-4217 code. Single-currency deployments snapshot it per row. */
  moneda?: string;
  unidad: string;
  activo: boolean;
  creadoEn: string;
  actualizadoEn: string;
}

export interface ProductoCreadoPayload {
  producto: Producto;
}

export interface ProductoActualizadoPayload {
  productoId: string;
  cambios: Partial<Omit<Producto, "id" | "creadoEn">>;
  /** Producer-side row timestamp used to reject stale deliveries. */
  actualizadoEn?: string;
}

export interface ProductoEliminadoPayload {
  productoId: string;
  /** Producer-side row timestamp used to reject stale deliveries. */
  actualizadoEn?: string;
}

// ─── Orden ────────────────────────────────────────────────────────────────────

export type EstadoOrden = "pendiente" | "confirmada" | "enviada" | "entregada" | "cancelada";

export interface LineaOrden {
  productoId: string;
  sku: string;
  cantidad: number;
  precioUnitario: number;
  /** Unit of measure snapshot (e.g. "unit", "kg"). */
  unidad?: string;
  subtotal?: number;
  versionPrecio?: number;
}

export interface Orden {
  id: string;
  estado: EstadoOrden;
  lineas: LineaOrden[];
  total: number;
  /** ISO-4217 code snapshot at creation time. */
  moneda?: string;
  creadaEn: string;
  actualizadaEn: string;
  enviadaEn?: string;
  entregadaEn?: string;
  canceladaEn?: string;
  motivoCancelacion?: string;
  canceladaPor?: string;
}

export interface OrdenCreadaPayload {
  orden: Orden;
}

export interface OrdenConfirmadaPayload {
  ordenId: string;
  confirmadaEn: string;
}

export interface OrdenEnviadaPayload {
  ordenId: string;
  enviadaEn: string;
}

export interface OrdenEntregadaPayload {
  ordenId: string;
  entregadaEn: string;
}

export interface OrdenCanceladaPayload {
  ordenId: string;
  motivo?: string;
  canceladaEn?: string;
  canceladaPor?: string;
}

// ─── Stock ────────────────────────────────────────────────────────────────────

export interface StockItem {
  productoId: string;
  sku: string;
  disponible: number;
  reservado: number;
  total: number;
  actualizadoEn: string;
}

export interface MovimientoStock {
  id: string;
  tipo: "ingreso" | "egreso" | "reserva" | "liberacion" | "ajuste";
  delta: number;
  referenciaId?: string;
  motivo?: string;
  creadoEn: string;
}

export interface StockAlerta {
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

export interface StockReservadoPayload {
  ordenId: string;
  items: Array<{ productoId: string; cantidad: number }>;
}

export interface StockInsuficientePayload {
  ordenId: string;
  sku: string;
  disponible: number;
  requerido: number;
}

export interface StockConsumidoPayload {
  ordenId: string;
  items: Array<{ productoId: string; cantidad: number }>;
}

export interface StockLiberadoPayload {
  ordenId: string;
  items: Array<{ productoId: string; cantidad: number }>;
}

export interface StockAjustadoPayload {
  productoId: string;
  delta: number;
  motivo: string;
}

// ─── Observability ────────────────────────────────────────────────────────────

export interface EventLogEntry {
  eventId: string;
  eventName: EventName;
  source: ServiceName;
  correlationId: string;
  timestamp: string;
  procesadoEn?: string;
  latenciaMs?: number;
  estado: "emitido" | "procesado" | "fallido";
  error?: string;
}

export interface AlertaOrdenPendiente {
  ordenId: string;
  creadaEn: string;
  segundosPendiente: number;
}

export interface StockAlertaResueltaPayload {
  productoId: string;
  sku: string;
  disponible: number;
  umbral: number;
}

export interface SlaWarningPayload {
  ordenId: string;
  creadaEn: string;
  segundosPendiente: number;
}

// ─── API Response Wrappers ────────────────────────────────────────────────────

export interface ApiResponse<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiError {
  error: string;
  message: string;
  statusCode: number;
  timestamp: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}
