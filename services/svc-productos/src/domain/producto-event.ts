export interface ProductoDbRowForEvent {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  precio: number | string;
  moneda?: string | null;
  unidad: string | null;
  activo: boolean;
  actualizado_en?: Date | string | null;
}

function iso(value: Date | string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Normalizes PostgreSQL's row representation to the public event contract.
 */
export function toProductoCreadoEvent(producto: ProductoDbRowForEvent) {
  return {
    producto: {
      id: producto.id,
      sku: producto.sku,
      nombre: producto.nombre,
      ...(producto.descripcion === null ? {} : { descripcion: producto.descripcion }),
      precio: Number(producto.precio),
      ...(producto.moneda === null ? {} : { moneda: producto.moneda }),
      ...(producto.unidad === null ? {} : { unidad: producto.unidad }),
      activo: producto.activo,
      ...(iso(producto.actualizado_en) ? { actualizadoEn: iso(producto.actualizado_en) } : {}),
    },
  };
}

/**
 * The update event carries the producer-side row timestamp so consumers can
 * order deliveries and discard snapshots older than the projection.
 */
export function toProductoActualizadoEvent(
  productoId: string,
  cambios: Record<string, unknown>,
  actualizadoEn: Date | string | null | undefined,
  moneda?: string | null
) {
  const timestamp = iso(actualizadoEn);
  return {
    productoId,
    // La moneda viaja siempre con el snapshot de la fila para que la
    // proyección de órdenes no dependa de un fallback fijo.
    cambios: { ...cambios, ...(moneda ? { moneda } : {}) },
    ...(timestamp ? { actualizadoEn: timestamp } : {}),
  };
}

export function toProductoEliminadoEvent(
  productoId: string,
  actualizadoEn: Date | string | null | undefined
) {
  const timestamp = iso(actualizadoEn);
  return {
    productoId,
    ...(timestamp ? { actualizadoEn: timestamp } : {}),
  };
}
