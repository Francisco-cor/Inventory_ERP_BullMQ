import type { PoolClient } from "pg";

/** Actor de sistema que cancela una orden cuando la saga no puede reservar stock. */
export const CANCELADA_POR_SAGA_STOCK = "sistema:saga-stock";

export interface CancellationAudit {
  creadaEn: Date;
  canceladaEn: Date;
}

/**
 * Cancela una orden pendiente dejando la misma auditoría que el endpoint HTTP:
 * `cancelada_en`, `motivo_cancelacion` y `cancelada_por`. La condición
 * `estado = 'pendiente'` mantiene la idempotencia de la transición.
 *
 * Devuelve `null` si la orden no existía o ya había salido de `pendiente`.
 */
export async function cancelarOrdenPorStockInsuficiente(
  client: Pick<PoolClient, "query">,
  ordenId: string,
  motivo: string
): Promise<CancellationAudit | null> {
  const { rows } = await client.query<{ creada_en: Date; cancelada_en: Date }>(
    `UPDATE ordenes
     SET estado = 'cancelada',
         actualizada_en = NOW(),
         cancelada_en = NOW(),
         motivo_cancelacion = $2,
         cancelada_por = $3
     WHERE id = $1 AND estado = 'pendiente'
     RETURNING creada_en, cancelada_en`,
    [ordenId, motivo, CANCELADA_POR_SAGA_STOCK]
  );
  if (rows.length === 0) return null;
  return { creadaEn: rows[0].creada_en, canceladaEn: rows[0].cancelada_en };
}
