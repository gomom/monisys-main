import { describe, it, expect } from "vitest";
import { INFRA_LIMITS, parseInfraRows } from "../../supabase/functions/_shared/infra-logs";

const now = new Date("2026-12-12T13:00:00Z");
const row = (o: Record<string, unknown> = {}) => ({
  occurred_at: "2026-12-12T12:59:00Z", severity: "error", module: "infra.db", message: "boom", ...o,
});

describe("parseInfraRows", () => {
  it("keeps valid rows and forces source infra, ignoring company/device/actor", () => {
    const p = parseInfraRows({ rows: [row({ source: "agent", company_id: "x", device_id: "d", actor_id: "a", correlation_id: "c", repeat: 7, event: "infra.logs_dropped" })] }, now);
    expect(p.rejected).toBe(0);
    expect(p.rows).toEqual([{
      occurred_at: "2026-12-12T12:59:00.000Z", severity: 40, source: "infra", module: "infra.db",
      event: "infra.logs_dropped", message: "boom", repeat: 7, context: {},
    }]);
  });

  it("accepts warn, warning, error, critical and numeric levels; refuses info and debug", () => {
    const p = parseInfraRows({ rows: [row({ severity: "warn" }), row({ severity: "WARNING" }), row({ severity: "critical" }), row({ severity: 40 }), row({ severity: "info" }), row({ severity: 20 })] }, now);
    expect(p.rows.map((r) => r.severity)).toEqual([30, 30, 50, 40]);
    expect(p.rejected).toBe(2);
    expect(p.errors[0]).toMatch(/row 4: severity/);
  });

  it("modules must be infra.<service>[.<part>]", () => {
    const p = parseInfraRows({ rows: [row({ module: "infra.db.slow" }), row({ module: "agent.sender" }), row({ module: "infra" }), row({ module: "infra.Db" })] }, now);
    expect(p.rows.map((r) => r.module)).toEqual(["infra.db.slow"]);
    expect(p.rejected).toBe(3);
  });

  it("message required and cut; repeat clamped; bad event dropped", () => {
    const p = parseInfraRows({ rows: [row({ message: "   " }), row({ message: "x".repeat(3000), repeat: 10_000_000, event: "web.crash" }), row({ repeat: 0 }), row({ repeat: 2.5 })] }, now);
    expect(p.rejected).toBe(1);
    expect(p.rows[0].message).toHaveLength(INFRA_LIMITS.message);
    expect(p.rows[0].repeat).toBe(INFRA_LIMITS.maxRepeat);
    expect(p.rows[0].event).toBeNull();
    expect(p.rows.slice(1).map((r) => r.repeat)).toEqual([1, 1]);
  });

  it("times outside the last day or in the future use the server's time and keep the original", () => {
    const p = parseInfraRows({ rows: [row({ occurred_at: "2026-12-10T00:00:00Z" }), row({ occurred_at: "2027-01-01T00:00:00Z" }), row({ occurred_at: "yesterday" })] }, now);
    expect(p.rows.map((r) => r.occurred_at)).toEqual([now.toISOString(), now.toISOString()]);
    expect(p.rows[0].context).toEqual({ original_time: "2026-12-10T00:00:00.000Z" });
    expect(p.rejected).toBe(1);
  });

  it("oversized or cyclic context is replaced", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const p = parseInfraRows({ rows: [row({ context: { a: "y".repeat(3000) } }), row({ context: cyclic }), row({ context: [1] }), row({ context: { ok: 1 } })] }, now);
    expect(p.rows.map((r) => r.context)).toEqual([
      { _dropped: "context over 2000 characters" }, { _dropped: "context over 2000 characters" }, {}, { ok: 1 },
    ]);
  });

  it("refuses bodies that are not { rows: [1..200] }", () => {
    expect(() => parseInfraRows(null, now)).toThrow(/JSON object/);
    expect(() => parseInfraRows([], now)).toThrow(/JSON object/);
    expect(() => parseInfraRows({ rows: "x" }, now)).toThrow(/array/);
    expect(() => parseInfraRows({ rows: [] }, now)).toThrow(/empty/);
    expect(() => parseInfraRows({ rows: Array.from({ length: 201 }, () => row()) }, now)).toThrow(/At most 200/);
    const p = parseInfraRows({ rows: [1, "x", null, [], ...Array.from({ length: 3 }, () => row())] }, now);
    expect(p.rows).toHaveLength(3);
    expect(p.rejected).toBe(4);
    expect(p.errors).toHaveLength(4);
  });
});
