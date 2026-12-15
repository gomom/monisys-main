// Validation for log rows shipped from the server's own containers (deploy/logship), phase 6 of
// tasks/system-status-logs.md. Pure TS so it is unit-testable.
//
// The shipper is trusted only to describe its containers: source is always "infra", and company,
// device, actor and correlation are never taken from it (infra rows are platform-wide, so only
// platform admins see them). Only warnings and worse are accepted.

export const INFRA_LIMITS = { maxRows: 200, maxBytes: 512 * 1024, message: 2000, contextChars: 2000, maxRepeat: 100_000 } as const;

const MODULE_RE = /^infra(\.[a-z0-9_-]{1,40}){1,3}$/;
const EVENT_RE = /^infra\.[a-z0-9_]{1,40}$/;
const SEVERITY: Record<string, number> = { warn: 30, warning: 30, error: 40, critical: 50 };

export interface InfraRow {
  occurred_at: string;
  severity: number;
  source: "infra";
  module: string;
  event: string | null;
  message: string;
  repeat: number;
  context: Record<string, unknown>;
}

export interface InfraParse {
  rows: InfraRow[];
  rejected: number;
  errors: string[];
}

/** Body `{ rows: [...] }` → rows for log_write. Throws only for a body that is not that shape. */
export function parseInfraRows(body: unknown, now: Date = new Date()): InfraParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Body must be a JSON object");
  const list = (body as { rows?: unknown }).rows;
  if (!Array.isArray(list)) throw new Error("rows must be an array");
  if (list.length === 0) throw new Error("rows must not be empty");
  if (list.length > INFRA_LIMITS.maxRows) throw new Error(`At most ${INFRA_LIMITS.maxRows} rows per request`);

  const out: InfraParse = { rows: [], rejected: 0, errors: [] };
  const reject = (i: number, why: string) => {
    out.rejected++;
    if (out.errors.length < 5) out.errors.push(`row ${i}: ${why}`);
  };
  const earliest = now.getTime() - 24 * 3600_000;
  const latest = now.getTime() + 5 * 60_000;

  list.forEach((raw, i) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return reject(i, "not an object");
    const r = raw as Record<string, unknown>;

    const sev = typeof r.severity === "number" ? r.severity : SEVERITY[String(r.severity ?? "").toLowerCase()];
    if (sev !== 30 && sev !== 40 && sev !== 50) return reject(i, "severity must be warn, error or critical");

    const module = typeof r.module === "string" ? r.module : "";
    if (!MODULE_RE.test(module)) return reject(i, "module must be infra.<service>[.<part>]");

    const message = typeof r.message === "string" ? r.message.trim().slice(0, INFRA_LIMITS.message) : "";
    if (!message) return reject(i, "message is required");

    const t = typeof r.occurred_at === "string" ? Date.parse(r.occurred_at) : NaN;
    if (!Number.isFinite(t)) return reject(i, "occurred_at must be an ISO time");
    // Older than a day or in the future: stored with the server's time, the original kept in context.
    const inWindow = t >= earliest && t <= latest;

    const event = typeof r.event === "string" && EVENT_RE.test(r.event) ? r.event : null;
    const repeat = typeof r.repeat === "number" && Number.isInteger(r.repeat)
      ? Math.min(Math.max(r.repeat, 1), INFRA_LIMITS.maxRepeat) : 1;

    let context: Record<string, unknown> = {};
    if (r.context && typeof r.context === "object" && !Array.isArray(r.context)) {
      context = r.context as Record<string, unknown>;
      let size = Infinity;
      try { size = JSON.stringify(context).length; } catch { /* cyclic: dropped below */ }
      if (size > INFRA_LIMITS.contextChars) context = { _dropped: "context over 2000 characters" };
    }
    if (!inWindow) context = { ...context, original_time: new Date(t).toISOString() };

    out.rows.push({
      occurred_at: inWindow ? new Date(t).toISOString() : now.toISOString(),
      severity: sev, source: "infra", module, event, message, repeat, context,
    });
  });
  return out;
}
