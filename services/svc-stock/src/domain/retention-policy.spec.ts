import { describe, expect, it } from "vitest";
import { buildStockRetentionStatements } from "./retention-policy.js";

describe("stock retention policy", () => {
  const statements = buildStockRetentionStatements(90, 30);
  const sql = statements.map((statement) => statement.sql).join("\n");

  it("purges old cancelled orders so the race guard table does not grow forever", () => {
    const canceladas = statements.find((statement) => statement.sql.includes("ordenes_canceladas"));
    expect(canceladas).toBeDefined();
    expect(canceladas!.sql).toMatch(/registrada_en < NOW\(\) - INTERVAL/);
    expect(canceladas!.params).toEqual([90]);
  });

  it("keeps the ledger and only purges finished reservations", () => {
    expect(sql).not.toContain("movimientos_stock");
    const reservas = statements.find((statement) => statement.sql.includes("FROM reservas"));
    expect(reservas!.sql).toContain("estado IN ('liberada', 'consumida')");
  });

  it("applies the shorter receipts window to eventos_recibidos", () => {
    const recibidos = statements.find((statement) => statement.sql.includes("eventos_recibidos"));
    expect(recibidos!.params).toEqual([30]);
  });
});
