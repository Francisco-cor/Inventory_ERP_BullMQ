import Fastify from "fastify";
import { describe, expect, it } from "vitest";

// El módulo de rutas valida el entorno y crea el pool al importarse; esta
// prueba solo ejercita la validación previa a cualquier acceso a la DB.
process.env.NODE_ENV = "development";
process.env.ALLOW_DEV_AUTH = "true";
process.env.DATABASE_URL = "postgres://user:pass@127.0.0.1:5432/ordenes_route_spec";
delete process.env.ADMIN_API_KEY;
delete process.env.API_KEYS;
delete process.env.JWT_SECRET;

const { ordenesRoutes } = await import("./ordenes.js");

const linea = {
  productoId: "11111111-1111-4111-8111-111111111001",
  sku: "SKU-001",
  cantidad: 1,
};

describe("POST /api/v1/ordenes validation", () => {
  it("returns 400 for a price with more than two decimals", async () => {
    const app = Fastify();
    await app.register(ordenesRoutes, { prefix: "/api/v1/ordenes" });
    await app.ready();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/ordenes",
      payload: { lineas: [{ ...linea, precioUnitario: 12.345 }] },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message).toMatch(/más de 2 decimales/);
    await app.close();
  });

  it("returns 400 for a malformed line", async () => {
    const app = Fastify();
    await app.register(ordenesRoutes, { prefix: "/api/v1/ordenes" });
    await app.ready();

    const response = await app.inject({
      method: "POST",
      url: "/api/v1/ordenes",
      payload: { lineas: [] },
    });

    expect(response.statusCode).toBe(400);
    await app.close();
  });
});
