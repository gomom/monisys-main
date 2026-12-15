// Request-scoped logging into public.system_logs (tasks/system-status-logs.md, section 2.3).
// Pure TS (no Deno APIs) so it is unit-testable; the edge function passes in how to get a client.
//
// Rules: the logger never throws and never fails a request. Rows are buffered during the request
// and written once at the end with a single rpc('log_write'). If that write fails, one line goes
// to console.error with the reason and row count, never the row contents.

import { redactContext, redactText } from "./redact.ts";

export type Severity = "debug" | "info" | "warn" | "error" | "critical";
export const SEVERITY: Readonly<Record<Severity, number>> = { debug: 10, info: 20, warn: 30, error: 40, critical: 50 };

export const MAX_ROWS_PER_REQUEST = 50;
const MAX_MESSAGE = 2000;
const MAX_STACK = 16000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODULE_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const EVENT_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,3}$/;

export interface LogScope {
  company_id?: string | null;
  device_id?: string | null;
  agent_version?: string | null;
}

export interface LogFields extends LogScope {
  event?: string;
  context?: Record<string, unknown>;
  /** An Error (or anything thrown): its stack is kept, redacted. */
  error?: unknown;
}

export interface LogRow {
  occurred_at: string;
  severity: number;
  source: "edge";
  module: string;
  event: string | null;
  message: string;
  stack: string | null;
  correlation_id: string;
  company_id: string | null;
  device_id: string | null;
  agent_version: string | null;
  context: Record<string, unknown>;
}

/** The part of a Supabase client the logger uses. */
export interface LogRpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
}

/** The caller's x-correlation-id if it is a UUID, otherwise a fresh one. */
export function correlationIdFrom(header: string | null | undefined): string {
  const h = (header ?? "").trim();
  return UUID_RE.test(h) ? h.toLowerCase() : crypto.randomUUID();
}

function stackOf(err: unknown): string | null {
  if (err instanceof Error && typeof err.stack === "string" && err.stack) return redactText(err.stack).slice(0, MAX_STACK);
  return null;
}

export class RequestLog {
  readonly correlationId: string;
  private readonly rows: LogRow[] = [];
  private dropped = 0;
  private highest = 0;
  private scope: Required<LogScope> = { company_id: null, device_id: null, agent_version: null };

