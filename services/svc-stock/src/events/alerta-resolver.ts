import type { PoolClient } from "pg";
import type { StockAlerta } from "@erp/shared-types";
import { publishEvent, EVENTS } from "./publisher.js";
import { ALERTA_SELECT_COLUMNS, mapStockAlerta, type AlertaDbRow } from "../domain/stock.mapper.js";

export type ResolverAlertaResult =
  | { kind: "not_found" }
  | { kind: "already_resolved" }
  | { kind: "below_threshold"; disponible: number; umbral: number }
  | { kind: "resolved"; alerta: StockAlerta };

/**
 * Cierra manualmente una alerta de stock dentro de la transacción del llamador.
 *
 * - Bloquea la alerta y la fila de stock (`FOR UPDATE`) para que una reserva o
 *   ajuste concurrente no cambie el nivel entre la comprobación y el cierre.
 * - Si el nivel actual sigue por debajo del umbral devuelve `below_threshold`:
 *   cerrar la alerta dejaría el agotamiento invisible hasta el siguiente
 *   movimiento (el bug que corregimos).
 * - Publica `stock.alerta.resuelta` por el outbox en la misma transacción.
 */
export async function resolverAlertaStock(
  client: PoolClient,
  alertaId: string,
  umbral: number,
  correlationId: string
): Promise<ResolverAlertaResult> {
  const { rows: alertas } = await client.query<AlertaDbRow>(
    `SELECT ${ALERTA_SELECT_COLUMNS} FROM alertas_stock WHERE id = $1 FOR UPDATE`,
    [alertaId]
  );
  if (alertas.length === 0) return { kind: "not_found" };
  const alerta = alertas[0];
  if (alerta.resuelta) return { kind: "already_resolved" };

  const { rows: stock } = await client.query<{ disponible: number }>(
    "SELECT disponible FROM stock WHERE producto_id = $1 FOR UPDATE",
    [alerta.producto_id]
  );
  const disponible = Number(stock[0]?.disponible ?? 0);
  if (disponible < umbral) {
    return { kind: "below_threshold", disponible, umbral };
  }

  const { rows: updated } = await client.query<AlertaDbRow>(
    `UPDATE alertas_stock
     SET resuelta = true, resuelta_en = NOW(), nivel_actual = $2
     WHERE id = $1 AND resuelta = false
     RETURNING ${ALERTA_SELECT_COLUMNS}`,
    [alertaId, disponible]
  );
  if (updated.length === 0) return { kind: "already_resolved" };

  await publishEvent(
    EVENTS.STOCK_ALERTA_RESUELTA,
    {
      productoId: alerta.producto_id,
      sku: alerta.sku,
      disponible,
      umbral,
    },
    correlationId,
    client
  );

  return { kind: "resolved", alerta: mapStockAlerta(updated[0]) };
}
