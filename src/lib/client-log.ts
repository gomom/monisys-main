/**
 * Error reports from the web console to System Status → Logs (rpc log_client_event; phase 4 of
 * tasks/system-status-logs.md). Warnings and above only: render crashes, uncaught errors and
 * promise rejections, and API calls that fail with a network error, a timeout or a 5xx.
 *
 * Rules:
 *  - Never throws and never reports its own failures (no loops when the API is down).
 *  - Redacts message, stack and context with the same rules as every other log source, before
 *    anything leaves the browser. No page content, query strings, form values or user names.
 *  - At most 10 reports a minute per tab, and the same error once a minute (the server also caps
 *    30 a minute per user and merges repeats).
 *  - Company and user are added by the server from the session; nothing here can set them.
 * The sender is plugged in from main.tsx (setClientLogSender) so this module does not import the
 * Supabase client, which itself reports API failures through here.
 */
import { redactContext, redactText } from "../../supabase/functions/_shared/redact";

export type ClientSeverity = 30 | 40 | 50;

export interface ClientLogRow {
  severity: ClientSeverity;
  module: string;
  event: string | null;
  message: string;
  stack: string | null;
  correlationId: string;
  context: Record<string, unknown>;
}

export type ClientLogSender = (row: ClientLogRow) => Promise<void>;

export const CLIENT_LOG_LIMITS = { perMinute: 10, dedupMs: 60_000, message: 500, stack: 8000, contextChars: 1800 } as const;

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Path with IDs replaced, lower case, no query or hash: "/devices/9f…/x" → "/devices/:id/x". */
export function normalisePath(pathname: string): string {
  const clean = pathname.split(/[?#]/)[0] || "/";
  return clean
    .split("/")
    .map((seg) => {
      if (!seg) return seg;
      let s = seg;
      try { s = decodeURIComponent(seg); } catch { /* keep as is */ }
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /^\d+$/.test(s) || /^[0-9a-f]{16,}$/i.test(s)) return ":id";
      return s.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 40) || "-";
    })
    .join("/")
    .slice(0, 200);
}

/** Log module for a route: "/admin/system-status" → "web.admin.system-status"; "/" → "web.home". */
export function routeModule(pathname: string): string {
  const parts = normalisePath(pathname).split("/").filter((p) => p && p !== ":id").slice(0, 4);
  const mod = ["web", ...(parts.length ? parts : ["home"])].map((p) => p.replace(/[^a-z0-9_-]/g, "")).filter(Boolean).join(".");
  return mod.slice(0, 64).replace(/\.+$/, "") || "web";
}

/** Message and stack from anything that was thrown or rejected. */
export function errorParts(reason: unknown): { name: string; message: string; stack: string | null } {
  if (reason instanceof Error) {
    return { name: reason.name || "Error", message: reason.message || reason.name || "Error", stack: reason.stack ?? null };
  }
  if (typeof reason === "string") return { name: "Error", message: reason, stack: null };
  if (reason && typeof reason === "object" && "message" in reason && typeof (reason as { message: unknown }).message === "string") {
    return { name: "Error", message: (reason as { message: string }).message, stack: null };
  }
  try {
    return { name: "Error", message: `Non-error value thrown: ${JSON.stringify(reason)?.slice(0, 200) ?? String(reason)}`, stack: null };
  } catch {
    return { name: "Error", message: "Non-error value thrown", stack: null };
  }
}

/** Browser noise that says nothing about the console's own code. */
export function isNoise(message: string): boolean {
  return /ResizeObserver loop|^Script error\.?$|^AbortError\b|The user aborted a request|signal is aborted without reason/i.test(message);
}

const dedupKey = (module: string, message: string) => `${module}|${message.toLowerCase().replace(UUID_RE, "#").replace(/\d+/g, "#").slice(0, 200)}`;

