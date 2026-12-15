/**
 * K7 self-monitoring: response schemas for my_profile / my_day / my_period and the pure helpers
 * behind the "My activity" page (5-minute activity map, top apps and sites, period totals).
 */
import { z } from "zod";

const n = z.number().finite();
const ts = z.string().nullable();

export const myProfileSchema = z.object({
  employee_id: z.string(),
  name: z.string(),
  title: z.string().nullable(),
  department: z.string().nullable(),
  timezone: z.string(),
  company_timezone: z.string(),
  week_start: n.nullable(),
}).nullable();
export type MyProfile = z.infer<typeof myProfileSchema>;

export const segmentSchema = z.object({
  s: n,
  e: n,
  state: z.enum(["active", "idle"]),
  app: z.string(),
  domain: z.string(),
  category: z.string().nullable(),
  rating: z.enum(["productive", "neutral", "unproductive"]).nullable(),
});
export type Segment = z.infer<typeof segmentSchema>;

const attendanceSchema = z.object({
  day_type: z.string().nullable(),
  time_off_kind: z.string().nullable(),
  scheduled_seconds: n.nullable(),
  first_activity: ts,
  last_activity: ts,
  at_work_seconds: n.nullable(),
  active_seconds: n.nullable(),
  idle_seconds: n.nullable(),
  productive_seconds: n.nullable(),
  neutral_seconds: n.nullable(),
  unproductive_seconds: n.nullable(),
  offline_seconds: n.nullable(),
  late_seconds: n.nullable(),
  early_seconds: n.nullable(),
  absent: z.boolean().nullable(),
});

export const myDaySchema = z.object({
  day: z.string(),
  timezone: z.string(),
  day_start: n.nullable(),
  day_end: n,
  active: n,
  idle: n,
  segments: z.array(segmentSchema),
  attendance: attendanceSchema.extend({
    schedule_name: z.string().nullable(),
    calendar_name: z.string().nullable(),
    scheduled_start: ts,
    scheduled_end: ts,
  }).nullable(),
});
export type MyDay = z.infer<typeof myDaySchema>;

export const myPeriodSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.array(attendanceSchema.extend({ day: z.string() })),
});
export type MyPeriod = z.infer<typeof myPeriodSchema>;

// ---- activity map --------------------------------------------------------------------------

export type SlotClass = "productive" | "neutral" | "unproductive" | "undefined" | "idle" | "none";
/** Tie order: the first class with the most seconds wins. */
const ORDER: Exclude<SlotClass, "none">[] = ["productive", "neutral", "unproductive", "undefined", "idle"];
export const SLOT_SECONDS = 300;

export function segmentClass(s: Pick<Segment, "state" | "rating">): Exclude<SlotClass, "none"> {
  if (s.state === "idle") return "idle";
  return s.rating ?? "undefined";
}

export interface Slot { start: number; cls: SlotClass; seconds: Record<Exclude<SlotClass, "none">, number> }

/**
 * Splits [dayStart, dayEnd) into 5-minute slots (288 on a normal day, 276/300 on DST days) and
 * gives each the class with the most seconds; "none" when nothing was recorded in it.
 */
export function activityMap(segments: readonly Pick<Segment, "s" | "e" | "state" | "rating">[], dayStart: number, dayEnd: number): Slot[] {
  if (!Number.isFinite(dayStart) || !Number.isFinite(dayEnd) || dayEnd <= dayStart) return [];
  const count = Math.ceil((dayEnd - dayStart) / SLOT_SECONDS);
  const slots: Slot[] = Array.from({ length: count }, (_, i) => ({
    start: dayStart + i * SLOT_SECONDS, cls: "none" as SlotClass,
    seconds: { productive: 0, neutral: 0, unproductive: 0, undefined: 0, idle: 0 },
  }));
  for (const seg of segments) {
    const s = Math.max(seg.s, dayStart);
    const e = Math.min(seg.e, dayEnd);
    if (!(e > s)) continue;
    const cls = segmentClass(seg);
    for (let i = Math.floor((s - dayStart) / SLOT_SECONDS); i < count; i++) {
      const a = Math.max(s, dayStart + i * SLOT_SECONDS);
      const b = Math.min(e, dayStart + (i + 1) * SLOT_SECONDS);
      if (b <= a) break;
      slots[i].seconds[cls] += b - a;
    }
  }
  for (const slot of slots) {
    let best: SlotClass = "none";
    let max = 0;
    for (const c of ORDER) if (slot.seconds[c] > max) { max = slot.seconds[c]; best = c; }
    slot.cls = best;
  }
  return slots;
}

// ---- top apps and sites --------------------------------------------------------------------

export interface TopItem { app: string; domain: string; category: string | null; rating: Segment["rating"]; seconds: number }

export function topItems(segments: readonly Segment[], limit = 10): TopItem[] {
  const by = new Map<string, TopItem>();
  for (const s of segments) {
    if (s.state !== "active" || !(s.e > s.s)) continue;
    const key = `${s.app}\u0000${s.domain}`;
    const cur = by.get(key) ?? { app: s.app, domain: s.domain, category: s.category, rating: s.rating, seconds: 0 };
    cur.seconds += s.e - s.s;
    by.set(key, cur);
  }
  return [...by.values()].sort((a, b) => b.seconds - a.seconds || a.app.localeCompare(b.app)).slice(0, Math.max(0, limit));
}

// ---- totals --------------------------------------------------------------------------------

export interface PeriodTotals {
  days: number; workdays: number; present: number; absences: number; late: number; early: number;
  active: number; productive: number; idle: number; atWork: number; offline: number;
}

export function periodTotals(days: MyPeriod["days"]): PeriodTotals {
  const t: PeriodTotals = { days: days.length, workdays: 0, present: 0, absences: 0, late: 0, early: 0, active: 0, productive: 0, idle: 0, atWork: 0, offline: 0 };
  for (const d of days) {
    if (d.day_type === "workday") t.workdays++;
    if (d.first_activity || (d.offline_seconds ?? 0) > 0) t.present++;
    if (d.absent) t.absences++;
    if (d.late_seconds !== null) t.late++;
    if (d.early_seconds !== null) t.early++;
    t.active += d.active_seconds ?? 0;
    t.productive += d.productive_seconds ?? 0;
    t.idle += d.idle_seconds ?? 0;
    t.atWork += d.at_work_seconds ?? 0;
    t.offline += d.offline_seconds ?? 0;
  }
  return t;
}

/** Productive share of active time in whole percent; null when there is no active time. */
export function productivePercent(productive: number | null | undefined, active: number | null | undefined): number | null {
  if (!active || active <= 0 || productive === null || productive === undefined) return null;
  return Math.round((100 * Math.min(productive, active)) / active);
}
