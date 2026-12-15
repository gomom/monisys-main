// Input validation for edge functions. Pure TS (no Deno/network) so Vitest can cover it.

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = <T>(error: string): Result<T> => ({ ok: false, error });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length === 0 || s.length > max || CONTROL_RE.test(s)) return null;
  return s;
}

/** Optional string: undefined/null/"" -> null; otherwise must be valid. */
function optionalString(v: unknown, max: number): Result<string | null> {
  if (v === undefined || v === null || v === "") return ok(null);
  const s = cleanString(v, max);
  return s === null ? fail(`must be a string of at most ${max} chars without control characters`) : ok(s);
}

// ---------------------------------------------------------------------------
// admin-create-user
// ---------------------------------------------------------------------------

export const APP_ROLES = ["admin", "manager", "viewer", "employee"] as const;
export type AppRole = (typeof APP_ROLES)[number];

export interface CreateUserInput {
  email: string;
  password: string;
  username: string;
  role: AppRole;
  company_id: string | null;
  department_id: string | null;
}

export function parseCreateUser(body: unknown): Result<CreateUserInput> {
  if (!isPlainObject(body)) return fail("Body must be a JSON object");

  const email = cleanString(body.email, 254)?.toLowerCase() ?? null;
  if (!email || !EMAIL_RE.test(email)) return fail("email is invalid");

  const password = body.password;
  if (typeof password !== "string") return fail("password is required");
  // bcrypt (GoTrue) truncates at 72 bytes; reject rather than silently truncate.
  const pwBytes = new TextEncoder().encode(password).length;
  if (password.length < 8 || pwBytes > 72) return fail("password must be 8-72 bytes");

  const role = body.role;
  if (typeof role !== "string" || !(APP_ROLES as readonly string[]).includes(role)) {
    return fail(`role must be one of ${APP_ROLES.join(", ")}`);
  }

  const username = optionalString(body.username, 64);
  if (!username.ok) return fail(`username ${username.error}`);

  let company_id: string | null = null;
  if (body.company_id !== undefined && body.company_id !== null && body.company_id !== "") {
    if (!isUuid(body.company_id)) return fail("company_id must be a UUID");
    company_id = body.company_id;
  }

  let department_id: string | null = null;
  if (body.department_id !== undefined && body.department_id !== null && body.department_id !== "") {
    if (!isUuid(body.department_id)) return fail("department_id must be a UUID");
    department_id = body.department_id;
  }

  return ok({
    email,
    password,
    username: username.value ?? email.split("@")[0],
    role: role as AppRole,
    company_id,
    department_id,
  });
}

// ---------------------------------------------------------------------------
// agent-ingest
// ---------------------------------------------------------------------------

export const INGEST_LIMITS = {
  maxBodyBytes: 25 * 1024 * 1024,
  maxEvents: 500,
  maxScreenshotsPerBatch: 20,
  maxScreenshotBytes: 5 * 1024 * 1024,
  maxLegacyScreenshots: 50,
  maxEventDataBytes: 16 * 1024,
  // ts is Unix seconds. Reject ms timestamps and absurd values.
  minTs: 946684800, // 2000-01-01
  futureSkewSeconds: 24 * 60 * 60,
} as const;

export interface IngestEvent {
  type: string;
  ts: number;
  data: Record<string, unknown>;
}

export interface IngestPayload {
  device_id: string;
  username: string;
  company_id: string | null;
  os: string | null;
  agent_version: string | null;
  ip_address: string | null;
  /** Version of the signed policy bundle the agent is enforcing (null = not reported). */
  policy_version: number | null;
  /** Agent's policy state: unavailable | invalid | stale | enforced (null = not reported). */
  policy_status: PolicyStatus | null;
  events: IngestEvent[];
  screenshots: { image_url: string; ts: number }[];
  rejected: { index: number; reason: string }[];
}

export const POLICY_STATUSES = ["unavailable", "invalid", "stale", "enforced"] as const;
export type PolicyStatus = (typeof POLICY_STATUSES)[number];

const DEVICE_ID_RE = /^[^/\\]+$/;
const EVENT_TYPE_RE = /^[a-z][a-z0-9_]{0,31}$/;
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;

function validTs(v: unknown, nowSec: number): v is number {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    v >= INGEST_LIMITS.minTs &&
    v <= nowSec + INGEST_LIMITS.futureSkewSeconds
  );
}

/** Rough decoded size of a base64 string. */
export function base64DecodedBytes(b64: string): number {
  const len = b64.length;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((len * 3) / 4) - pad;
}

