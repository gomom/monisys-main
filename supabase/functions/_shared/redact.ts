// Redaction for system_logs rows. Pure TS (no Deno APIs) so it is unit-testable.
// The same rules, in the same order, live in public.log_redact (latest: migration 20261212110000)
// and in monisys_agent/redact.py. All three are checked against redact-vectors.json.
// Never log window titles, URLs being visited, screenshots or file contents at all: those are
// monitoring data, not diagnostics. Redaction is the safety net, not permission.

const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[jwt]"],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[redacted]"],
  [/(x-api-key["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, "$1[redacted]"],
  [/msk_[A-Za-z0-9_-]{8,}/g, "msk_[redacted]"],
  [/((password|passwd|pwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, "$1[redacted]"],
  [/(https?:\/\/[^\s?#"']+)\?[^\s#"']*/gi, "$1?[redacted]"],
  // Bounded (RFC lengths): an unbounded local part makes this quadratic on long text.
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}/g, "[email]"],
  [/([A-Za-z]:\\{1,2}Users\\{1,2}|\/Users\/|\/home\/)[^\\/\s"']+/gi, "$1[user]"],
];

/** Context keys whose values are dropped whatever they contain. */
const SECRET_KEY_RE = /^(password|passwd|pwd|secret|token|access_token|refresh_token|api[_-]?key|x-api-key|authorization|cookie|set-cookie)$/i;

const MAX_DEPTH = 6;
const MAX_KEYS = 50;
const MAX_ARRAY = 50;
const MAX_STRING = 1000;

export function redactText(input: string): string {
  let s = input;
  for (const [re, replacement] of RULES) s = s.replace(re, replacement);
  return s;
}

/**
 * Redacted, bounded copy of a context value: secret-named keys dropped, strings redacted and cut
 * to 1000 chars, at most 50 keys / 50 items per level and 6 levels deep. Functions, symbols and
 * bigints become strings; non-finite numbers become null. Never throws.
 */
export function redactContext(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return redactText(value).slice(0, MAX_STRING);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (depth >= MAX_DEPTH) return "[depth]";
  if (Array.isArray(value)) return value.slice(0, MAX_ARRAY).map((v) => redactContext(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let n = 0;
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (n++ >= MAX_KEYS) {
        out._truncated = true;
        break;
      }
      out[k] = SECRET_KEY_RE.test(k) ? "[redacted]" : redactContext(v, depth + 1);
    }
    return out;
  }
  return redactText(String(value)).slice(0, MAX_STRING);
}
