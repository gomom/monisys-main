/**
 * Time & attendance helpers (K3). The server computes each employee-day
 * (supabase/migrations/20261201100400_k3_attendance.sql); these group and validate on the client.
 */
import { addDays, type DateStr, weekday, zoneOffsetMs } from "@/lib/analytics";

export type AttendanceRow = {
  employee_id: string;
  employee_name: string;
  department_id: string | null;
  day: string;
  timezone: string;
  day_type: "workday" | "weekend" | "holiday" | "time_off" | "no_schedule";
  time_off_kind: string | null;
  calendar_name: string | null;
  schedule_name: string | null;
  scheduled_seconds: number | null;
  first_activity: string | null;
  last_activity: string | null;
  at_work_seconds: number | null;
  active_seconds: number;
  productive_seconds: number;
  neutral_seconds: number;
  offline_seconds: number;
  late_seconds: number | null;
  early_seconds: number | null;
  absent: boolean;
};

export type Grouping = "day" | "week" | "month";

/** First day of the group a date belongs to. weekStart: 0 = Sunday ... 6 = Saturday. */
export function groupStart(day: DateStr, by: Grouping, weekStart = 1): DateStr {
  if (by === "day") return day;
  if (by === "month") return `${day.slice(0, 7)}-01`;
  return addDays(day, -((weekday(day) - weekStart + 7) % 7));
}

