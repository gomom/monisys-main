import { describe, it, expect } from "vitest";
import {
  AGENT_LOG_LIMITS,
  activeLogLevel,
  deviceHealthFrom,
  parseAgentLogs,
} from "../../supabase/functions/_shared/agent-logs";

describe("parseAgentLogs", () => {
  it("is empty when the field is absent", () => {
    expect(parseAgentLogs(undefined)).toEqual({ rows: [], rejected: 0, dropped: 0 });
    expect(parseAgentLogs(null)).toEqual({ rows: [], rejected: 0, dropped: 0 });
  });

  it("counts a non-array as one rejected row instead of failing the batch", () => {
    expect(parseAgentLogs({ message: "x" })).toEqual({ rows: [], rejected: 1, dropped: 0 });
    expect(parseAgentLogs("x")).toEqual({ rows: [], rejected: 1, dropped: 0 });
  });

  it("keeps known fields, redacts, and rejects rows without a message", () => {
    const r = parseAgentLogs([
      {
        ts: 1796900000.5,
        level: "error",
        module: "agent.sender",
        event: "sender.failed",
        message: "POST https://h.example/x?key=abc failed",
        stack: 'File "C:\\Users\\jdoe\\agent.py", line 3',
        correlation_id: "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f",
        context: { token: "t", status: 503 },
        repeat: 4.7,
        source: "edge",
        company_id: "someone-else",
        device_id: "spoofed",
      },
      { level: "warn", message: "   " },
      { level: "warn" },
      "text",
      null,
    ]);
    expect(r.rejected).toBe(4);
    expect(r.dropped).toBe(0);
    expect(r.rows).toEqual([
      {
        ts: 1796900000.5,
        level: "error",
        module: "agent.sender",
        event: "sender.failed",
        message: "POST https://h.example/x?[redacted] failed",
        stack: 'File "C:\\Users\\[user]\\agent.py", line 3',
        correlation_id: "3f2b8c1e-9a4d-4e7b-8c2f-1a2b3c4d5e6f",
        context: { token: "[redacted]", status: 503 },
        repeat: 4,
      },
    ]);
    // Tenant fields never pass through; the database sets them from the authenticated request.
    expect(r.rows[0]).not.toHaveProperty("source");
    expect(r.rows[0]).not.toHaveProperty("company_id");
    expect(r.rows[0]).not.toHaveProperty("device_id");
  });

  it("caps rows per request and counts the rest as dropped", () => {
    const rows = Array.from({ length: AGENT_LOG_LIMITS.maxRows + 25 }, (_, i) => ({ level: "warn", message: `m${i}` }));
    const r = parseAgentLogs(rows);
    expect(r.rows).toHaveLength(AGENT_LOG_LIMITS.maxRows);
    expect(r.dropped).toBe(25);
  });

  it("drops the whole field when it is over 256 KB", () => {
    const rows = Array.from({ length: 50 }, () => ({ level: "warn", message: "x".repeat(6000) }));
    expect(parseAgentLogs(rows)).toEqual({ rows: [], rejected: 0, dropped: 50 });
  });

  it("cuts long messages and stacks", () => {
    const r = parseAgentLogs([{ message: "m".repeat(5000), stack: "s".repeat(30000) }]);
    expect((r.rows[0].message as string).length).toBe(AGENT_LOG_LIMITS.maxMessage);
    expect((r.rows[0].stack as string).length).toBe(AGENT_LOG_LIMITS.maxStack);
  });
});

describe("deviceHealthFrom", () => {
  const hb = (ts: number, agent: unknown) => ({ type: "heartbeat", ts, data: { agent } as Record<string, unknown> });

  it("uses the newest heartbeat with metrics and clamps values", () => {
    const row = deviceHealthFrom(
      [
        hb(100, { rss_mb: 50 }),
        { type: "app_usage", ts: 300, data: { agent: { rss_mb: 999 } } },
        hb(200, {
          rss_mb: 76.64, cpu_pct: 1.23, threads: 12, fds: 40, loop_max_ms: 120, loop_p95_ms: 80,
          queue_events: -5, spool_bytes: 1e30, dropped_events: 0, send_fail_streak: 2, last_http_status: 503,
          clock_jump_s: -3600, auth_refused: null, note: "mail bob@example.com",
        }),
        hb(150, { rss_mb: 60 }),
      ],
      "4.6.1-win",
    );
    expect(row).toMatchObject({
      reported_at: new Date(200_000).toISOString(),
      agent_version: "4.6.1-win",
      rss_mb: 76.6,
      cpu_pct: 1.2,
      threads: 12,
      handles: 40,
      loop_max_ms: 120,
      queue_events: 0,
      spool_bytes: Number.MAX_SAFE_INTEGER,
      send_fail_streak: 2,
      last_http_status: 503,
      clock_jump_s: -3600,
      auth_refused: null,
    });
    expect(row?.metrics.note).toBe("mail [email]");
  });

  it("is null without a heartbeat that carries metrics", () => {
    expect(deviceHealthFrom([hb(1, null), hb(2, "x"), { type: "idle", ts: 3, data: {} }], null)).toBeNull();
  });

  it("ignores non-numeric values", () => {
    const row = deviceHealthFrom([hb(1, { rss_mb: "lots", threads: Number.NaN, cpu_pct: Infinity })], null);
    expect(row).toMatchObject({ rss_mb: null, threads: null, cpu_pct: null });
  });
});

describe("activeLogLevel", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  it("returns an unexpired override with the seconds left", () => {
    expect(activeLogLevel({ level: "debug", until: "2026-12-12T12:15:00.4Z" }, now)).toEqual({ level: "debug", remaining_s: 901 });
  });
  it("is null when expired, missing, malformed or unknown", () => {
    expect(activeLogLevel({ level: "debug", until: "2026-12-12T12:00:00Z" }, now)).toBeNull();
    expect(activeLogLevel(null, now)).toBeNull();
    expect(activeLogLevel({ level: "debug", until: "soon" }, now)).toBeNull();
    expect(activeLogLevel({ level: "verbose", until: "2026-12-13T00:00:00Z" }, now)).toBeNull();
  });
});
