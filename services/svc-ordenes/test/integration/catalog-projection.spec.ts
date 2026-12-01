import "./test-env.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import {
  handleProductoActualizado,
  handleProductoEliminado,
  handleProductoCreado,
} from "../../src/catalog/catalog-inbox.js";
import { countPendingCatalogEvents } from "../../src/catalog/projection-buffer.js";

const MIGRATIONS = [
  "001_initial.sql",
  "007_catalog_read_model.sql",
  "012_catalog_currency_unit.sql",
  "013_catalog_event_buffer.sql",
];

describe("svc-ordenes — catalog projection inbox (testcontainers)", () => {
  let container: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: pg.Pool;

  beforeAll(async () => {
    container = await new PostgreSqlContainer("postgres:16-alpine").start();
    pool = new pg.Pool({ connectionString: container.getConnectionUri() });
    for (const file of MIGRATIONS) {
      const sql = await readFile(new URL(`../../migrations/${file}`, import.meta.url), "utf8");
      await pool.query(sql);
    }
  }, 90_000);

  afterAll(async () => {
    await pool?.end();
    await container?.stop();
  });

  async function projection(productoId: string) {
    const { rows } = await pool.query(
      `SELECT sku, precio::float8 AS precio, moneda, unidad, activo,
              version_precio::int AS "versionPrecio", source_updated_at AS "sourceUpdatedAt"
       FROM catalogo_productos WHERE producto_id = $1`,
      [productoId]
    );
    return rows[0];
  }

  function createEvent(productoId: string, timestamp: string, precio = 10) {
    return {
      producto: {
        id: productoId,
        sku: "SKU-1",
        precio,
        moneda: "USD",
        unidad: "unidad",
        activo: true,
        actualizadoEn: timestamp,
      },
    };
  }

  it("applies a create and then an update, bumping the price version", async () => {
    const productoId = randomUUID();
    const client = await pool.connect();
    try {
      const createAt = "2026-01-01T00:00:00.000Z";
      const updateAt = "2026-01-01T00:01:00.000Z";
      await handleProductoCreado(
        client,
        { id: randomUUID(), timestamp: createAt },
        createEvent(productoId, createAt)
      );
      await handleProductoActualizado(
        client,
        { id: randomUUID(), timestamp: updateAt },
        { productoId, cambios: { precio: 12.5 }, actualizadoEn: updateAt }
      );
    } finally {
      client.release();
    }

    expect(await projection(productoId)).toMatchObject({
      precio: 12.5,
      activo: true,
      versionPrecio: 2,
    });
    const pendingClient = await pool.connect();
    try {
      expect(await countPendingCatalogEvents(pendingClient)).toBe(0);
    } finally {
      pendingClient.release();
    }
  });

  it("buffers an update that arrives before the create and replays it", async () => {
    const productoId = randomUUID();
    const createAt = "2026-01-01T00:00:00.000Z";
    const updateAt = "2026-01-01T00:01:00.000Z";
    const client = await pool.connect();
    try {
      await handleProductoActualizado(
        client,
        { id: randomUUID(), timestamp: updateAt },
        { productoId, cambios: { precio: 15, sku: "SKU-NEW" }, actualizadoEn: updateAt }
      );
      const pendingBefore = await client.query(
        "SELECT count(*)::int AS total FROM catalogo_eventos_pendientes WHERE producto_id = $1",
        [productoId]
      );
      expect(pendingBefore.rows[0].total).toBe(1);
      expect(await projection(productoId)).toBeUndefined();

      await handleProductoCreado(
        client,
        { id: randomUUID(), timestamp: createAt },
        createEvent(productoId, createAt)
      );
    } finally {
      client.release();
    }

    expect(await projection(productoId)).toMatchObject({
      sku: "SKU-NEW",
      precio: 15,
      versionPrecio: 2,
    });
    const { rows } = await pool.query(
      "SELECT count(*)::int AS total FROM catalogo_eventos_pendientes WHERE producto_id = $1",
      [productoId]
    );
    expect(rows[0].total).toBe(0);
  });

  it("buffers a delete that arrives before the create and leaves the product inactive", async () => {
    const productoId = randomUUID();
    const createAt = "2026-01-01T00:00:00.000Z";
    const deleteAt = "2026-01-01T00:02:00.000Z";
    const client = await pool.connect();
    try {
      await handleProductoEliminado(
        client,
        { id: randomUUID(), timestamp: deleteAt },
        { productoId, actualizadoEn: deleteAt }
      );
      await handleProductoCreado(
        client,
        { id: randomUUID(), timestamp: createAt },
        createEvent(productoId, createAt)
      );
    } finally {
      client.release();
    }

    expect(await projection(productoId)).toMatchObject({ activo: false });
    const { rows } = await pool.query(
      "SELECT count(*)::int AS total FROM catalogo_eventos_pendientes WHERE producto_id = $1",
      [productoId]
    );
    expect(rows[0].total).toBe(0);
  });

  it("ignores an older update delivered after a newer snapshot", async () => {
    const productoId = randomUUID();
    const createAt = "2026-01-01T00:05:00.000Z";
    const staleAt = "2026-01-01T00:04:00.000Z";
    const client = await pool.connect();
    try {
      await handleProductoCreado(
        client,
        { id: randomUUID(), timestamp: createAt },
        createEvent(productoId, createAt, 20)
      );
      await handleProductoActualizado(
        client,
        { id: randomUUID(), timestamp: staleAt },
        { productoId, cambios: { precio: 5 }, actualizadoEn: staleAt }
      );
    } finally {
      client.release();
    }

    expect(await projection(productoId)).toMatchObject({ precio: 20, versionPrecio: 1 });
  });

  it("drops a permanently invalid buffered event instead of blocking the create", async () => {
    const productoId = randomUUID();
    const createAt = "2026-01-01T00:00:00.000Z";
    const updateAt = "2026-01-01T00:01:00.000Z";
    const client = await pool.connect();
    try {
      await client.query(
        `INSERT INTO catalogo_eventos_pendientes
           (event_id, producto_id, nombre_evento, payload, event_timestamp)
         VALUES ($1, $2, 'producto.actualizado', $3, $4)`,
        [
          randomUUID(),
          productoId,
          JSON.stringify({ productoId, cambios: { precio: -1 }, actualizadoEn: updateAt }),
          updateAt,
        ]
      );
      await handleProductoCreado(
        client,
        { id: randomUUID(), timestamp: createAt },
        createEvent(productoId, createAt, 30)
      );
    } finally {
      client.release();
    }

    expect(await projection(productoId)).toMatchObject({ precio: 30 });
    const { rows } = await pool.query(
      "SELECT count(*)::int AS total FROM catalogo_eventos_pendientes WHERE producto_id = $1",
      [productoId]
    );
    expect(rows[0].total).toBe(0);
  });
});
