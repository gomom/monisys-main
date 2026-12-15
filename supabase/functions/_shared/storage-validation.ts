// Input validation for the storage-ingest edge function. Pure TS (no Deno/network) so Vitest can
// cover it. Mirrors the honesty constraints on public.storage_events
// (supabase/migrations/20261202100000_storage_monitoring.sql); the database re-checks every rule.

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const DEVICE_ID_RE = /^[^/\\]+$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

/** Required, trimmed, bounded, no control characters. */
function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length === 0 || s.length > max || CONTROL_RE.test(s)) return null;
  return s;
}

/** undefined/null -> null; otherwise must be a valid string. */
function optionalString(v: unknown, max: number): Result<string | null> {
  if (v === undefined || v === null) return ok(null);
  const s = cleanString(v, max);
  return s === null ? fail(`must be a string of 1-${max} chars without control characters`) : ok(s);
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): v is T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v);
}

/** Strict ISO-8601 with an explicit zone. Returns epoch ms or null. */
export function parseIsoTime(v: unknown): number | null {
  if (typeof v !== "string" || v.length > 40 || !ISO_RE.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const STORAGE_LIMITS = {
  maxBodyBytes: 1024 * 1024,
  maxEvents: 500,
  maxStatuses: 200,
  maxStatusErrors: 20,
  maxStatusErrorsBytes: 7 * 1024, // column limit is 8 KB (pg_column_size); keep headroom
  maxDetailsBytes: 8 * 1024,
  maxDetailsDepth: 3,
  maxDetailsKeys: 64,
  maxDetailsStringChars: 1024,
  maxChecks: 20,
  maxChecksBytes: 7 * 1024,
  maxClaimTests: 5,
  minEventTimeMs: Date.UTC(2000, 0, 1),
  futureSkewMs: 60 * 60 * 1000,
  /** Requests per device per window (all actions); best effort, per edge isolate. */
  rateLimitRequests: 120,
  rateLimitWindowMs: 60_000,
} as const;

// ---------------------------------------------------------------------------
// Enums (keep in sync with the migration and src/lib/storage-monitoring/types.ts)
// ---------------------------------------------------------------------------

export const STORAGE_ACTIONS = ["config", "heartbeat", "events", "claim_tests", "complete_test"] as const;
export type StorageAction = (typeof STORAGE_ACTIONS)[number];

export const EVENT_SOURCES = ["endpoint_sensor", "server_audit", "reconciliation"] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];
export const OPERATIONS = ["create", "modify", "delete", "rename", "move", "read", "permission", "ownership", "copy", "reconcile"] as const;
export type Operation = (typeof OPERATIONS)[number];
export const OPERATION_BASES = ["observed", "inferred"] as const;
export const OBJECT_KINDS = ["file", "directory", "unknown"] as const;
export const ACTOR_KINDS = ["user", "service", "unknown"] as const;
export const ATTRIBUTIONS = ["verified", "reported", "unknown"] as const;
export const RESULTS = ["success", "failure", "unknown"] as const;
export const HEALTH_VALUES = ["healthy", "degraded", "error", "unknown"] as const;
export type Health = (typeof HEALTH_VALUES)[number];

/** Which target category (storage_targets.event_categories) an operation belongs to. */
export const OPERATION_CATEGORY: Readonly<Record<Operation, string>> = {
  create: "create",
  modify: "modify",
  delete: "delete",
  rename: "rename",
  move: "rename",
  read: "read",
  permission: "permission",
  ownership: "permission",
  copy: "copy",
  reconcile: "reconcile",
};

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

export interface StorageEnvelope {
  action: StorageAction;
  device_id: string;
  agent_version: string | null;
  /** Action-specific body, validated by the matching parser below. */
  body: Record<string, unknown>;
}

export function parseEnvelope(body: unknown): Result<StorageEnvelope> {
  if (!isPlainObject(body)) return fail("Body must be a JSON object");
  if (!oneOf(body.action, STORAGE_ACTIONS)) return fail(`action must be one of ${STORAGE_ACTIONS.join(", ")}`);
  const device_id = cleanString(body.device_id, 128);
  if (!device_id || !DEVICE_ID_RE.test(device_id)) return fail("device_id is required (1-128 chars, no slashes)");
  const agent_version = optionalString(body.agent_version, 64);
  if (!agent_version.ok) return fail(`agent_version ${agent_version.error}`);
  // The API key decides the tenant; a company in the payload is never trusted.
  if ("company_id" in body && body.company_id !== undefined && body.company_id !== null) {
    return fail("company_id must not be sent; the agent key determines the company");
  }
  return ok({ action: body.action, device_id, agent_version: agent_version.value, body });
}

// ---------------------------------------------------------------------------
// Heartbeat
// ---------------------------------------------------------------------------

export interface StatusError {
  code: string;
  message: string;
  at: string;
}

export interface TargetHeartbeat {
  target_id: string;
  health: Health;
  errors: StatusError[];
}

function parseStatusErrors(v: unknown, nowMs: number): Result<StatusError[]> {
  if (v === undefined || v === null) return ok([]);
  if (!Array.isArray(v)) return fail("errors must be an array");
  if (v.length > STORAGE_LIMITS.maxStatusErrors) return fail(`errors exceeds ${STORAGE_LIMITS.maxStatusErrors}`);
  const out: StatusError[] = [];
  for (const e of v) {
    if (!isPlainObject(e)) return fail("errors[] entries must be objects");
    if (typeof e.code !== "string" || !ERROR_CODE_RE.test(e.code)) return fail("errors[].code must be UPPER_SNAKE_CASE (2-64 chars)");
    const message = e.message === undefined || e.message === "" ? "" : cleanString(e.message, 500);
    if (message === null) return fail("errors[].message must be at most 500 chars without control characters");
    const at = parseIsoTime(e.at);
    if (at === null || at > nowMs + STORAGE_LIMITS.futureSkewMs) return fail("errors[].at must be an ISO timestamp, not in the future");
    out.push({ code: e.code, message, at: new Date(at).toISOString() });
  }
  if (utf8Bytes(JSON.stringify(out)) > STORAGE_LIMITS.maxStatusErrorsBytes) return fail("errors too large");
  return ok(out);
}

export function parseHeartbeat(body: Record<string, unknown>, nowMs = Date.now()): Result<TargetHeartbeat[]> {
  if (!Array.isArray(body.statuses)) return fail("statuses must be an array");
  if (body.statuses.length > STORAGE_LIMITS.maxStatuses) return fail(`statuses exceeds ${STORAGE_LIMITS.maxStatuses}`);
  const seen = new Set<string>();
  const out: TargetHeartbeat[] = [];
  for (const s of body.statuses) {
    if (!isPlainObject(s)) return fail("statuses[] entries must be objects");
    if (!isUuid(s.target_id)) return fail("statuses[].target_id must be a UUID");
    const id = s.target_id.toLowerCase();
    if (seen.has(id)) return fail("statuses[].target_id must be unique");
    seen.add(id);
    if (!oneOf(s.health, HEALTH_VALUES)) return fail(`statuses[].health must be one of ${HEALTH_VALUES.join(", ")}`);
    const errors = parseStatusErrors(s.errors, nowMs);
    if (!errors.ok) return fail(`statuses[${out.length}].${errors.error}`);
    // A sensor cannot claim "healthy" while reporting errors.
    const health: Health = s.health === "healthy" && errors.value.length > 0 ? "degraded" : s.health;
    out.push({ target_id: id, health, errors: errors.value });
  }
  return ok(out);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

export interface StorageEventInput {
  /** Agent-generated idempotency key; becomes the row id so retries do not duplicate. */
  id: string;
  target_id: string;
  occurred_at: string;
  event_source: EventSource;
  operation: Operation;
  operation_basis: (typeof OPERATION_BASES)[number];
  object_path: string;
  object_kind: (typeof OBJECT_KINDS)[number];
  dest_path: string | null;
  actor: string | null;
  actor_kind: (typeof ACTOR_KINDS)[number];
  attribution: (typeof ATTRIBUTIONS)[number];
  result: (typeof RESULTS)[number];
  trace_id: string | null;
  correlation_id: string | null;
  details: Record<string, unknown>;
}

export interface ParsedEvents {
  events: StorageEventInput[];
  rejected: { index: number; reason: string }[];
}

const EVENT_KEYS = new Set([
  "id", "target_id", "occurred_at", "event_source", "operation", "operation_basis", "object_path", "object_kind",
  "dest_path", "actor", "actor_kind", "attribution", "result", "trace_id", "correlation_id", "details",
]);

/**
 * Keys that suggest file contents rather than metadata. Storage events are metadata only; anything
 * that looks like a payload is refused instead of stored (and possibly retained for months).
 */
const CONTENT_KEY_RE = /(^|_)(content|contents|body|payload|data|raw|text|preview|snippet|excerpt|blob|base64|sample)($|_)/i;

/** Returns null when the details object is acceptable, otherwise the reason it is not. */
export function checkDetails(v: unknown): string | null {
  if (!isPlainObject(v)) return "details must be an object";
  if (utf8Bytes(JSON.stringify(v)) > STORAGE_LIMITS.maxDetailsBytes) return "details exceeds 8 KB";
  let keys = 0;
  const walk = (node: unknown, depth: number): string | null => {
    if (typeof node === "string") return node.length > STORAGE_LIMITS.maxDetailsStringChars ? "details string values are limited to 1024 chars (metadata only, never file contents)" : null;
    if (node === null || typeof node === "number" || typeof node === "boolean") return null;
    if (depth >= STORAGE_LIMITS.maxDetailsDepth) return "details nesting is too deep";
    if (Array.isArray(node)) {
      for (const x of node) {
        const r = walk(x, depth + 1);
        if (r) return r;
      }
      return null;
    }
    if (isPlainObject(node)) {
      for (const [k, x] of Object.entries(node)) {
        if (++keys > STORAGE_LIMITS.maxDetailsKeys) return "details has too many keys";
        if (CONTENT_KEY_RE.test(k)) return `details.${k.slice(0, 40)} looks like file contents; only metadata is accepted`;
        const r = walk(x, depth + 1);
        if (r) return r;
      }
      return null;
    }
    return "details contains an unsupported value";
  };
  return walk(v, 0);
}

/**
 * Honesty rules (same as the table constraints). Returns null when the event is consistent.
 *   copy           => operation_basis = inferred (no source observes a copy directly)
 *   reconciliation => attribution = unknown (a scan cannot know who changed a file)
 *   verified       => only from server_audit (the storage server's own record)
 *   unknown        => no named actor
 */
export function honestyViolation(e: Pick<StorageEventInput, "operation" | "operation_basis" | "event_source" | "attribution" | "actor" | "actor_kind">): string | null {
  if (e.operation === "copy" && e.operation_basis !== "inferred") return "copy events must have operation_basis 'inferred'";
  if (e.event_source === "reconciliation" && e.attribution !== "unknown") return "reconciliation events must have attribution 'unknown'";
  if (e.attribution === "verified" && e.event_source !== "server_audit") return "attribution 'verified' is only accepted from server_audit";
  if (e.attribution === "unknown" && e.actor !== null && e.actor_kind !== "unknown") return "an unattributed event cannot name a user or service actor";
  if (e.attribution !== "unknown" && e.actor === null) return "attributed events must name the actor";
  return null;
}

function parseEvent(raw: unknown, nowMs: number): Result<StorageEventInput> {
  if (!isPlainObject(raw)) return fail("not an object");
  for (const k of Object.keys(raw)) {
    if (!EVENT_KEYS.has(k)) return fail(`unknown field ${k.slice(0, 40)}`);
  }
  if (!isUuid(raw.id)) return fail("id must be a UUID (idempotency key)");
  if (!isUuid(raw.target_id)) return fail("target_id must be a UUID");
  const t = parseIsoTime(raw.occurred_at);
  if (t === null) return fail("occurred_at must be an ISO timestamp with zone");
  if (t < STORAGE_LIMITS.minEventTimeMs) return fail("occurred_at is too old");
  if (t > nowMs + STORAGE_LIMITS.futureSkewMs) return fail("occurred_at is in the future (check the sensor clock)");
  if (!oneOf(raw.event_source, EVENT_SOURCES)) return fail("invalid event_source");
  if (!oneOf(raw.operation, OPERATIONS)) return fail("invalid operation");
  if (!oneOf(raw.operation_basis, OPERATION_BASES)) return fail("invalid operation_basis");
  // Paths are kept verbatim (no trim): they are evidence.
  if (typeof raw.object_path !== "string" || raw.object_path.length < 1 || raw.object_path.length > 4096 || CONTROL_RE.test(raw.object_path)) {
    return fail("object_path must be 1-4096 chars without control characters");
  }
  let dest_path: string | null = null;
  if (raw.dest_path !== undefined && raw.dest_path !== null) {
    if (typeof raw.dest_path !== "string" || raw.dest_path.length < 1 || raw.dest_path.length > 4096 || CONTROL_RE.test(raw.dest_path)) {
      return fail("dest_path must be 1-4096 chars without control characters");
    }
    dest_path = raw.dest_path;
  }
  const object_kind = raw.object_kind === undefined ? "unknown" : raw.object_kind;
  if (!oneOf(object_kind, OBJECT_KINDS)) return fail("invalid object_kind");
  const actor = optionalString(raw.actor, 256);
  if (!actor.ok) return fail(`actor ${actor.error}`);
  const actor_kind = raw.actor_kind === undefined ? "unknown" : raw.actor_kind;
  if (!oneOf(actor_kind, ACTOR_KINDS)) return fail("invalid actor_kind");
  if (!oneOf(raw.attribution, ATTRIBUTIONS)) return fail("invalid attribution");
  const result = raw.result === undefined ? "unknown" : raw.result;
  if (!oneOf(result, RESULTS)) return fail("invalid result");
  const trace_id = optionalString(raw.trace_id, 128);
  if (!trace_id.ok) return fail(`trace_id ${trace_id.error}`);
  const correlation_id = optionalString(raw.correlation_id, 128);
  if (!correlation_id.ok) return fail(`correlation_id ${correlation_id.error}`);
  const details = raw.details === undefined || raw.details === null ? {} : raw.details;
  const detailsProblem = checkDetails(details);
  if (detailsProblem) return fail(detailsProblem);

  const e: StorageEventInput = {
    id: raw.id.toLowerCase(),
    target_id: raw.target_id.toLowerCase(),
    occurred_at: new Date(t).toISOString(),
    event_source: raw.event_source,
    operation: raw.operation,
    operation_basis: raw.operation_basis,
    object_path: raw.object_path,
    object_kind,
    dest_path,
    actor: actor.value,
    actor_kind,
    attribution: raw.attribution,
    result,
    trace_id: trace_id.value,
    correlation_id: correlation_id.value,
    details: details as Record<string, unknown>,
  };
  const honesty = honestyViolation(e);
  return honesty ? fail(honesty) : ok(e);
}

/** Batch-level problems fail the request; per-event problems reject only that event. */
export function parseEvents(body: Record<string, unknown>, nowMs = Date.now()): Result<ParsedEvents> {
  if (!Array.isArray(body.events)) return fail("events must be an array");
  if (body.events.length > STORAGE_LIMITS.maxEvents) return fail(`events exceeds ${STORAGE_LIMITS.maxEvents} per request`);
  const events: StorageEventInput[] = [];
  const rejected: { index: number; reason: string }[] = [];
  const ids = new Set<string>();
  body.events.forEach((raw: unknown, index: number) => {
    const r = parseEvent(raw, nowMs);
    if (!r.ok) return rejected.push({ index, reason: r.error });
    if (ids.has(r.value.id)) return rejected.push({ index, reason: "duplicate id in batch" });
    ids.add(r.value.id);
    events.push(r.value);
  });
  return ok({ events, rejected });
}

/** What the server knows about a target, used to check an event against its configuration. */
export interface TargetFacts {
  event_source: string;
  event_categories: readonly string[];
}

/** Server-side check of a validated event against the target it claims to belong to. */
export function targetMismatch(e: Pick<StorageEventInput, "event_source" | "operation">, t: TargetFacts): string | null {
  if (e.event_source !== t.event_source) return `target is configured for ${t.event_source}, not ${e.event_source}`;
  if (!t.event_categories.includes(OPERATION_CATEGORY[e.operation])) return `category ${OPERATION_CATEGORY[e.operation]} is not enabled on this target`;
  return null;
}

// ---------------------------------------------------------------------------
// Connection tests
// ---------------------------------------------------------------------------

export interface TestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface TestCompletion {
  test_id: string;
  status: "passed" | "failed";
  checks: TestCheck[];
}

export function parseTestCompletion(body: Record<string, unknown>): Result<TestCompletion> {
  if (!isUuid(body.test_id)) return fail("test_id must be a UUID");
  if (body.status !== "passed" && body.status !== "failed") return fail("status must be passed or failed");
  if (!Array.isArray(body.checks) || body.checks.length === 0) return fail("checks must be a non-empty array");
  if (body.checks.length > STORAGE_LIMITS.maxChecks) return fail(`checks exceeds ${STORAGE_LIMITS.maxChecks}`);
  const checks: TestCheck[] = [];
  for (const c of body.checks) {
    if (!isPlainObject(c)) return fail("checks[] entries must be objects");
    const name = cleanString(c.name, 120);
    if (!name) return fail("checks[].name must be 1-120 chars");
    if (typeof c.ok !== "boolean") return fail("checks[].ok must be a boolean");
    const detail = c.detail === undefined || c.detail === "" ? "" : cleanString(c.detail, 500);
    if (detail === null) return fail("checks[].detail must be at most 500 chars without control characters");
    checks.push({ name, ok: c.ok, detail });
  }
  if (utf8Bytes(JSON.stringify(checks)) > STORAGE_LIMITS.maxChecksBytes) return fail("checks too large");
  // The verdict must follow from the checks: no "passed" with a failing check, no "failed" with none.
  const allOk = checks.every((c) => c.ok);
  if ((body.status === "passed") !== allOk) return fail("status must be passed exactly when every check is ok");
  return ok({ test_id: body.test_id.toLowerCase(), status: body.status, checks });
}

/**
 * Subset of a test request's config handed to the sensor. The config is the admin's unsaved form;
 * only what the sensor needs to run the checks leaves the server.
 */
const TEST_CONFIG_KEYS = ["target_type", "path", "server", "share_or_export", "sub_path", "event_source", "recursive", "credential_ref"] as const;

export function testConfigForSensor(config: unknown): Record<string, unknown> {
  if (!isPlainObject(config)) return {};
  const out: Record<string, unknown> = {};
  for (const k of TEST_CONFIG_KEYS) {
    const v = config[k];
    if (typeof v === "string" && v.length <= 1024 && !CONTROL_RE.test(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rate limiting (best effort: per edge isolate, resets on cold start)
// ---------------------------------------------------------------------------

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly limit: number, private readonly windowMs: number, private readonly maxKeys = 10_000) {}

  /** Records a hit and returns whether it is within the limit. */
  allow(key: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    this.hits.delete(key); // re-insert to keep Map order = least recently used first
    this.hits.set(key, recent);
    if (this.hits.size > this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    return true;
  }
}
