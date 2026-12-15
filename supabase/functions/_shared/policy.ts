// DLP policy schema, validation, evaluation and canonical serialisation.
// Validation mirrors public.dlp_conditions_valid() and the dlp_policies CHECKs
// (migration 20261130100400). The agent-compatible subset is documented in
// docs/policy-agent-subset.md; agents must implement exactly these semantics.

export const POLICY_ACTIONS = ["monitor", "notify", "warn", "block", "quarantine"] as const;
export type PolicyAction = (typeof POLICY_ACTIONS)[number];
export const POLICY_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type PolicySeverity = (typeof POLICY_SEVERITIES)[number];
export const SCOPE_TYPES = ["company", "department", "device", "user"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];
export const DESTINATIONS = ["removable_media", "web", "cloud_storage", "email", "print", "network_share"] as const;

const LIST_KEYS = ["apps", "domains", "file_types", "event_types", "data_classes", "destinations"] as const;
type ListKey = (typeof LIST_KEYS)[number];

export interface PolicyConditions {
  apps?: string[];
  domains?: string[];
  file_types?: string[];
  event_types?: string[];
  data_classes?: string[];
  destinations?: string[];
  removable_media?: boolean;
}

export interface DlpPolicy {
  id: string;
  name: string;
  priority: number;
  scope_type: ScopeType;
  scope_ids: string[];
  conditions: PolicyConditions;
  action: PolicyAction;
  severity: PolicySeverity;
  version: number;
  effective_from: string | null;
  effective_to: string | null;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const ELEMENT_RULES: Record<ListKey, (s: string) => boolean> = {
  apps: (s) => s.length >= 1 && s.length <= 256,
  domains: (s) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(s) && s.length <= 256,
  file_types: (s) => /^[a-z0-9]{1,16}$/.test(s),
  event_types: (s) => /^[a-z][a-z0-9_]{0,31}$/.test(s),
  data_classes: (s) => /^[a-z][a-z0-9_]{0,63}$/.test(s),
  destinations: (s) => (DESTINATIONS as readonly string[]).includes(s),
};

/** Reject unknown keys, wrong types, empty or oversized lists. Lower-cases list values. */
export function validateConditions(input: unknown): Result<PolicyConditions> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, error: "conditions must be an object" };
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length === 0) return { ok: false, error: "at least one condition is required" };
  const out: PolicyConditions = {};
  for (const [k, v] of entries) {
    if (k === "removable_media") {
      if (typeof v !== "boolean") return { ok: false, error: "removable_media must be true or false" };
      out.removable_media = v;
      continue;
    }
    if (!(LIST_KEYS as readonly string[]).includes(k)) return { ok: false, error: `unknown condition "${k}"` };
    if (!Array.isArray(v) || v.length === 0 || v.length > 100) return { ok: false, error: `${k} must be a list of 1-100 values` };
    const vals: string[] = [];
    for (const el of v) {
      if (typeof el !== "string") return { ok: false, error: `${k} values must be strings` };
      const s = el.trim().toLowerCase().replace(/^\./, "");
      if (!ELEMENT_RULES[k as ListKey](s)) return { ok: false, error: `invalid ${k} value "${el.slice(0, 40)}"` };
      vals.push(s);
    }
    out[k as ListKey] = [...new Set(vals)];
  }
  return { ok: true, value: out };
}