  constructor(
    readonly module: string,
    correlationHeader: string | null = null,
    private readonly minSeverity: Severity = "info",
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!MODULE_RE.test(module)) throw new Error(`invalid log module: ${module}`);
    this.correlationId = correlationIdFrom(correlationHeader);
  }

  /** Company / device / agent version for every later row (fields on a row win). */
  setScope(scope: LogScope): void {
    for (const k of ["company_id", "device_id", "agent_version"] as const) {
      if (scope[k] !== undefined) this.scope[k] = scope[k] ?? null;
    }
  }

  get size(): number {
    return this.rows.length;
  }

  /** Highest severity logged in this request so far (0 = none), counting rows past the cap. */
  get highestSeverity(): number {
    return this.highest;
  }

  log(severity: Severity, message: string, fields: LogFields = {}): void {
    try {
      if (SEVERITY[severity] < SEVERITY[this.minSeverity]) return;
      this.highest = Math.max(this.highest, SEVERITY[severity]);
      if (this.rows.length >= MAX_ROWS_PER_REQUEST) {
        this.dropped++;
        return;
      }
      const text = redactText(String(message)).trim().slice(0, MAX_MESSAGE) || "(no message)";
      const context = (fields.context ? redactContext(fields.context) : {}) as Record<string, unknown>;
      if (fields.error !== undefined && !(fields.error instanceof Error)) {
        context.error = redactContext(fields.error);
      }
      this.rows.push({
        occurred_at: this.now().toISOString(),
        severity: SEVERITY[severity],
        source: "edge",
        module: this.module,
        event: fields.event && EVENT_RE.test(fields.event) ? fields.event : null,
        message: text,
        stack: stackOf(fields.error),
        correlation_id: this.correlationId,
        company_id: fields.company_id !== undefined ? fields.company_id : this.scope.company_id,
        device_id: fields.device_id !== undefined ? fields.device_id : this.scope.device_id,
        agent_version: fields.agent_version !== undefined ? fields.agent_version : this.scope.agent_version,
        context,
      });
    } catch {
      this.dropped++;
    }
  }

  debug(message: string, fields?: LogFields): void { this.log("debug", message, fields); }
  info(message: string, fields?: LogFields): void { this.log("info", message, fields); }
  warn(message: string, fields?: LogFields): void { this.log("warn", message, fields); }
  error(message: string, fields?: LogFields): void { this.log("error", message, fields); }
  critical(message: string, fields?: LogFields): void { this.log("critical", message, fields); }

  /** Rows to write, plus one warn row counting any dropped past the per-request cap. */
  takeRows(): LogRow[] {
    const out = this.rows.splice(0, this.rows.length);
    if (this.dropped > 0) {
      out.push({
        ...(out[out.length - 1] ?? this.blankRow()),
        occurred_at: this.now().toISOString(),
        severity: SEVERITY.warn,
        event: "logs.dropped",
        message: "Log rows dropped: per-request limit reached",
        stack: null,
        context: { dropped: this.dropped, limit: MAX_ROWS_PER_REQUEST },
      });
      this.dropped = 0;
    }
    return out;
  }

  /** Writes the buffered rows. Never throws; a failure is reported to console.error only. */
  async flush(getClient: () => LogRpcClient | null): Promise<void> {
    const rows = this.takeRows();
    if (rows.length === 0) return;
    try {
      const client = getClient();
      if (!client) {
        console.error(`system_logs: no client, ${rows.length} log rows lost (${this.module})`);
        return;
      }
      const { error } = await client.rpc("log_write", { _rows: rows });
      if (error) console.error(`system_logs: write failed, ${rows.length} log rows lost (${this.module}): ${error.message}`);
    } catch (err) {
      console.error(
        `system_logs: write failed, ${rows.length} log rows lost (${this.module}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private blankRow(): LogRow {
    return {
      occurred_at: this.now().toISOString(),
      severity: SEVERITY.warn,
      source: "edge",
      module: this.module,
      event: null,
      message: "",
      stack: null,
      correlation_id: this.correlationId,
      ...this.scope,
      context: {},
    };
  }
}

/** Sets x-correlation-id on a response, copying it if its headers are immutable. */
export function withCorrelationHeader(res: Response, correlationId: string): Response {
  try {
    res.headers.set("x-correlation-id", correlationId);
    return res;
  } catch {
    const headers = new Headers(res.headers);
    headers.set("x-correlation-id", correlationId);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
}

export interface RequestLogOptions {
  /** Called only when there are rows to write. */
  getClient: () => LogRpcClient | null;
  minSeverity?: Severity;
  /** Requests slower than this get a warn row. Default 5000 ms. */
  slowMs?: number;
  /** Response for an exception the handler did not catch. */
  onUnhandled?: () => Response;
  now?: () => Date;
  /**
   * When the handler logged nothing at warn or above, write one row for a refused (400, 401, 402,
   * 403, 409, 413, 422, 429: warn) or failed (5xx: error) response, with the response's own
   * `error` text. Default true. 404 and 405 are not logged.
   */
  logStatus?: boolean;
}

const REFUSED_STATUSES = new Set([400, 401, 402, 403, 409, 413, 422, 429]);

/** The `error` text of a JSON response (what the caller was told), or null. Never throws. */
export async function responseErrorText(res: Response): Promise<string | null> {
  try {
    if (!(res.headers.get("content-type") ?? "").toLowerCase().includes("json")) return null;
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len > 65536) return null;
    const text = await res.clone().text();
    if (text.length > 65536) return null;
    const body: unknown = JSON.parse(text);
    const err = body && typeof body === "object" ? (body as { error?: unknown }).error : null;
    return typeof err === "string" && err.trim() ? err.trim().slice(0, 300) : null;
  } catch {
    return null;
  }
}

/**
 * Wraps a Deno.serve handler: gives it a RequestLog, catches what it throws (error row + 500),
 * notes slow requests, writes the rows before returning, and echoes x-correlation-id.
 */
export function withRequestLog(
  module: string,
  handler: (req: Request, log: RequestLog) => Promise<Response>,
  opts: RequestLogOptions,
): (req: Request) => Promise<Response> {
  const slowMs = opts.slowMs ?? 5000;
  const now = opts.now ?? (() => new Date());
  return async (req: Request) => {
    const log = new RequestLog(module, req.headers.get("x-correlation-id"), opts.minSeverity ?? "info", now);
    const started = now().getTime();
    let res: Response;
    try {
      res = await handler(req, log);
    } catch (err) {
      log.error("Unhandled exception", { event: "request.unhandled", error: err });
      res = opts.onUnhandled
        ? opts.onUnhandled()
        : new Response(JSON.stringify({ error: "Internal server error" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
    }
    if (opts.logStatus !== false && req.method !== "OPTIONS" && log.highestSeverity < SEVERITY.warn
        && (res.status >= 500 || REFUSED_STATUSES.has(res.status))) {
      const failed = res.status >= 500;
      const reason = await responseErrorText(res);
      log.log(failed ? "error" : "warn", `Request ${failed ? "failed" : "refused"} (HTTP ${res.status})${reason ? `: ${reason}` : ""}`, {
        event: failed ? "request.failed" : "request.refused",
        context: { status: res.status, method: req.method },
      });
    }
    const ms = now().getTime() - started;
    if (ms > slowMs) log.warn("Slow request", { event: "request.slow", context: { ms, status: res.status } });
    await log.flush(opts.getClient);
    return withCorrelationHeader(res, log.correlationId);
  };
}
