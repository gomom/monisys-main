// Agent log rows and health metrics carried by agent-ingest (tasks/system-status-logs.md, 2.3).
// Pure TS (no Deno APIs) so it is unit-testable. The database (log_write_agent → log_write)
// validates every row again and decides company, device and source itself; this only bounds the
// request and redacts early.

import { redactContext, redactText } from "./redact.ts";

export const AGENT_LOG_LIMITS = {
  maxRows: 100,
  maxBytes: 256 * 1024,
  maxMessage: 2000,
  maxStack: 16000,
} as const;

export interface AgentLogParse {
  rows: Record<string, unknown>[];
  /** Rows that were not objects or had no message. */
  rejected: number;
  /** Rows over the per-request limits. */
  dropped: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The optional `logs` field. Never fails the batch: a bad field only loses log rows. Over 256 KB
 * in total, every row is dropped (a row-by-row trim could still be huge per row).
 */
export function parseAgentLogs(raw: unknown): AgentLogParse {
  if (raw === undefined || raw === null) return { rows: [], rejected: 0, dropped: 0 };
  if (!Array.isArray(raw)) return { rows: [], rejected: 1, dropped: 0 };
  let bytes: number;
  try {
    bytes = new TextEncoder().encode(JSON.stringify(raw)).length;
  } catch {
    return { rows: [], rejected: raw.length, dropped: 0 };
  }
  if (bytes > AGENT_LOG_LIMITS.maxBytes) return { rows: [], rejected: 0, dropped: raw.length };

  const rows: Record<string, unknown>[] = [];
  let rejected = 0;
  for (const item of raw.slice(0, AGENT_LOG_LIMITS.maxRows)) {
    if (!isPlainObject(item) || typeof item.message !== "string" || item.message.trim() === "") {
      rejected++;
      continue;
    }
    const row: Record<string, unknown> = {
      ts: typeof item.ts === "number" && Number.isFinite(item.ts) ? item.ts : null,
      level: typeof item.level === "string" || typeof item.level === "number" ? item.level : null,
      module: typeof item.module === "string" ? item.module.slice(0, 64) : null,
      event: typeof item.event === "string" ? item.event.slice(0, 64) : null,
      message: redactText(item.message).slice(0, AGENT_LOG_LIMITS.maxMessage),
      stack: typeof item.stack === "string" && item.stack ? redactText(item.stack).slice(0, AGENT_LOG_LIMITS.maxStack) : null,
      correlation_id: typeof item.correlation_id === "string" ? item.correlation_id.slice(0, 36) : null,
      context: isPlainObject(item.context) ? redactContext(item.context) : {},
    };
    if (typeof item.repeat === "number" && Number.isFinite(item.repeat) && item.repeat > 1) {
      row.repeat = Math.min(Math.floor(item.repeat), 1_000_000);
    }
    rows.push(row);
  }
  return { rows, rejected, dropped: Math.max(0, raw.length - AGENT_LOG_LIMITS.maxRows) };
}

export interface DeviceHealthRow {
  reported_at: string;
  agent_version: string | null;
  rss_mb: number | null;
  cpu_pct: number | null;
  threads: number | null;
  handles: number | null;
  loop_max_ms: number | null;
  loop_p95_ms: number | null;
  queue_events: number | null;
  spool_bytes: number | null;
  dropped_events: number | null;
  send_fail_streak: number | null;
  last_http_status: number | null;
  clock_jump_s: number | null;
  auth_refused: number | null;
  metrics: Record<string, unknown>;
}

function num(v: unknown, min: number, max: number, integer = true): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  const c = Math.min(Math.max(v, min), max);
  return integer ? Math.round(c) : Math.round(c * 10) / 10;
}

const INT_MAX = 2_147_483_647;

/**
 * Health row from the newest heartbeat that carries the agent's self-metrics (`data.agent`,
 * monisys-agent 4.6.1+), or null. Values are clamped to sane ranges; the full block is kept in
 * `metrics` (redacted, bounded) for fields added later.
 */
export function deviceHealthFrom(
  events: ReadonlyArray<{ type: string; ts: number; data: Record<string, unknown> }>,
  agentVersion: string | null,
): DeviceHealthRow | null {
  let best: { ts: number; agent: Record<string, unknown> } | null = null;
  for (const e of events) {
    if (e.type !== "heartbeat" || !isPlainObject(e.data.agent)) continue;
    if (!best || e.ts >= best.ts) best = { ts: e.ts, agent: e.data.agent };
  }
  if (!best) return null;
  const a = best.agent;
  const metrics = redactContext(a) as Record<string, unknown>;
  return {
    reported_at: new Date(best.ts * 1000).toISOString(),
    agent_version: agentVersion,
    rss_mb: num(a.rss_mb, 0, 1_000_000, false),
    cpu_pct: num(a.cpu_pct, 0, 10_000, false),
    threads: num(a.threads, 0, INT_MAX),
    handles: num(a.handles ?? a.fds, 0, INT_MAX),
    loop_max_ms: num(a.loop_max_ms, 0, INT_MAX),
    loop_p95_ms: num(a.loop_p95_ms, 0, INT_MAX),
    queue_events: num(a.queue_events, 0, INT_MAX),
    spool_bytes: num(a.spool_bytes, 0, Number.MAX_SAFE_INTEGER),
    dropped_events: num(a.dropped_events, 0, Number.MAX_SAFE_INTEGER),
    send_fail_streak: num(a.send_fail_streak, 0, INT_MAX),
    last_http_status: num(a.last_http_status, 0, 999),
    clock_jump_s: num(a.clock_jump_s, -INT_MAX, INT_MAX),
    auth_refused: num(a.auth_refused, 0, 999),
    metrics: new TextEncoder().encode(JSON.stringify(metrics)).length <= 8000 ? metrics : { _truncated: true },
  };
}

export type RemoteLogLevel = "debug" | "info" | "warn" | "error";

/** The level to hand an agent: an unexpired override, or null (agent default). */
export function activeLogLevel(
  row: { level: string; until: string } | null | undefined,
  nowMs = Date.now(),
): { level: RemoteLogLevel; remaining_s: number } | null {
  if (!row) return null;
  const until = Date.parse(row.until);
  if (!Number.isFinite(until) || until <= nowMs) return null;
  if (!["debug", "info", "warn", "error"].includes(row.level)) return null;
  return { level: row.level as RemoteLogLevel, remaining_s: Math.ceil((until - nowMs) / 1000) };
}