/** Actions the agents can enforce reliably; anything else is refused instead of over-promised. */
export function enforceabilityError(action: string, c: PolicyConditions): string | null {
  if (!(POLICY_ACTIONS as readonly string[]).includes(action)) {
    return action === "require_approval"
      ? "require_approval is not supported: no agent can hold a transfer pending approval yet"
      : `unknown action "${action}"`;
  }
  if (action === "block" && c.removable_media !== true) {
    return "block is only enforceable for removable media (set removable_media: true)";
  }
  if (action === "quarantine" && (c.removable_media !== true || !c.file_types?.length)) {
    return "quarantine is only enforceable for files written to removable media (removable_media + file_types)";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export interface EventSignals {
  event_type: string;
  app: string | null;
  domain: string | null;
  file_type: string | null;
  /** "extension" until the inspection service supplies a detected type (roadmap Phase 6). */
  file_type_source: "detected" | "extension" | null;
  removable: boolean;
  destinations: string[];
  data_classes: string[];
}

export interface EvalContext {
  device_id: string;
  username: string | null;
  department_id: string | null;
  at: Date;
}

const s = (v: unknown, max = 512): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

function extOf(name: string | null): string | null {
  if (!name) return null;
  const base = name.split(/[\\/]/).pop() ?? "";
  const i = base.lastIndexOf(".");
  if (i <= 0 || i === base.length - 1) return null;
  const ext = base.slice(i + 1).toLowerCase();
  return /^[a-z0-9]{1,16}$/.test(ext) ? ext : null;
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** Map a stored/ingested event to the signals policies can match on. */
export function eventSignals(type: string, data: Record<string, unknown>): EventSignals {
  const eventType = type === "app" ? "app_usage" : type === "web" ? "web_activity" : type;
  const url = s(data.url, 2048);
  const domain = (s(data.domain, 256)?.toLowerCase() ?? hostOf(url)) || null;
  const detected = s(data.detected_type, 16)?.toLowerCase() ?? null;
  const fileType = detected ?? extOf(s(data.file_name) ?? s(data.path, 2048));
  const removable = eventType === "usb" || Boolean(s(data.usb_mount_point)) || data.removable === true;
  const destinations = new Set<string>();
  if (removable) destinations.add("removable_media");
  if (domain) destinations.add("web");
  if (eventType === "print") destinations.add("print");
  const classes = Array.isArray(data.data_classes)
    ? data.data_classes.filter((c): c is string => typeof c === "string").map((c) => c.toLowerCase()).slice(0, 50)
    : [];
  return {
    event_type: eventType,
    app: s(data.app_name ?? data.app ?? data.opened_by ?? data.browser, 256)?.toLowerCase() ?? null,
    domain,
    file_type: fileType,
    file_type_source: detected ? "detected" : fileType ? "extension" : null,
    removable,
    destinations: [...destinations],
    data_classes: classes,
  };
}

function inScope(p: DlpPolicy, ctx: EvalContext): boolean {
  switch (p.scope_type) {
    case "company":
      return true;
    case "device":
      return p.scope_ids.includes(ctx.device_id);
    case "user":
      return ctx.username !== null && p.scope_ids.includes(ctx.username);
    case "department":
      return ctx.department_id !== null && p.scope_ids.includes(ctx.department_id);
  }
}

function effective(p: DlpPolicy, at: Date): boolean {
  const t = at.getTime();
  if (p.effective_from && t < Date.parse(p.effective_from)) return false;
  if (p.effective_to && t >= Date.parse(p.effective_to)) return false;
  return true;
}

const domainMatch = (pattern: string, domain: string) => domain === pattern || domain.endsWith("." + pattern);

/** All specified conditions must hold (AND); each list is any-of (OR). */
export function conditionsMatch(c: PolicyConditions, sig: EventSignals): boolean {
  if (c.event_types && !c.event_types.includes(sig.event_type)) return false;
  if (c.apps && !(sig.app && c.apps.some((a) => sig.app === a || sig.app!.includes(a)))) return false;
  if (c.domains && !(sig.domain && c.domains.some((d) => domainMatch(d, sig.domain!)))) return false;
  if (c.file_types && !(sig.file_type && c.file_types.includes(sig.file_type))) return false;
  if (c.removable_media !== undefined && c.removable_media !== sig.removable) return false;
  if (c.destinations && !c.destinations.some((d) => sig.destinations.includes(d))) return false;
  if (c.data_classes && !c.data_classes.some((d) => sig.data_classes.includes(d))) return false;
  return true;
}

export interface PolicyMatch {
  policy_id: string;
  policy_version: number;
  action: PolicyAction;
  severity: PolicySeverity;
}

/** Matching policies in priority order (lowest number first); the first one is the decision. */
export function evaluate(policies: readonly DlpPolicy[], sig: EventSignals, ctx: EvalContext): PolicyMatch[] {
  return policies
    .filter((p) => inScope(p, ctx) && effective(p, ctx.at) && conditionsMatch(p.conditions, sig))
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    .map((p) => ({ policy_id: p.id, policy_version: p.version, action: p.action, severity: p.severity }));
}

/** Narrow DB rows; rows that fail validation are dropped (and reported by the caller). */
export function toPolicies(rows: unknown): { policies: DlpPolicy[]; invalid: string[] } {
  const policies: DlpPolicy[] = [];
  const invalid: string[] = [];
  if (!Array.isArray(rows)) return { policies, invalid };
  for (const r of rows) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    const cond = validateConditions(o.conditions);
    const action = String(o.action);
    if (
      !id || !cond.ok || enforceabilityError(action, cond.ok ? cond.value : {}) !== null ||
      !(SCOPE_TYPES as readonly string[]).includes(String(o.scope_type)) ||
      !(POLICY_SEVERITIES as readonly string[]).includes(String(o.severity)) ||
      typeof o.priority !== "number" || typeof o.version !== "number"
    ) {
      invalid.push(id || "(unknown)");
      continue;
    }
    policies.push({
      id,
      name: String(o.name ?? ""),
      priority: o.priority,
      scope_type: o.scope_type as ScopeType,
      scope_ids: Array.isArray(o.scope_ids) ? o.scope_ids.filter((x): x is string => typeof x === "string") : [],
      conditions: cond.value,
      action: action as PolicyAction,
      severity: o.severity as PolicySeverity,
      version: o.version,
      effective_from: typeof o.effective_from === "string" ? o.effective_from : null,
      effective_to: typeof o.effective_to === "string" ? o.effective_to : null,
    });
  }
  return { policies, invalid };
}

/** Deterministic JSON: object keys sorted, no whitespace. This exact string is what gets signed. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("non-finite number in canonical JSON");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}