/** Minutes after local midnight of an instant in a zone (for averaging clock times). */
export function minutesOfDay(iso: string, timeZone: string): number {
  const t = new Date(iso).getTime();
  const local = t + zoneOffsetMs(t, timeZone);
  const d = new Date(local);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function formatClock(iso: string | null, timeZone: string): string {
  if (!iso) return "—";
  const m = minutesOfDay(iso, timeZone);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function formatMinutes(m: number | null): string {
  if (m === null || !Number.isFinite(m)) return "—";
  const r = Math.round(m);
  return `${String(Math.floor(r / 60) % 24).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
}

export type AttendanceGroup = {
  employee_id: string;
  employee_name: string;
  department_id: string | null;
  period: DateStr;
  days: number;
  workdays: number;
  present: number;
  late: number;
  lateSeconds: number;
  early: number;
  earlySeconds: number;
  absent: number;
  timeOff: number;
  avgFirst: number | null;   // minutes after local midnight
  avgLast: number | null;
  atWork: number;
  active: number;
  productive: number;
  workRelated: number;       // productive + neutral + offline
  offline: number;
  scheduled: number;         // scheduled seconds on expected workdays
};

/**
 * Group employee-days into employee × period rows. Average clock times use days with presence;
 * a night shift's last activity after midnight is averaged on a +24 h clock so 05:40 stays after 22:05.
 */
export function groupAttendance(rows: readonly AttendanceRow[], by: Grouping, weekStart = 1): AttendanceGroup[] {
  const map = new Map<string, AttendanceGroup & { firstSum: number; firstN: number; lastSum: number; lastN: number }>();
  for (const r of rows) {
    const period = groupStart(r.day, by, weekStart);
    const key = `${r.employee_id}|${period}`;
    let g = map.get(key);
    if (!g) {
      g = {
        employee_id: r.employee_id, employee_name: r.employee_name, department_id: r.department_id, period,
        days: 0, workdays: 0, present: 0, late: 0, lateSeconds: 0, early: 0, earlySeconds: 0, absent: 0, timeOff: 0,
        avgFirst: null, avgLast: null, atWork: 0, active: 0, productive: 0, workRelated: 0, offline: 0, scheduled: 0,
        firstSum: 0, firstN: 0, lastSum: 0, lastN: 0,
      };
      map.set(key, g);
    }
    g.days += 1;
    if (r.day_type === "workday") { g.workdays += 1; g.scheduled += r.scheduled_seconds ?? 0; }
    if (r.day_type === "time_off") g.timeOff += 1;
    if (r.first_activity || r.offline_seconds > 0) g.present += 1;
    if (r.late_seconds !== null) { g.late += 1; g.lateSeconds += r.late_seconds; }
    if (r.early_seconds !== null) { g.early += 1; g.earlySeconds += r.early_seconds; }
    if (r.absent) g.absent += 1;
    g.atWork += r.at_work_seconds ?? 0;
    g.active += r.active_seconds;
    g.productive += r.productive_seconds;
    g.offline += r.offline_seconds;
    g.workRelated += r.productive_seconds + r.neutral_seconds + r.offline_seconds;
    if (r.first_activity) {
      const f = minutesOfDay(r.first_activity, r.timezone);
      g.firstSum += f; g.firstN += 1;
      if (r.last_activity) {
        let l = minutesOfDay(r.last_activity, r.timezone);
        if (l < f) l += 24 * 60;
        g.lastSum += l; g.lastN += 1;
      }
    }
  }
  return [...map.values()].map(({ firstSum, firstN, lastSum, lastN, ...g }) => ({
    ...g,
    avgFirst: firstN ? firstSum / firstN : null,
    avgLast: lastN ? lastSum / lastN : null,
  })).sort((a, b) => a.employee_name.localeCompare(b.employee_name) || a.period.localeCompare(b.period));
}

// ------------------------------------------------------------------------------------------
// Schedule form validation (mirrors work_schedules_guard on the server)
// ------------------------------------------------------------------------------------------
export type BreakInput = { start: string; end: string };
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseHHMM(v: string): number | null {
  if (!HHMM.test(v)) return null;
  return Number(v.slice(0, 2)) * 3600 + Number(v.slice(3, 5)) * 60;
}

/** Shift length in seconds; an end at or before the start means the next day. */
export function shiftSeconds(start: string, end: string): number | null {
  const s = parseHHMM(start), e = parseHHMM(end);
  if (s === null || e === null) return null;
  return ((e - s) % 86400 + 86400) % 86400;
}

export function validateSchedule(input: {
  name: string; workdays: number[]; start: string; end: string; breaks: BreakInput[];
  lateTolerance: number; earlyTolerance: number; dayStartHour: number;
}): string | null {
  const name = input.name.trim();
  if (name.length < 1 || name.length > 80) return "Name must be 1-80 characters";
  if (input.workdays.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) return "Invalid weekday";
  const s = parseHHMM(input.start), e = parseHHMM(input.end);
  if (s === null || e === null) return "Times must be HH:MM";
  const len = shiftSeconds(input.start, input.end) as number;
  if (len === 0) return "Start and end must differ";
  if (len > 16 * 3600) return "A shift can be at most 16 hours long";
  const afterDayStart = ((s - input.dayStartHour * 3600) % 86400 + 86400) % 86400;
  if (afterDayStart + len > 86400) {
    return `The shift crosses the attendance day start (${String(input.dayStartHour).padStart(2, "0")}:00); change it for night shifts`;
  }
  for (const t of [input.lateTolerance, input.earlyTolerance]) {
    if (!Number.isInteger(t) || t < 0 || t > 240) return "Tolerances must be 0-240 minutes";
  }
  if (input.breaks.length > 6) return "At most 6 breaks";
  for (const b of input.breaks) {
    const bs = parseHHMM(b.start), be = parseHHMM(b.end);
    if (bs === null || be === null || bs >= be) return "Each break needs a start before its end (HH:MM, same day)";
    const off = ((bs - s) % 86400 + 86400) % 86400;
    if (off + (be - bs) > len) return `Break ${b.start}-${b.end} is outside the shift`;
  }
  return null;
}

/** Scheduled working seconds: shift length minus breaks. */
export function scheduledSeconds(start: string, end: string, breaks: BreakInput[]): number | null {
  const len = shiftSeconds(start, end);
  if (len === null) return null;
  const b = breaks.reduce((sum, x) => sum + Math.max(0, (parseHHMM(x.end) ?? 0) - (parseHHMM(x.start) ?? 0)), 0);
  return Math.max(0, len - b);
}

// ------------------------------------------------------------------------------------------
// Local date + time in a zone -> UTC (for offline activity entry)
// ------------------------------------------------------------------------------------------
/** UTC instant of a wall-clock time in `timeZone`. Non-existent times (DST gap) move forward. */
export function zonedDateTime(date: DateStr, hhmm: string, timeZone: string): Date {
  const secs = parseHHMM(hhmm);
  if (secs === null) throw new RangeError("Time must be HH:MM");
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d) + secs * 1000;
  let t = wall - zoneOffsetMs(wall, timeZone);
  const again = wall - zoneOffsetMs(t, timeZone);
  if (again !== t) t = Math.max(t, again);
  return new Date(t);
}
