import { describe, expect, it } from "vitest";
import { isStaff, selfServiceAllowed } from "@/lib/roles";
import {
  activityMap, myDaySchema, myPeriodSchema, myProfileSchema, periodTotals, productivePercent, type Segment, topItems,
} from "@/lib/selfMonitoring";

const D0 = 1_764_540_000; // a day start (epoch seconds)
const seg = (s: number, e: number, over: Partial<Segment> = {}): Segment =>
  ({ s: D0 + s, e: D0 + e, state: "active", app: "excel", domain: "", category: "office", rating: "productive", ...over });

describe("roles", () => {
  it("separates staff from employee-only accounts", () => {
    expect(isStaff(["admin"])).toBe(true);
    expect(isStaff(["employee", "viewer"])).toBe(true);
    expect(isStaff(["employee"])).toBe(false);
    expect(isStaff([])).toBe(false);
    expect(selfServiceAllowed("/me")).toBe(true);
    expect(selfServiceAllowed("/me/period")).toBe(true);
    expect(selfServiceAllowed("/meetings")).toBe(false);
    expect(selfServiceAllowed("/")).toBe(false);
  });
});

describe("activity map", () => {
  it("has 288 five-minute slots on a normal day and 276/300 on DST days", () => {
    expect(activityMap([], D0, D0 + 86400)).toHaveLength(288);
    expect(activityMap([], D0, D0 + 82800)).toHaveLength(276);
    expect(activityMap([], D0, D0 + 90000)).toHaveLength(300);
    expect(activityMap([], D0, D0)).toEqual([]);
  });

  it("gives each slot the class with the most seconds, split across slot borders", () => {
    const m = activityMap([
      seg(0, 200),                                            // slot 0: 200 s productive
      seg(200, 400, { state: "idle" }),                        // slot 0: 100 idle; slot 1: 100 idle
      seg(400, 600, { rating: null, category: null }),         // slot 1: 200 undefined
      seg(600, 900, { rating: "unproductive" }),               // slot 2: 300 unproductive
    ], D0, D0 + 86400);
    expect(m.slice(0, 4).map((s) => s.cls)).toEqual(["productive", "undefined", "unproductive", "none"]);
    expect(m[0].seconds).toEqual({ productive: 200, neutral: 0, unproductive: 0, undefined: 0, idle: 100 });
    expect(m[1].seconds.idle + m[1].seconds.undefined).toBe(300);
  });

  it("breaks ties in a fixed order and clips segments to the day", () => {
    const m = activityMap([seg(0, 150, { rating: "neutral" }), seg(150, 300, { state: "idle" }), seg(-500, 10_000_000, { state: "idle" })], D0, D0 + 600);
    expect(m).toHaveLength(2);
    expect(m[0].cls).toBe("idle"); // 150 neutral vs 150 + 300 idle
    expect(m[1].seconds.idle).toBe(300);
    expect(activityMap([seg(0, 150, { rating: "neutral" }), seg(150, 300, { rating: "productive" })], D0, D0 + 300)[0].cls).toBe("productive");
  });
});

describe("top items and totals", () => {
  it("adds active time per app and site, ignoring idle", () => {
    const t = topItems([
      seg(0, 100), seg(500, 700),
      seg(100, 400, { app: "chrome", domain: "github.com", category: "development" }),
      seg(700, 900, { state: "idle" }),
    ]);
    // Equal time: sorted by name.
    expect(t.map((x) => [x.app, x.domain, x.seconds])).toEqual([["chrome", "github.com", 300], ["excel", "", 300]]);
    expect(topItems([seg(0, 100)], 0)).toEqual([]);
  });

  const day = (o: Partial<ReturnType<typeof myPeriodSchema.parse>["days"][number]>) => ({
    day: "2026-11-30", day_type: "workday", time_off_kind: null, scheduled_seconds: 28800, first_activity: "2026-11-30T07:00:00Z",
    last_activity: "2026-11-30T15:00:00Z", at_work_seconds: 28800, active_seconds: 20000, idle_seconds: 1000, productive_seconds: 15000,
    neutral_seconds: 3000, unproductive_seconds: 2000, offline_seconds: 0, late_seconds: null, early_seconds: null, absent: false, ...o,
  });

  it("sums a period", () => {
    const t = periodTotals([day({}), day({ day: "2026-12-01", late_seconds: 600 }), day({ day: "2026-12-02", first_activity: null, last_activity: null, active_seconds: 0, productive_seconds: 0, absent: true }),
      day({ day: "2026-12-05", day_type: "weekend", first_activity: null, active_seconds: null, productive_seconds: null, offline_seconds: 3600 })]);
    expect(t).toMatchObject({ days: 4, workdays: 3, present: 3, absences: 1, late: 1, active: 40000, productive: 30000, offline: 3600 });
    expect(productivePercent(t.productive, t.active)).toBe(75);
    expect(productivePercent(5, 0)).toBeNull();
    expect(productivePercent(null, 10)).toBeNull();
  });

  it("parses server responses", () => {
    expect(myProfileSchema.parse(null)).toBeNull();
    expect(myProfileSchema.parse({ employee_id: "x", name: "A", title: null, department: null, timezone: "UTC", company_timezone: "UTC", week_start: 1 })?.name).toBe("A");
    const d = myDaySchema.parse({ day: "2026-11-30", timezone: "Africa/Cairo", day_start: D0, day_end: D0 + 86400, active: 300, idle: 0, segments: [{ s: D0, e: D0 + 300, state: "active", app: "excel", domain: "", category: null, rating: null }], attendance: null });
    expect(d.segments).toHaveLength(1);
    expect(() => myDaySchema.parse({ ...d, segments: [{ ...d.segments[0], state: "locked" }] })).toThrow();
    expect(myPeriodSchema.parse({ from: "a", to: "b", days: [day({})] }).days).toHaveLength(1);
  });
});
