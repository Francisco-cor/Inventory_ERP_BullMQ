export interface EventEntry {
  eventId: string;
  eventName: string;
  source: string;
  correlationId?: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface SlaAlert {
  ordenId: string;
  creadaEn: string;
  segundosPendiente: number;
  estadoSla: "pendiente" | "sla_warning";
}

export type OrderState = "pendiente" | "confirmada" | "enviada" | "entregada" | "cancelada";

export interface OrdenSla {
  ordenId: string;
  creadaEn: string;
  resueltaEn: string | null;
  estadoSla: "pendiente" | "confirmada" | "cancelada" | "sla_warning";
  duracionSegundos: number;
}

export interface OrderLine {
  productoId: string;
  sku: string;
  cantidad: number;
  precioUnitario: number;
  unidad?: string;
  subtotal?: number;
  versionPrecio?: number;
}

export interface Order {
  id: string;
  estado: OrderState;
  lineas: OrderLine[];
  total: number;
  moneda?: string;
  creadaEn: string;
  actualizadaEn: string;
  enviadaEn?: string;
  entregadaEn?: string;
  canceladaEn?: string;
  motivoCancelacion?: string;
  canceladaPor?: string;
}

export interface Product {
  id: string;
  sku: string;
  nombre: string;
  descripcion?: string | null;
  precio: number | string;
  moneda?: string;
  unidad: string;
  activo: boolean;
  creado_en?: string;
  actualizado_en?: string;
}

export type OrderAction = "enviar" | "entregar" | "cancelar";
