import { describe, expect, it } from "vitest";
import { buildObsRetentionStatements } from "./retention-policy.js";

describe("obs retention policy", () => {
  const statements = buildObsRetentionStatements(90, 30);
  const sql = statements.map((statement) => statement.sql).join("\n");

  it("purges resolved SLA rows but never pending ones", () => {
    const sla = statements.find((statement) => statement.sql.includes("ordenes_sla"));
    expect(sla).toBeDefined();
    expect(sla!.sql).toContain("estado_sla <> 'pendiente'");
    expect(sla!.params).toEqual([90]);
  });

  it("keeps the existing event log, outbox and receipt retention windows", () => {
    expect(sql).toContain("DELETE FROM event_log");
    expect(sql).toContain("DELETE FROM outbox");
    expect(sql).toContain("outbox_delivery_dlq");
    expect(statements.at(-1)!.sql).toContain("eventos_recibidos");
    expect(statements.at(-1)!.params).toEqual([30]);
  });

  it("uses a cutoff parameter instead of string interpolation", () => {
    for (const statement of statements) {
      expect(statement.sql).toContain("$1");
      expect(statement.params).toHaveLength(1);
    }
  });
});
