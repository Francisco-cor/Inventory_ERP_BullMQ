import type { PoolClient } from "pg";

export interface ReservaActiva {
  producto_id: string;
  cantidad: number;
}

/** Reservas que todavía retienen stock (no consumidas en el envío). */
export async function listarReservasActivas(
  client: PoolClient,
  ordenId: string
): Promise<ReservaActiva[]> {
  const { rows } = await client.query<ReservaActiva>(
    `SELECT producto_id, cantidad FROM reservas
     WHERE orden_id = $1 AND estado = 'activa'
     ORDER BY producto_id`,
    [ordenId]
  );
  return rows;
}

/**
 * Libera únicamente reservas activas. Un `orden.cancelada` tardío o reentregado
 * (replay de DLQ, compensación) no debe reescribir reservas ya `consumida`:
 * eso dejaría el historial diciendo que la mercancía no salió sin devolver el
 * stock, y `sum(delta)` dejaría de explicar el estado.
 */
export async function marcarReservasLiberadas(
  client: PoolClient,
  ordenId: string
): Promise<number> {
  const { rowCount } = await client.query(
    `UPDATE reservas SET estado = 'liberada', liberada_en = NOW()
     WHERE orden_id = $1 AND estado = 'activa'`,
    [ordenId]
  );
  return rowCount ?? 0;
}
