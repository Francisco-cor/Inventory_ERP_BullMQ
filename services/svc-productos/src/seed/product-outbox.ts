import { randomUUID } from "node:crypto";
import type { Client } from "pg";
import { CURRENT_SCHEMA_VERSION } from "@erp/event-bus";
import { toProductoCreadoEvent, type ProductoDbRowForEvent } from "../domain/producto-event.js";
import { config } from "../config.js";

export type SeedClient = Pick<Client, "query">;

export interface SeedProducto {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  precio: number;
  unidad: string;
  moneda?: string;
}

/**
 * Upserts a seed product and writes its `producto.creado` event in the same
 * transaction. Consumers (svc-ordenes catalog projection, svc-stock initial
 * row) only build their read models from the outbox, so seeding the table
 * alone would leave the event flow broken.
 */
export async function upsertProductoWithEvent(
  client: SeedClient,
  producto: SeedProducto
): Promise<void> {
  const { rows } = await client.query<ProductoDbRowForEvent>(
    `INSERT INTO productos (id, sku, nombre, descripcion, precio, moneda, unidad, activo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, true)
     ON CONFLICT (id) DO UPDATE SET
       sku = EXCLUDED.sku,
       nombre = EXCLUDED.nombre,
       descripcion = EXCLUDED.descripcion,
       precio = EXCLUDED.precio,
       moneda = EXCLUDED.moneda,
       unidad = EXCLUDED.unidad,
       activo = true
     RETURNING id, sku, nombre, descripcion, precio, moneda, unidad, activo`,
    [
      producto.id,
      producto.sku,
      producto.nombre,
      producto.descripcion,
      producto.precio,
      producto.moneda ?? config.ERP_CURRENCY,
      producto.unidad,
    ]
  );

  const row = rows[0];
  if (!row) throw new Error(`No se pudo insertar/actualizar el producto ${producto.sku}`);

  await client.query(
    `INSERT INTO outbox (id, nombre_evento, payload, correlation_id, schema_version)
     VALUES ($1, 'producto.creado', $2::jsonb, $3, $4)`,
    [randomUUID(), JSON.stringify(toProductoCreadoEvent(row)), randomUUID(), CURRENT_SCHEMA_VERSION]
  );
}
