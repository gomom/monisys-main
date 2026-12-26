import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { computeStatus } from "@/hooks/useDeviceStatus";
import { describeSilentAgents, isDeviceOnline, ONLINE_WINDOW_MS, SILENT_AFTER_MS, silentAgents } from "@/lib/deviceStatus";
import { describeAlertUpdate } from "@/lib/updateAlerts";

const now = Date.parse("2026-12-20T12:00:00Z");
const at = (msAgo: number) => new Date(now - msAgo).toISOString();

describe("one online rule", () => {
  it("agrees with isDeviceOnline on both sides of the limit", () => {
    for (const age of [0, ONLINE_WINDOW_MS, ONLINE_WINDOW_MS + 1, 4 * 60_000, 6 * 60_000]) {
      expect(computeStatus(null, now - age, now) !== "offline").toBe(isDeviceOnline({ last_seen: at(age) }, now));
    }
  });
  it("does not let the device's own clock make it online", () => {
    expect(computeStatus(now, now - 10 * 60_000, now)).toBe("offline");
    expect(computeStatus(now, null, now)).toBe("offline");
  });
  it("tells active from idle while online", () => {
    expect(computeStatus(now - 60_000, now, now)).toBe("active");
    expect(computeStatus(null, now, now)).toBe("idle");
  });
});

describe("silent agents", () => {
  it("lists agents over 24 hours, longest silence first, never seen included", () => {
    const rows = [
      { device_id: "limit", last_seen: at(SILENT_AFTER_MS) }, { device_id: "day", last_seen: at(SILENT_AFTER_MS + 1) },
      { device_id: "never", last_seen: null }, { device_id: "bad", last_seen: "x" }, { device_id: "month", last_seen: at(30 * SILENT_AFTER_MS) },
    ];
    expect(silentAgents(rows, now).map((r) => r.device_id)).toEqual(["never", "bad", "month", "day"]);
    expect(silentAgents([], now)).toEqual([]);
  });
  it("names three and counts the rest", () => {
    const silent = ["a", "b", "c", "d", "e"].map((device_id) => ({ device_id, last_seen: null }));
    const { title, detail } = describeSilentAgents(silent, 9);
    expect(title).toBe("5 of 9 agents have not reported for over 24 hours.");
    expect(detail).toContain("c (never seen) and 2 more.");
    expect(describeSilentAgents(silent.slice(0, 1), 1).title).toBe("1 of 1 agent has not reported for over 24 hours.");
  });
});

describe("what an alert update reports", () => {
  it("claims success only when everything changed", () => {
    expect(describeAlertUpdate({ changed: ["a"], requested: 1, error: null }, true)).toEqual({ kind: "success", text: "Alert resolved" });
    expect(describeAlertUpdate({ changed: [], requested: 1, error: null }, true).kind).toBe("warning");
    expect(describeAlertUpdate({ changed: ["a"], requested: 2, error: null }, false).text).toContain("1 of 2 alerts reopened");
    expect(describeAlertUpdate({ changed: ["a"], requested: 3, error: { message: "refused" } }, true)).toEqual({ kind: "error", text: "1 of 3 alerts resolved: refused" });
  });
});
