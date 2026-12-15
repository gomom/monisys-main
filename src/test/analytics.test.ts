import { describe, expect, it } from "vitest";
import {
  addDays, bucketKeys, fillTimeline, isDateStr, latestActivityDay, lookbackRange, parseDashboard, pctChange, periodRange, pointChange, share, shiftAnchor,
  todayInZone, weekday, zonedMidnight,
} from "@/lib/analytics";

describe("dates", () => {
  it("validates calendar dates", () => {
    expect(isDateStr("2026-02-28")).toBe(true);
    expect(isDateStr("2026-02-30")).toBe(false);
    expect(isDateStr("2026-2-3")).toBe(false);
  });
  it("adds days across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
  });
  it("knows the weekday", () => {
    expect(weekday("2026-12-01")).toBe(2); // Tuesday
  });
});

describe("zonedMidnight", () => {
  it("Cairo winter (UTC+2)", () => {
    expect(zonedMidnight("2026-12-01", "Africa/Cairo").toISOString()).toBe("2026-11-30T22:00:00.000Z");
  });
  it("Cairo summer time (UTC+3)", () => {
    expect(zonedMidnight("2026-07-15", "Africa/Cairo").toISOString()).toBe("2026-07-14T21:00:00.000Z");
  });
  it("UTC and half-hour zones", () => {
    expect(zonedMidnight("2026-12-01", "UTC").toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(zonedMidnight("2026-12-01", "Asia/Kolkata").toISOString()).toBe("2026-11-30T18:30:00.000Z");
  });
  it("the day after a DST change starts at the new offset (New York, March 2026)", () => {
    expect(zonedMidnight("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(zonedMidnight("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
  it("today in a zone", () => {
    expect(todayInZone("Africa/Cairo", new Date("2026-11-30T22:30:00Z"))).toBe("2026-12-01");
    expect(todayInZone("UTC", new Date("2026-11-30T22:30:00Z"))).toBe("2026-11-30");
  });
});

describe("periodRange", () => {
  it("day", () => {
    const r = periodRange("day", "2026-12-01", "Africa/Cairo");
    expect([r.start, r.end, r.days, r.from, r.to]).toEqual(["2026-12-01", "2026-12-02", 1, "2026-11-30T22:00:00.000Z", "2026-12-01T22:00:00.000Z"]);
  });
  it("week honours the company week start", () => {
    expect(periodRange("week", "2026-12-03", "UTC", 1).start).toBe("2026-11-30"); // Monday
    expect(periodRange("week", "2026-12-03", "UTC", 0).start).toBe("2026-11-29"); // Sunday
    expect(periodRange("week", "2026-12-03", "UTC", 6).start).toBe("2026-11-28"); // Saturday
    expect(periodRange("week", "2026-11-30", "UTC", 1).start).toBe("2026-11-30");
  });
  it("month", () => {
    const r = periodRange("month", "2026-02-17", "UTC");
    expect([r.start, r.end, r.days, r.label]).toEqual(["2026-02-01", "2026-03-01", 28, "Feb 2026"]);
  });
  it("custom is inclusive and bounded", () => {
    expect(periodRange("custom", "2026-11-01", "UTC", 1, "2026-11-30").days).toBe(30);
    expect(() => periodRange("custom", "2026-11-30", "UTC", 1, "2026-11-01")).toThrow(/before/);
    expect(() => periodRange("custom", "2024-01-01", "UTC", 1, "2025-06-01")).toThrow(/366/);
  });
  it("a range across a DST change keeps local midnights", () => {
    const r = periodRange("custom", "2026-03-07", "America/New_York", 1, "2026-03-09");
    expect([r.from, r.to]).toEqual(["2026-03-07T05:00:00.000Z", "2026-03-10T04:00:00.000Z"]);
  });
  it("shifts by period", () => {
    const m = periodRange("month", "2026-01-31", "UTC");
    expect(shiftAnchor("month", m, 1).anchor).toBe("2026-02-01");
    const c = periodRange("custom", "2026-11-01", "UTC", 1, "2026-11-10");
    expect(shiftAnchor("custom", c, -1)).toEqual({ anchor: "2026-10-22", customEnd: "2026-10-31" });
  });
});

describe("timeline", () => {
  it("creates hour and day keys", () => {
    expect(bucketKeys({ start: "2026-12-01", end: "2026-12-02" }, "hour")).toHaveLength(24);
    expect(bucketKeys({ start: "2026-12-01", end: "2026-12-04" }, "day")).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });
  it("fills gaps with zeros and keeps unexpected buckets", () => {
    const filled = fillTimeline(
      [{ bucket: "2026-12-02", productive: 5, neutral: 0, unproductive: 0, undefined: 0, idle: 1 },
       { bucket: "2026-12-09", productive: 1, neutral: 0, unproductive: 0, undefined: 0, idle: 0 }],
      ["2026-12-01", "2026-12-02"]);
    expect(filled.map((p) => [p.bucket, p.productive])).toEqual([["2026-12-01", 0], ["2026-12-02", 5], ["2026-12-09", 1]]);
  });
});

describe("change maths", () => {
  it("percent change needs a previous value", () => {
    expect(pctChange(150, 100)).toBe(50);
    expect(pctChange(50, 0)).toBeNull();
    expect(pctChange(50, null)).toBeNull();
  });
  it("share and point change", () => {
    expect(share(1200, 3840)).toBe(31.3);
    expect(share(1, 0)).toBeNull();
    expect(pointChange(20, 100)).toBe(-80);
    expect(pointChange(null, 10)).toBeNull();
  });
});

describe("parseDashboard", () => {
  const ok = {
    range: { from: "a", to: "b", previous_from: "c", bucket: "day", timezone: "UTC", source: "daily" },
    kpis: { current: { active: 10, idle: 0, productive: 5, neutral: 1, unproductive: 2, undefined: 2, ai: 0, people: 1 }, previous: null },
    timeline: [], employees: [], departments: [], categories: [], apps: [], websites: [], attention: [],
  };
  it("accepts the API shape", () => {
    expect(parseDashboard(ok).kpis.current?.active).toBe(10);
  });
  it("rejects malformed data with a location", () => {
    expect(() => parseDashboard({ ...ok, range: { ...ok.range, bucket: "minute" } })).toThrow(/range.bucket/);
    expect(() => parseDashboard(null)).toThrow(/Unexpected dashboard data/);
  });
});

import { heatGrid, heatLevel, laneBox } from "@/lib/analytics";
describe("heatmap helpers", () => {
  it("levels by productive share, none below 15 minutes", () => {
    expect(heatLevel(600, 600)).toBe(0);
    expect([heatLevel(3600, 0), heatLevel(3600, 900), heatLevel(3600, 1800), heatLevel(3600, 2520), heatLevel(3600, 3000)]).toEqual([1, 2, 3, 4, 5]);
  });
  it("builds a 7x24 grid and ignores bad cells", () => {
    const g = heatGrid([{ dow: 1, hour: 9, active: 3600, productive: 1800 }, { dow: 9, hour: 1, active: 1, productive: 1 }]);
    expect(g).toHaveLength(7);
    expect(g[0][9]).toEqual({ active: 3600, productive: 1800 });
    expect(g.flat().filter((c) => c.active > 0)).toHaveLength(1);
  });
});
describe("laneBox", () => {
  const day = 1_700_000_000;
  it("positions a segment in the visible window", () => {
    expect(laneBox({ s: day + 9 * 3600, e: day + 10 * 3600 }, day, 0, 24)).toEqual({ left: (9 / 24) * 100, width: (1 / 24) * 100 });
    expect(laneBox({ s: day + 9 * 3600, e: day + 10 * 3600 }, day, 8, 12)).toEqual({ left: 25, width: 25 });
  });
  it("clips at the window and drops what is outside", () => {
    expect(laneBox({ s: day + 7 * 3600, e: day + 9 * 3600 }, day, 8, 12)).toEqual({ left: 0, width: 25 });
    expect(laneBox({ s: day + 13 * 3600, e: day + 14 * 3600 }, day, 8, 12)).toBeNull();
  });
  it("keeps tiny segments visible", () => {
    expect(laneBox({ s: day, e: day + 1 }, day, 0, 24)?.width).toBe(0.15);
  });
});

describe("latest activity", () => {
  const pt = (bucket: string, over = {}) => ({ bucket, productive: 0, neutral: 0, unproductive: 0, undefined: 0, idle: 0, ...over });
  it("is the last day with any recorded time, in any order", () => {
    expect(latestActivityDay([pt("2026-12-01", { idle: 60 }), pt("2026-11-14", { undefined: 300 }), pt("2026-12-05")])).toBe("2026-12-01");
    expect(latestActivityDay([pt("2026-12-01T09:00", { neutral: 5 })])).toBe("2026-12-01");
  });
  it("is null without activity or with unusable buckets", () => {
    expect(latestActivityDay([])).toBeNull();
    expect(latestActivityDay([pt("2026-12-01")])).toBeNull();
    expect(latestActivityDay([pt("nonsense", { idle: 60 })])).toBeNull();
  });
  it("looks back 365 whole days including today, below the server's limit also across DST", () => {
    for (const tz of ["UTC", "Africa/Cairo", "America/New_York"]) {
      for (const today of ["2026-12-07", "2026-06-15", "2026-11-01"]) {
        const r = lookbackRange(today, tz);
        expect(r.end).toBe(addDays(today, 1));
        expect(r.days).toBe(365);
        expect(Date.parse(r.to) - Date.parse(r.from)).toBeLessThanOrEqual(366 * 86_400_000);
      }
    }
  });
});
