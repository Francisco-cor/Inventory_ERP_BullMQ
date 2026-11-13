import pg from "pg";
import { generateProductos } from "./fixtures.js";
import { upsertProductoWithEvent } from "./product-outbox.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgres://productos_user:productos_pass@localhost:5433/productos_db";

async function seedLarge() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    const productos = generateProductos(100, 42);
    console.log(`[seed:large] Insertando ${productos.length} productos...`);
    await client.query("BEGIN");
    for (const p of productos) {
      await upsertProductoWithEvent(client, p);
    }
    await client.query("COMMIT");
    console.log(`[seed:large] ✓ ${productos.length} productos y eventos producto.creado en outbox`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

seedLarge().catch((e) => {
  console.error("[seed:large] failed", e);
  process.exit(1);
});
