// Privacy rules applied by agent-ingest BEFORE anything is persisted.
// Matching semantics are identical to public.text_matches() in the database
// (migration 20261130100200): exact / contains / prefix / domain_suffix, case-insensitive,
// no regular expressions.

export const PRIVACY_FIELDS = ["window_title", "url", "domain", "search_query", "file_path"] as const;
export type PrivacyField = (typeof PRIVACY_FIELDS)[number];
export const MATCH_TYPES = ["exact", "contains", "prefix", "domain_suffix"] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

export interface PrivacyRule {
  field: PrivacyField;
  match_type: MatchType;
  pattern: string;
  action: "redact" | "exclude";
}

export const REDACTED = "[redacted]";

/** Event payload keys that carry each protected field. */
const FIELD_KEYS: Record<PrivacyField, readonly string[]> = {
  window_title: ["title", "window_title"],
  url: ["url"],
  domain: ["domain"],
  search_query: ["query"],
  file_path: ["path", "old_path", "file_name", "old_name"],
};

/** Redacting a domain also hides values that reveal it. */
const DOMAIN_COUPLED_KEYS = ["url", "title", "window_title"] as const;

export function textMatches(matchType: string, pattern: string, value: string | null | undefined): boolean {
  if (!pattern || value === null || value === undefined) return false;
  const v = value.toLowerCase();
  const p = pattern.toLowerCase();
  switch (matchType) {
    case "exact":
      return v === p;
    case "contains":
      return v.includes(p);
    case "prefix":
      return v.startsWith(p);
    case "domain_suffix":
      return v === p || v.endsWith("." + p);
    default:
      return false;
  }
}

/** Host of an http(s)/other URL, lower-cased; null when not parseable. */
export function hostOf(url: unknown): string | null {
  if (typeof url !== "string" || url.length === 0 || url.length > 4096) return null;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

/** Narrow untrusted rows from the database to well-formed rules; malformed rows are dropped. */
export function toPrivacyRules(rows: unknown): PrivacyRule[] {
  if (!Array.isArray(rows)) return [];
  const out: PrivacyRule[] = [];
  for (const r of rows) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (
      typeof o.field === "string" && (PRIVACY_FIELDS as readonly string[]).includes(o.field) &&
      typeof o.match_type === "string" && (MATCH_TYPES as readonly string[]).includes(o.match_type) &&
      typeof o.pattern === "string" && o.pattern.trim().length > 0 &&
      (o.action === "redact" || o.action === "exclude")
    ) {
      out.push({
        field: o.field as PrivacyField,
        match_type: o.match_type as MatchType,
        pattern: o.pattern.trim(),
        action: o.action,
      });
    }
  }
  return out;
}

export type PrivacyOutcome =
  | { keep: false }
  | { keep: true; data: Record<string, unknown>; redacted: PrivacyField[] };

/**
 * Apply rules to one event payload. Returns a new object (input is not mutated).
 * `exclude` wins over `redact`. Redacted events carry `_redacted: [fields]` so the console
 * can show that something was removed.
 */
export function applyPrivacyRules(data: Record<string, unknown>, rules: readonly PrivacyRule[]): PrivacyOutcome {
  if (rules.length === 0) return { keep: true, data, redacted: [] };

  const values = (field: PrivacyField): string[] => {
    const vals: string[] = [];
    for (const k of FIELD_KEYS[field]) {
      const v = data[k];
      if (typeof v === "string" && v.length > 0) vals.push(v);
    }
    if (field === "domain") {
      const h = hostOf(data.url);
      if (h) vals.push(h);
    }
    return vals;
  };

  const toRedact = new Set<PrivacyField>();
  for (const rule of rules) {
    const hit = values(rule.field).some((v) => textMatches(rule.match_type, rule.pattern, v));
    if (!hit) continue;
    if (rule.action === "exclude") return { keep: false };
    toRedact.add(rule.field);
  }
  if (toRedact.size === 0) return { keep: true, data, redacted: [] };

  const out: Record<string, unknown> = { ...data };
  for (const field of toRedact) {
    for (const k of FIELD_KEYS[field]) if (k in out) out[k] = REDACTED;
    if (field === "domain") for (const k of DOMAIN_COUPLED_KEYS) if (k in out) out[k] = REDACTED;
    if (field === "url" && "domain" in out) {
      // Keep the domain for categorisation unless a domain rule also matched.
      out.domain = toRedact.has("domain") ? REDACTED : out.domain;
    }
  }
  // The free-text summary often repeats the title/URL.
  if ("message" in out) out.message = REDACTED;
  const redacted = [...toRedact].sort();
  out._redacted = redacted;
  return { keep: true, data: out, redacted };
}
