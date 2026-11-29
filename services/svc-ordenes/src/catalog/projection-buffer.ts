import type { PoolClient } from "pg";

export type PendingCatalogEventName = "producto.actualizado" | "producto.eliminado";

export interface PendingCatalogEvent {
  eventId: string;
  productoId: string;
  nombreEvento: PendingCatalogEventName;
  payload: Record<string, unknown>;
  eventTimestamp: Date;
}

export interface NewPendingCatalogEvent {
  eventId: string;
  productoId: string;
  nombreEvento: PendingCatalogEventName;
  payload: Record<string, unknown>;
  eventTimestamp: Date;
}

/**
 * Stores a catalog event that cannot be applied yet because the projection
 * row does not exist. The row is a durable inbox entry: the event is already
 * marked as received, so a redelivery is a no-op and the change is replayed
 * when `producto.creado` creates the projection.
 */
export async function bufferCatalogEvent(
  client: PoolClient,
  event: NewPendingCatalogEvent
): Promise<void> {
  await client.query(
    `INSERT INTO catalogo_eventos_pendientes
       (event_id, producto_id, nombre_evento, payload, event_timestamp)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (event_id) DO NOTHING`,
    [event.eventId, event.productoId, event.nombreEvento, event.payload, event.eventTimestamp]
  );
}

/**
 * Returns the buffered events for one product in producer order. The rows are
 * locked so two concurrent creates cannot replay the same inbox twice.
 */
export async function listPendingCatalogEvents(
  client: PoolClient,
  productoId: string
): Promise<PendingCatalogEvent[]> {
  const { rows } = await client.query<PendingCatalogEvent>(
    `SELECT event_id AS "eventId", producto_id AS "productoId",
            nombre_evento AS "nombreEvento", payload,
            event_timestamp AS "eventTimestamp"
     FROM catalogo_eventos_pendientes
     WHERE producto_id = $1
     ORDER BY event_timestamp ASC, event_id ASC
     FOR UPDATE`,
    [productoId]
  );
  return rows;
}

export async function deletePendingCatalogEvents(
  client: PoolClient,
  eventIds: string[]
): Promise<void> {
  if (eventIds.length === 0) return;
  await client.query(`DELETE FROM catalogo_eventos_pendientes WHERE event_id = ANY($1::uuid[])`, [
    eventIds,
  ]);
}

/** Number of buffered events; used by tests and operational diagnostics. */
export async function countPendingCatalogEvents(client: PoolClient): Promise<number> {
  const { rows } = await client.query<{ total: string }>(
    "SELECT COUNT(*)::text AS total FROM catalogo_eventos_pendientes"
  );
  return Number(rows[0]?.total ?? 0);
}