export function parseIngest(body: unknown, nowSec = Math.floor(Date.now() / 1000)): Result<IngestPayload> {
  if (!isPlainObject(body)) return fail("Body must be a JSON object");

  const device_id = cleanString(body.device_id, 128);
  if (!device_id || !DEVICE_ID_RE.test(device_id)) return fail("device_id is required (1-128 chars, no slashes)");

  const username = cleanString(body.username, 256);
  if (!username) return fail("username is required (1-256 chars)");

  let company_id: string | null = null;
  if (body.company_id !== undefined && body.company_id !== null && body.company_id !== "") {
    if (!isUuid(body.company_id)) return fail("company_id must be a UUID");
    company_id = body.company_id;
  }

  const os = optionalString(body.os, 64);
  if (!os.ok) return fail(`os ${os.error}`);
  const agent_version = optionalString(body.agent_version, 64);
  if (!agent_version.ok) return fail(`agent_version ${agent_version.error}`);
  const ip = optionalString(body.ip_address, 45);
  if (!ip.ok || (ip.value !== null && !IP_RE.test(ip.value))) return fail("ip_address is invalid");

  let policy_version: number | null = null;
  if (body.policy_version !== undefined && body.policy_version !== null) {
    if (typeof body.policy_version !== "number" || !Number.isSafeInteger(body.policy_version) || body.policy_version < 0) {
      return fail("policy_version must be a non-negative integer");
    }
    policy_version = body.policy_version;
  }
  let policy_status: PolicyStatus | null = null;
  if (body.policy_status !== undefined && body.policy_status !== null) {
    if (typeof body.policy_status !== "string" || !(POLICY_STATUSES as readonly string[]).includes(body.policy_status)) {
      return fail(`policy_status must be one of ${POLICY_STATUSES.join(", ")}`);
    }
    policy_status = body.policy_status as PolicyStatus;
  }

  if (!Array.isArray(body.events)) return fail("events must be an array");
  if (body.events.length > INGEST_LIMITS.maxEvents) {
    return fail(`events exceeds ${INGEST_LIMITS.maxEvents} per request`);
  }

  const events: IngestEvent[] = [];
  const rejected: { index: number; reason: string }[] = [];
  let screenshotCount = 0;

  body.events.forEach((raw: unknown, index: number) => {
    if (!isPlainObject(raw)) return rejected.push({ index, reason: "not an object" });
    const type = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
    if (!EVENT_TYPE_RE.test(type)) return rejected.push({ index, reason: "invalid type" });
    if (!validTs(raw.ts, nowSec)) return rejected.push({ index, reason: "ts must be Unix seconds" });

    const data = raw.data === undefined || raw.data === null ? {} : raw.data;
    if (!isPlainObject(data)) return rejected.push({ index, reason: "data must be an object" });

    const img = data.image_base64 ?? data.image;
    if (type === "screenshot" && img !== undefined) {
      if (typeof img !== "string" || img.length === 0) {
        return rejected.push({ index, reason: "screenshot image must be a base64 string" });
      }
      if (base64DecodedBytes(img) > INGEST_LIMITS.maxScreenshotBytes) {
        return rejected.push({ index, reason: "screenshot too large" });
      }
      if (++screenshotCount > INGEST_LIMITS.maxScreenshotsPerBatch) {
        return rejected.push({ index, reason: "too many screenshots in batch" });
      }
    } else if (JSON.stringify(data).length > INGEST_LIMITS.maxEventDataBytes) {
      return rejected.push({ index, reason: "data too large" });
    }

    events.push({ type, ts: Math.floor(raw.ts as number), data });
  });

  const screenshots: { image_url: string; ts: number }[] = [];
  if (body.screenshots !== undefined && body.screenshots !== null) {
    if (!Array.isArray(body.screenshots)) return fail("screenshots must be an array");
    if (body.screenshots.length > INGEST_LIMITS.maxLegacyScreenshots) return fail("too many screenshots");
    for (const s of body.screenshots) {
      if (!isPlainObject(s) || typeof s.image_url !== "string" || !validTs(s.ts, nowSec)) {
        return fail("screenshots[] entries need image_url and ts (Unix seconds)");
      }
      let url: URL;
      try {
        url = new URL(s.image_url);
      } catch {
        return fail("screenshots[].image_url must be an https URL");
      }
      if (url.protocol !== "https:" || s.image_url.length > 2048) {
        return fail("screenshots[].image_url must be an https URL");
      }
      screenshots.push({ image_url: s.image_url, ts: Math.floor(s.ts as number) });
    }
  }

  return ok({
    device_id,
    username,
    company_id,
    os: os.value,
    agent_version: agent_version.value,
    ip_address: ip.value,
    policy_version,
    policy_status,
    events,
    screenshots,
    rejected,
  });
}

/** Storage-safe single path segment. */
export function safePathSegment(s: string): string {
  const out = s.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
  return /^\.*$/.test(out) ? "_" : out; // never "", ".", ".."
}
