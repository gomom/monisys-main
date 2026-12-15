import { describe, expect, it } from "vitest";
import {
  type AttendanceRow, formatClock, formatMinutes, groupAttendance, groupStart, scheduledSeconds, shiftSeconds,
  validateSchedule, zonedDateTime,
} from "@/lib/attendance";

const base: Omit<AttendanceRow, "day"> = {
  employee_id: "e1", employee_name: "Amira", department_id: null, timezone: "Africa/Cairo", day_type: "workday",
  time_off_kind: null, calendar_name: null, schedule_name: "Office", scheduled_seconds: 27000,
  first_activity: null, last_activity: null, at_work_seconds: null, active_seconds: 0, productive_seconds: 0,
  neutral_seconds: 0, offline_seconds: 0, late_seconds: null, early_seconds: null, absent: false,
};

describe("groupStart", () => {
  it("groups by week start and month", () => {
    expect(groupStart("2026-11-26", "week", 1)).toBe("2026-11-23");
    expect(groupStart("2026-11-26", "week", 0)).toBe("2026-11-22");
    expect(groupStart("2026-11-26", "week", 6)).toBe("2026-11-21");
    expect(groupStart("2026-11-26", "month")).toBe("2026-11-01");
    expect(groupStart("2026-11-26", "day")).toBe("2026-11-26");
  });
});

describe("groupAttendance", () => {
  const rows: AttendanceRow[] = [
    { ...base, day: "2026-11-23", first_activity: "2026-11-23T07:10:00Z", last_activity: "2026-11-23T15:05:00Z", at_work_seconds: 28500, active_seconds: 28500, productive_seconds: 20000 },
    { ...base, day: "2026-11-24", day_type: "holiday" },
    { ...base, day: "2026-11-26", first_activity: "2026-11-26T07:20:00Z", last_activity: "2026-11-26T14:30:00Z", at_work_seconds: 25800, active_seconds: 25000, late_seconds: 1200, early_seconds: 1800 },
    { ...base, day: "2026-11-27", absent: true },
    { ...base, day: "2026-11-25", day_type: "time_off", time_off_kind: "sick" },
  ];
  it("totals a week per employee", () => {
    const [g] = groupAttendance(rows, "week", 1);
    expect([g.period, g.days, g.workdays, g.present, g.late, g.lateSeconds, g.early, g.absent, g.timeOff])
      .toEqual(["2026-11-23", 5, 3, 2, 1, 1200, 1, 1, 1]);
    expect(g.scheduled).toBe(27000 * 3);
    expect(formatMinutes(g.avgFirst)).toBe("09:15");   // 09:10 and 09:20 Cairo
    expect(formatMinutes(g.avgLast)).toBe("16:48");    // 17:05 and 16:30 -> 16:47.5 rounds to 16:48
  });
  it("keeps a night shift's last activity after its first", () => {
    const night = groupAttendance([{ ...base, day: "2026-11-23", first_activity: "2026-11-23T20:05:00Z", last_activity: "2026-11-24T03:40:00Z" }], "day");
    expect(formatMinutes(night[0].avgFirst)).toBe("22:05");
    expect(formatMinutes(night[0].avgLast)).toBe("05:40");
    expect(night[0].avgLast! > night[0].avgFirst!).toBe(true);
  });
  it("counts offline-only days as present and as work-related", () => {
    const [g] = groupAttendance([{ ...base, day: "2026-11-23", offline_seconds: 3600, productive_seconds: 100, neutral_seconds: 50 }], "day");
    expect([g.present, g.workRelated, g.avgFirst]).toEqual([1, 3750, null]);
  });
  it("handles no rows", () => {
    expect(groupAttendance([], "month")).toEqual([]);
  });
});

describe("clock formatting", () => {
  it("formats in the employee's zone", () => {
    expect(formatClock("2026-11-23T07:10:00Z", "Africa/Cairo")).toBe("09:10");
    expect(formatClock("2026-11-23T00:30:00Z", "Asia/Tokyo")).toBe("09:30");
    expect(formatClock(null, "UTC")).toBe("—");
  });
});

describe("schedule validation (mirrors the server)", () => {
  const ok = { name: "Office", workdays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00", breaks: [{ start: "13:00", end: "13:30" }], lateTolerance: 15, earlyTolerance: 15, dayStartHour: 0 };
  it("accepts a day shift with a break", () => {
    expect(validateSchedule(ok)).toBeNull();
    expect(scheduledSeconds(ok.start, ok.end, ok.breaks)).toBe(27000);
  });
  it("night shifts need a day start outside the shift", () => {
    expect(validateSchedule({ ...ok, start: "22:00", end: "06:00", breaks: [] })).toMatch(/crosses the attendance day start/);
    expect(validateSchedule({ ...ok, start: "22:00", end: "06:00", breaks: [], dayStartHour: 7 })).toBeNull();
    expect(shiftSeconds("22:00", "06:00")).toBe(8 * 3600);
  });
  it("rejects bad input", () => {
    expect(validateSchedule({ ...ok, name: " " })).toMatch(/Name/);
    expect(validateSchedule({ ...ok, end: "09:00" })).toMatch(/differ/);
    expect(validateSchedule({ ...ok, start: "06:00", end: "23:00" })).toMatch(/16 hours/);
    expect(validateSchedule({ ...ok, start: "9:00" })).toMatch(/HH:MM/);
    expect(validateSchedule({ ...ok, breaks: [{ start: "18:00", end: "18:30" }] })).toMatch(/outside the shift/);
    expect(validateSchedule({ ...ok, breaks: [{ start: "13:30", end: "13:00" }] })).toMatch(/start before its end/);
    expect(validateSchedule({ ...ok, lateTolerance: 300 })).toMatch(/Tolerances/);
  });
  it("accepts a break after midnight inside a night shift", () => {
    expect(validateSchedule({ ...ok, start: "22:00", end: "06:00", breaks: [{ start: "02:00", end: "02:30" }], dayStartHour: 7 })).toBeNull();
  });
});

describe("zonedDateTime", () => {
  it("converts local wall time to UTC", () => {
    expect(zonedDateTime("2026-11-23", "08:50", "Africa/Cairo").toISOString()).toBe("2026-11-23T06:50:00.000Z");
    expect(zonedDateTime("2026-07-15", "08:50", "Africa/Cairo").toISOString()).toBe("2026-07-15T05:50:00.000Z");
    expect(zonedDateTime("2026-11-23", "09:00", "Asia/Tokyo").toISOString()).toBe("2026-11-23T00:00:00.000Z");
  });
  it("moves a non-existent DST time forward", () => {
    // 2026-03-08 02:30 does not exist in New York (clocks jump 02:00 -> 03:00).
    expect(zonedDateTime("2026-03-08", "02:30", "America/New_York").toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });
  it("rejects malformed times", () => {
    expect(() => zonedDateTime("2026-11-23", "8:50", "UTC")).toThrow(/HH:MM/);
  });
});
