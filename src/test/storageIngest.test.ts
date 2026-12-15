import { describe, it, expect } from "vitest";
import {
  checkDetails,
  honestyViolation,
  parseEnvelope,
  parseEvents,
  parseHeartbeat,
  parseIsoTime,
  parseTestCompletion,
  SlidingWindowLimiter,
  STORAGE_LIMITS,
  targetMismatch,
  testConfigForSensor,
} from "../../supabase/functions/_shared/storage-validation";

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const TARGET = "8f14e45f-ceea-4e7a-9c3b-2a1d5e6f7a8b";
const EVENT_ID = "1b4e28ba-2fa1-41d2-883f-0016d3cca427";

const baseEvent = {
  id: EVENT_ID,
  target_id: TARGET,
  occurred_at: "2026-12-02T11:59:00.000Z",
  event_source: "endpoint_sensor",
  operation: "modify",
  operation_basis: "observed",
  object_path: "D:\\Finance\\Q4.xlsx",
  object_kind: "file",
  actor: "CORP\\alice",
  actor_kind: "user",
  attribution: "reported",
};

const one = (e: Record<string, unknown>) => parseEvents({ events: [e] }, NOW);

describe("parseEnvelope", () => {
  const base = { action: "heartbeat", device_id: "LAPTOP-1", statuses: [] };

  it("accepts a valid envelope and keeps the action body", () => {
    const r = parseEnvelope({ ...base, agent_version: "4.1.0-win" });
    expect(r.ok && r.value).toMatchObject({ action: "heartbeat", device_id: "LAPTOP-1", agent_version: "4.1.0-win" });
  });

  it.each([
    [null, /JSON object/],
    [{ ...base, action: "drop_tables" }, /action must be one of/],
    [{ ...base, device_id: "../other" }, /device_id/],
    [{ ...base, device_id: "" }, /device_id/],
    [{ ...base, device_id: "a\u0000b" }, /device_id/],
    [{ ...base, agent_version: "x".repeat(65) }, /agent_version/],
    // Tenant comes from the key; a payload company is refused rather than silently trusted.
    [{ ...base, company_id: TARGET }, /company_id must not be sent/],
  ])("rejects %#", (body, err) => {
    const r = parseEnvelope(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(err);
  });
});

describe("parseHeartbeat", () => {
  it("normalizes ids and accepts known health values", () => {
    const r = parseHeartbeat({ statuses: [{ target_id: TARGET.toUpperCase(), health: "healthy" }] }, NOW);
    expect(r).toEqual({ ok: true, value: [{ target_id: TARGET, health: "healthy", errors: [] }] });
  });

  it("downgrades healthy to degraded when errors are reported", () => {
    const r = parseHeartbeat({
      statuses: [{ target_id: TARGET, health: "healthy", errors: [{ code: "NOTIFY_OVERFLOW", message: "lost events", at: "2026-12-02T11:00:00+00:00" }] }],
    }, NOW);
    expect(r.ok && r.value[0]).toMatchObject({ health: "degraded", errors: [{ code: "NOTIFY_OVERFLOW", at: "2026-12-02T11:00:00.000Z" }] });
  });

  it.each([
    [{ statuses: "nope" }, /statuses must be an array/],
    [{ statuses: new Array(STORAGE_LIMITS.maxStatuses + 1).fill({}) }, /exceeds/],
    [{ statuses: [{ target_id: "1 OR 1=1", health: "healthy" }] }, /target_id/],
    [{ statuses: [{ target_id: TARGET, health: "fine" }] }, /health/],
    [{ statuses: [{ target_id: TARGET, health: "ok" }, { target_id: TARGET, health: "ok" }] }, /health/],
    [{ statuses: [{ target_id: TARGET, health: "healthy" }, { target_id: TARGET, health: "healthy" }] }, /unique/],
    [{ statuses: [{ target_id: TARGET, health: "error", errors: [{ code: "lower", message: "", at: "2026-12-02T11:00:00Z" }] }] }, /code/],
    [{ statuses: [{ target_id: TARGET, health: "error", errors: [{ code: "PATH_NOT_FOUND", message: "x", at: "yesterday" }] }] }, /at must be/],
    [{ statuses: [{ target_id: TARGET, health: "error", errors: [{ code: "PATH_NOT_FOUND", message: "x", at: "2027-01-01T00:00:00Z" }] }] }, /at must be/],
    [{ statuses: [{ target_id: TARGET, health: "error", errors: new Array(21).fill({ code: "X_Y", at: "2026-12-02T11:00:00Z" }) }] }, /errors exceeds/],
    [{ statuses: [{ target_id: TARGET, health: "error", errors: [{ code: "X_Y", message: "a\nb", at: "2026-12-02T11:00:00Z" }] }] }, /message/],
  ])("rejects %#", (body, err) => {
    const r = parseHeartbeat(body, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(err);
  });
});

describe("parseEvents", () => {
  it("accepts an observed, reported endpoint event and fills defaults", () => {
    const r = one(baseEvent);
    expect(r.ok && r.value.rejected).toEqual([]);
    expect(r.ok && r.value.events[0]).toMatchObject({
      id: EVENT_ID, target_id: TARGET, occurred_at: "2026-12-02T11:59:00.000Z", result: "unknown", dest_path: null, details: {},
    });
  });

  it("keeps paths verbatim (evidence is not trimmed)", () => {
    const r = one({ ...baseEvent, object_path: " /srv/share/ leading space" });
    expect(r.ok && r.value.events[0].object_path).toBe(" /srv/share/ leading space");
  });

  it.each([
    [{ ...baseEvent, operation: "copy" }, /copy events must have operation_basis 'inferred'/],
    [{ ...baseEvent, event_source: "reconciliation" }, /reconciliation events must have attribution 'unknown'/],
    [{ ...baseEvent, attribution: "verified" }, /only accepted from server_audit/],
    [{ ...baseEvent, attribution: "unknown" }, /unattributed event cannot name/],
    [{ ...baseEvent, actor: null }, /must name the actor/],
    [{ ...baseEvent, details: { content: "Q4 revenue was..." } }, /looks like file contents/],
    [{ ...baseEvent, details: { file_data: "abc" } }, /looks like file contents/],
    [{ ...baseEvent, details: { note: "x".repeat(1025) } }, /1024 chars/],
    [{ ...baseEvent, details: { blob: "x".repeat(9000) } }, /exceeds 8 KB/],
    [{ ...baseEvent, details: { a: { b: { c: { d: 1 } } } } }, /too deep/],
    [{ ...baseEvent, details: [] }, /details must be an object/],
    [{ ...baseEvent, file_contents: "secret" }, /unknown field/],
    [{ ...baseEvent, policy_match: true }, /unknown field/],
    [{ ...baseEvent, id: "not-a-uuid" }, /idempotency key/],
    [{ ...baseEvent, target_id: 7 }, /target_id/],
    [{ ...baseEvent, occurred_at: 1764676740 }, /occurred_at must be an ISO/],
    [{ ...baseEvent, occurred_at: "2026-12-02 11:59:00" }, /occurred_at must be an ISO/],
    [{ ...baseEvent, occurred_at: "2026-12-02T14:00:00Z" }, /in the future/],
    [{ ...baseEvent, occurred_at: "1999-12-31T23:59:59Z" }, /too old/],
    [{ ...baseEvent, operation: "exfiltrate" }, /invalid operation/],
    [{ ...baseEvent, object_path: "" }, /object_path/],
    [{ ...baseEvent, object_path: "/a\u0000b" }, /object_path/],
    [{ ...baseEvent, object_path: "/" + "a".repeat(4096) }, /object_path/],
    [{ ...baseEvent, actor: "x".repeat(257) }, /actor/],
    [{ ...baseEvent, attribution: "trusted" }, /invalid attribution/],
  ])("rejects event %#", (event, err) => {
    const r = one(event);
    expect(r.ok && r.value.events).toEqual([]);
    expect(r.ok && r.value.rejected[0].reason).toMatch(err);
  });

  it("accepts inferred copies and metadata such as sizes and hashes", () => {
    const r = one({ ...baseEvent, operation: "copy", operation_basis: "inferred", details: { size_bytes: 12, sha256: "ab".repeat(32) } });
    expect(r.ok && r.value.events).toHaveLength(1);
  });

  it("accepts verified attribution from server audit only", () => {
    expect(one({ ...baseEvent, event_source: "server_audit", attribution: "verified" }).ok).toBe(true);
    const r = one({ ...baseEvent, event_source: "server_audit", attribution: "verified" });
    expect(r.ok && r.value.events).toHaveLength(1);
  });

  it("rejects only the bad event and duplicates within a batch", () => {
    const r = parseEvents({ events: [baseEvent, { ...baseEvent }, "junk"] }, NOW);
    expect(r.ok && r.value.events).toHaveLength(1);
    expect(r.ok && r.value.rejected).toEqual([
      { index: 1, reason: "duplicate id in batch" },
      { index: 2, reason: "not an object" },
    ]);
  });

  it.each([
    [{ events: "nope" }, /events must be an array/],
    [{ events: new Array(STORAGE_LIMITS.maxEvents + 1).fill({}) }, /exceeds 500/],
  ])("rejects bad batch %#", (body, err) => {
    const r = parseEvents(body, NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(err);
  });
});

describe("honestyViolation / targetMismatch", () => {
  const ok = { operation: "create", operation_basis: "observed", event_source: "endpoint_sensor", attribution: "reported", actor: "alice", actor_kind: "user" } as const;

  it("allows consistent events", () => {
    expect(honestyViolation(ok)).toBeNull();
    expect(honestyViolation({ ...ok, event_source: "reconciliation", attribution: "unknown", actor: null, actor_kind: "unknown" })).toBeNull();
  });

  it("allows an unknown attribution with an actor only when the actor kind is unknown", () => {
    expect(honestyViolation({ ...ok, attribution: "unknown", actor: "S-1-5-21-1", actor_kind: "unknown" })).toBeNull();
  });

  it("checks the event against its target's source and categories", () => {
    const t = { event_source: "endpoint_sensor", event_categories: ["create", "rename"] };
    expect(targetMismatch({ event_source: "endpoint_sensor", operation: "move" }, t)).toBeNull();
    expect(targetMismatch({ event_source: "server_audit", operation: "create" }, t)).toMatch(/configured for endpoint_sensor/);
    expect(targetMismatch({ event_source: "endpoint_sensor", operation: "delete" }, t)).toMatch(/category delete is not enabled/);
    expect(targetMismatch({ event_source: "endpoint_sensor", operation: "ownership" }, t)).toMatch(/category permission/);
  });
});

describe("checkDetails", () => {
  it.each([
    [{}, null],
    [{ size_bytes: 10, mtime: "2026-12-02T00:00:00Z", flags: [1, 2] }, null],
    [{ metadata: { owner: "alice" } }, null],
    [{ Preview: "x" }, /file contents/],
    [{ nested: { base64: "AAAA" } }, /file contents/],
    [{ fn: undefined }, /unsupported value/],
  ])("%j", (details, expected) => {
    const r = checkDetails(details);
    if (expected === null) expect(r).toBeNull();
    else expect(r).toMatch(expected);
  });
});

describe("parseTestCompletion", () => {
  const base = { test_id: TARGET, status: "passed", checks: [{ name: "Path exists", ok: true, detail: "ok" }] };

  it("accepts a consistent verdict", () => {
    expect(parseTestCompletion(base)).toEqual({ ok: true, value: base });
    expect(parseTestCompletion({ ...base, status: "failed", checks: [{ name: "List permission", ok: false }] }).ok).toBe(true);
  });

  it.each([
    [{ ...base, test_id: "x" }, /test_id/],
    [{ ...base, status: "running" }, /passed or failed/],
    [{ ...base, checks: [] }, /non-empty/],
    [{ ...base, checks: new Array(21).fill({ name: "a", ok: true }) }, /exceeds/],
    [{ ...base, checks: [{ name: "", ok: true }] }, /name/],
    [{ ...base, checks: [{ name: "a", ok: "yes" }] }, /boolean/],
    [{ ...base, checks: [{ name: "a", ok: true, detail: "x".repeat(501) }] }, /detail/],
    [{ ...base, checks: [{ name: "a", ok: false }] }, /every check is ok/],
    [{ ...base, status: "failed" }, /every check is ok/],
  ])("rejects %#", (body, err) => {
    const r = parseTestCompletion(body);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(err);
  });
});

describe("testConfigForSensor", () => {
  it("passes only whitelisted, clean fields", () => {
    expect(testConfigForSensor({
      target_type: "smb", path: "Z:\\Finance", sensor_device_id: "LAPTOP-1", recursive: true,
      credential_ref: "vault:smb/finance", password: "hunter2", notes: "a\u0000b", sub_path: "a\u0000b",
    })).toEqual({ target_type: "smb", path: "Z:\\Finance", recursive: true, credential_ref: "vault:smb/finance" });
    expect(testConfigForSensor(null)).toEqual({});
    expect(testConfigForSensor([1])).toEqual({});
  });
});

describe("parseIsoTime", () => {
  it.each([
    ["2026-12-02T11:59:00Z", true],
    ["2026-12-02T11:59:00.123+02:00", true],
    ["2026-12-02T11:59:00", false],
    ["2026-13-02T11:59:00Z", false],
    [1764676740, false],
  ])("%j -> %s", (v, valid) => {
    expect(parseIsoTime(v) !== null).toBe(valid);
  });
});

describe("SlidingWindowLimiter", () => {
  it("limits per key within the window and recovers after it", () => {
    const l = new SlidingWindowLimiter(2, 1000);
    expect(l.allow("a", 0)).toBe(true);
    expect(l.allow("a", 10)).toBe(true);
    expect(l.allow("a", 20)).toBe(false);
    expect(l.allow("b", 20)).toBe(true);
    expect(l.allow("a", 1011)).toBe(true);
  });

  it("bounds memory by evicting the least recently used key", () => {
    const l = new SlidingWindowLimiter(1, 1000, 2);
    l.allow("a", 0);
    l.allow("b", 0);
    l.allow("c", 0); // evicts "a"
    expect(l.allow("a", 1)).toBe(true);
    expect(l.allow("c", 1)).toBe(false);
  });
});
