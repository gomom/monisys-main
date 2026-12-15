import { describe, expect, it } from "vitest";
import {
  agentHealth, formatAge, formatBytes, formatCount, hourLabel, jobHealth, scheduleShort, queueHealth, rollupHealth, scheduleSummary,
  storageEstimateSchema, systemStatusSchema, worst,
} from "@/lib/operations";

const status = {
  generated_at: "2026-12-01T10:00:00Z",
  agents: { total: 3, online: 2, offline_today: 1, silent_over_7_days: 0, last_check_in: "2026-12-01T09:59:00Z", versions: { "1.4.0": 3 } },
  rollups: { watermark: "2026-12-01T09:55:00Z", last_run_at: "2026-12-01T09:55:01Z", lag_seconds: 300, errors: 0 },
  jobs: [{ name: "activity-rollup", schedule: "*/5 * * * *", active: true, status: "succeeded", last_run_at: "2026-12-01T09:55:00Z", message: "1 row", failures_24h: 0 }],
  retention: { status: "succeeded", started_at: "2026-12-01T03:00:00Z", finished_at: "2026-12-01T03:01:00Z", errors: 0 },
  event_rules: { enabled: 2, with_errors: 0, last_run_at: null },
  notifications: { pending: 0, failed_24h: 0, sent_24h: 4, oldest_pending: null },
  reports: { schedules: 1, pending: 0, failed_7d: 0, sent_7d: 1 },
  screenshots: { objects: 10, bytes: 2048 },
  license: { plan: "trial", status: "trial", expires_at: null, trial_ends_at: "2026-12-30T00:00:00Z", valid: true },
  database: null,
};

describe("operations: schedules", () => {
  it("labels hours and summarises schedules", () => {
    expect(hourLabel(7)).toBe("07:00");
    expect(hourLabel(24)).toBe("—");
    expect(hourLabel(1.5)).toBe("—");
    expect(scheduleSummary("weekly", 7, "Africa/Cairo")).toBe("Weekly after 07:00 (Africa/Cairo), covering the previous week");
    expect(scheduleSummary("hourly", 7, "UTC")).toBe("hourly");
    expect(scheduleShort("monthly", 0)).toBe("Monthly, 00:00");
  });
});

describe("operations: system status", () => {
  it("parses the server response, including null sections", () => {
    const s = systemStatusSchema.parse(status);
    expect(s.jobs).toHaveLength(1);
    expect(systemStatusSchema.parse({ ...status, rollups: null, retention: null, license: null, jobs: undefined }).jobs).toEqual([]);
    expect(() => systemStatusSchema.parse({ ...status, agents: { total: "3" } })).toThrow();
  });

  it("grades rollups by lag and errors", () => {
    expect(rollupHealth(status.rollups)).toBe("ok");
    expect(rollupHealth({ ...status.rollups, lag_seconds: 1500 })).toBe("warn");
    expect(rollupHealth({ ...status.rollups, lag_seconds: 4000 })).toBe("bad");
    expect(rollupHealth({ ...status.rollups, errors: 1 })).toBe("bad");
    expect(rollupHealth(null)).toBe("unknown");
  });

  it("grades jobs, queues and agents", () => {
    const j = status.jobs[0];
    expect(jobHealth(j)).toBe("ok");
    expect(jobHealth({ ...j, status: "failed" })).toBe("bad");
    expect(jobHealth({ ...j, failures_24h: 2 })).toBe("warn");
    expect(jobHealth({ ...j, active: false })).toBe("warn");
    expect(jobHealth({ ...j, status: null })).toBe("unknown");
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(queueHealth(0, null, 0, now)).toBe("ok");
    expect(queueHealth(2, "2026-12-01T09:45:00Z", 0, now)).toBe("warn");
    expect(queueHealth(2, "2026-12-01T08:00:00Z", 0, now)).toBe("bad");
    expect(queueHealth(0, null, 1, now)).toBe("warn");
    expect(agentHealth(status.agents)).toBe("ok");
    expect(agentHealth({ ...status.agents, total: 0, online: 0 })).toBe("unknown");
    expect(agentHealth({ ...status.agents, online: 0 })).toBe("bad");
    expect(agentHealth({ ...status.agents, silent_over_7_days: 1 })).toBe("warn");
    expect(worst("ok", "warn", "unknown")).toBe("warn");
    expect(worst()).toBe("unknown");
  });
});

describe("operations: storage", () => {
  it("parses the estimate", () => {
    const e = storageEstimateSchema.parse({ generated_at: "x", items: [
      { kind: "events", rows: 10, bytes: 100, per_day: 1.4, bytes_per_day: 14, retention_days: 180, projected_rows: 252, projected_bytes: 2520 },
      { kind: "screenshots", rows: 0, bytes: 0, per_day: null, bytes_per_day: 0, retention_days: 30, projected_rows: null, projected_bytes: 0 },
    ] });
    expect(e.items[1].per_day).toBeNull();
  });

  it("formats bytes, counts and ages", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5.0 GB");
    expect(formatBytes(300 * 1024 ** 2)).toBe("300 MB");
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(null)).toBe("—");
    expect(formatCount(1234567.4)).toBe("1,234,567");
    expect(formatCount(Number.NaN)).toBe("—");
    expect(formatAge(42)).toBe("42 s");
    expect(formatAge(3700)).toBe("1 h 1 min");
    expect(formatAge(200000)).toBe("2 d");
    expect(formatAge(-5)).toBe("0 s");
    expect(formatAge(undefined)).toBe("—");
  });
});
