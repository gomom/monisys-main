/**
 * K6 Operations helpers: report schedules (labels, next send time), system status and storage
 * estimate (response schemas, health levels, byte formatting). Pure functions, unit-tested.
 * Server side: supabase/migrations/20261201100800_k6_operations.sql.
 */
import { z } from "zod";

export type ReportType = "workforce" | "attendance" | "events";
export type Frequency = "daily" | "weekly" | "monthly";

export const REPORT_TYPES: { value: ReportType; label: string; description: string }[] = [
  { value: "workforce", label: "Workforce summary", description: "Per employee: active, productive, neutral, unproductive, undefined and idle hours, productive share" },
  { value: "attendance", label: "Attendance", description: "Per employee: workdays, presence, late starts and early departures with minutes, absences, time off, average first and last activity" },
  { value: "events", label: "Events", description: "One row per event from event rules: time, employee, rule, type, severity" },
];
export const FREQUENCIES: { value: Frequency; label: string; period: string }[] = [
  { value: "daily", label: "Daily", period: "the previous day" },
  { value: "weekly", label: "Weekly", period: "the previous week" },
  { value: "monthly", label: "Monthly", period: "the previous month" },
];
export const reportTypeLabel = (t: string) => REPORT_TYPES.find((x) => x.value === t)?.label ?? t;

export function hourLabel(h: number): string {
  if (!Number.isInteger(h) || h < 0 || h > 23) return "—";
  return `${String(h).padStart(2, "0")}:00`;
}

/** Short form for tables: "Weekly, 07:00". */
export function scheduleShort(frequency: string, sendHour: number): string {
  const f = FREQUENCIES.find((x) => x.value === frequency);
  return f ? `${f.label}, ${hourLabel(sendHour)}` : frequency;
}

export function scheduleSummary(frequency: string, sendHour: number, timeZone: string): string {
  const f = FREQUENCIES.find((x) => x.value === frequency);
  if (!f) return frequency;
  return `${f.label} after ${hourLabel(sendHour)} (${timeZone}), covering ${f.period}`;
}

// ---- system status ---------------------------------------------------------------------------

const num = z.number().finite();
const ts = z.string().nullable().optional();
const jobSchema = z.object({
  name: z.string(),
  schedule: z.string(),
  active: z.boolean(),
  status: z.string().nullable().optional(),
  last_run_at: ts,
  message: z.string().nullable().optional(),
  failures_24h: num,
});
export type JobStatus = z.infer<typeof jobSchema>;

export const systemStatusSchema = z.object({
  generated_at: z.string(),
  agents: z.object({
    total: num, online: num, offline_today: num, silent_over_7_days: num, last_check_in: ts,
    versions: z.record(num).default({}),
  }),
  rollups: z.object({ watermark: ts, last_run_at: ts, lag_seconds: num.nullable(), errors: num }).nullable().optional(),
  jobs: z.array(jobSchema).default([]),
  retention: z.object({ status: z.string(), started_at: ts, finished_at: ts, errors: num.nullable() }).nullable().optional(),
  event_rules: z.object({ enabled: num, with_errors: num, last_run_at: ts }),
  notifications: z.object({ pending: num, failed_24h: num, sent_24h: num, oldest_pending: ts }),
  reports: z.object({ schedules: num, pending: num, failed_7d: num, sent_7d: num }),
  screenshots: z.object({ objects: num, bytes: num }),
  license: z.object({
    plan: z.string().nullable().optional(), status: z.string().nullable().optional(), expires_at: ts, trial_ends_at: ts, valid: z.boolean().nullable(),
  }).nullable().optional(),
  database: z.object({ size_bytes: num, version: z.string() }).nullable().optional(),
});
export type SystemStatus = z.infer<typeof systemStatusSchema>;

export type Health = "ok" | "warn" | "bad" | "unknown";

/** Rollup freshness: the job runs every 5 minutes and processes up to a few minutes back. */
export function rollupHealth(r: SystemStatus["rollups"]): Health {
  if (!r || r.lag_seconds === null || r.lag_seconds === undefined) return "unknown";
  if (r.errors > 0 || r.lag_seconds > 3600) return "bad";
  if (r.lag_seconds > 20 * 60) return "warn";
  return "ok";
}

export function jobHealth(j: JobStatus): Health {
  if (!j.active) return "warn";
  if (!j.status) return "unknown";
  if (j.status === "failed") return "bad";
  if (j.failures_24h > 0) return "warn";
  return "ok";
}

export function queueHealth(pending: number, oldestPending: string | null | undefined, failed: number, now = Date.now()): Health {
  const age = oldestPending ? now - new Date(oldestPending).getTime() : 0;
  if (Number.isFinite(age) && age > 60 * 60 * 1000) return "bad";
  if (failed > 0 || (Number.isFinite(age) && age > 10 * 60 * 1000)) return "warn";
  return pending >= 0 ? "ok" : "unknown";
}

export function agentHealth(a: SystemStatus["agents"]): Health {
  if (a.total === 0) return "unknown";
  if (a.online === 0) return "bad";
  if (a.silent_over_7_days > 0) return "warn";
  return "ok";
}

export function worst(...h: Health[]): Health {
  for (const x of ["bad", "warn", "unknown", "ok"] as const) if (h.includes(x)) return x;
  return "unknown";
}

// ---- storage estimate ------------------------------------------------------------------------

export const storageEstimateSchema = z.object({
  generated_at: z.string(),
  items: z.array(z.object({
    kind: z.string(),
    rows: num,
    bytes: num,
    per_day: num.nullable(),
    bytes_per_day: num,
    retention_days: num,
    projected_rows: num.nullable(),
    projected_bytes: num,
  })),
});
export type StorageEstimate = z.infer<typeof storageEstimateSchema>;

export const DATA_TYPE_LABELS: Record<string, string> = {
  events: "Agent events",
  activity_rollups: "Activity rollups (hourly)",
  audit_events: "Audit log",
  sessions: "Sessions",
  alerts: "Alerts",
  screenshots: "Screenshots",
};

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

export function formatCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return Math.round(n).toLocaleString("en-US");
}

/** Seconds as "3 min", "2 h 5 min", "4 d". */
export function formatAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d`;
}