const newId = (): string => {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  c?.getRandomValues?.(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

export interface ReportInput {
  severity: ClientSeverity;
  message: string;
  event?: string;
  stack?: string | null;
  /** Defaults to the current location. */
  pathname?: string;
  context?: Record<string, unknown>;
  correlationId?: string;
}

/**
 * Queues reports to the sender with dedup and a per-tab limit. Returns the reference (correlation
 * ID) shown to the user, also when the report itself was suppressed as a repeat.
 */
export class ClientLogger {
  private sender: ClientLogSender | null = null;
  private sent: number[] = [];
  private recent = new Map<string, { at: number; ref: string }>();
  private sending = 0;
  private warned = false;

  constructor(private readonly now: () => number = () => Date.now()) {}

  setSender(s: ClientLogSender | null): void {
    this.sender = s;
  }

  report(input: ReportInput): string {
    try {
      const pathname = input.pathname ?? (typeof location !== "undefined" ? location.pathname : "/");
      const module = routeModule(pathname);
      const message = redactText(input.message.trim() || "Unknown error").slice(0, CLIENT_LOG_LIMITS.message);
      const t = this.now();
      const key = dedupKey(module, message);
      const seen = this.recent.get(key);
      if (seen && t - seen.at < CLIENT_LOG_LIMITS.dedupMs) return seen.ref;
      const ref = input.correlationId ?? newId();
      this.recent.set(key, { at: t, ref });
      if (this.recent.size > 200) this.recent.delete(this.recent.keys().next().value as string);

      if (isNoise(message) || !this.sender) return ref;
      this.sent = this.sent.filter((x) => t - x < 60_000);
      if (this.sent.length >= CLIENT_LOG_LIMITS.perMinute) return ref;
      this.sent.push(t);

      let context = redactContext({
        route: normalisePath(pathname),
        online: typeof navigator !== "undefined" ? navigator.onLine : null,
        user_agent: typeof navigator !== "undefined" ? navigator.userAgent.slice(0, 160) : null,
        ...input.context,
      }) as Record<string, unknown>;
      if (JSON.stringify(context).length > CLIENT_LOG_LIMITS.contextChars) context = { route: normalisePath(pathname), _truncated: true };

      const row: ClientLogRow = {
        severity: input.severity,
        module,
        event: input.event ?? null,
        message,
        stack: input.stack ? redactText(input.stack).slice(0, CLIENT_LOG_LIMITS.stack) : null,
        correlationId: ref,
        context,
      };
      this.sending++;
      void this.sender(row)
        .catch((e: unknown) => {
          if (!this.warned) {
            this.warned = true;
            // The reason only (never the row): the report could not be stored.
            console.warn("Error report could not be sent:", e instanceof Error ? e.message : "unknown reason");
          }
        })
        .finally(() => { this.sending--; });
      return ref;
    } catch {
      return input.correlationId ?? "";
    }
  }

  /** For tests. */
  get pending(): number {
    return this.sending;
  }
}

export const clientLog = new ClientLogger();
export const setClientLogSender = (s: ClientLogSender | null) => clientLog.setSender(s);

/**
 * window "error" and "unhandledrejection" handlers. Returns a function that removes them.
 * Errors from other origins arrive as "Script error." without details and are ignored.
 */
export function installGlobalErrorHandlers(logger: ClientLogger = clientLog, target: Window = window): () => void {
  const onError = (e: ErrorEvent) => {
    const p = errorParts(e.error ?? e.message);
    logger.report({ severity: 40, event: "web.uncaught_error", message: `${p.name}: ${p.message}`, stack: p.stack,
      context: e.filename ? { source: safePath(e.filename).slice(0, 200), line: e.lineno, column: e.colno } : undefined });
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    const p = errorParts(e.reason);
    logger.report({ severity: 40, event: "web.unhandled_rejection", message: `Unhandled promise rejection: ${p.name}: ${p.message}`, stack: p.stack });
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
  };
}

function safePath(url: string): string {
  try { return new URL(url).pathname; } catch { return "/"; }
}

/** What the API fetch wrapper reports (see src/lib/apiUrl.ts). */
export interface ApiFailure {
  url: string;
  method: string;
  status: number | null;
  error: string | null;
  durationMs: number;
  correlationId: string | null;
}

/**
 * An API call that failed with a 5xx (error) or a network error / timeout (warning). The path
 * keeps the table or function name; the query string (filters, IDs) is dropped. Calls that report
 * errors are never reported themselves.
 */
export function reportApiFailure(f: ApiFailure, logger: ClientLogger = clientLog): void {
  let path = "/";
  try { path = new URL(f.url, "http://x").pathname; } catch { /* keep "/" */ }
  if (path.endsWith("/rpc/log_client_event")) return;
  if (f.status === null && typeof navigator !== "undefined" && navigator.onLine === false) return; // offline: nothing would arrive
  const what = f.status !== null ? `HTTP ${f.status}` : f.error ?? "network error";
  logger.report({
    severity: f.status !== null ? 40 : 30,
    event: f.status !== null ? "web.api_error" : "web.api_unreachable",
    message: `API ${f.method.toUpperCase()} ${normalisePath(path)} failed: ${what}`,
    correlationId: f.correlationId ?? undefined,
    context: { api_path: normalisePath(path), method: f.method.toUpperCase(), status: f.status, duration_ms: Math.round(f.durationMs) },
  });
}
