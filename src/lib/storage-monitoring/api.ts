/**
 * Typed API boundary for storage monitoring. The console talks only to this interface.
 *
 * - `supabaseStorageApi` (live): tables and RPCs from 20261202100000_storage_monitoring.sql. RLS and
 *   triggers enforce roles and validation; this layer only maps rows and errors.
 * - `mockStorageApi` (demo): in-memory sample data. Enabled only in dev builds with
 *   VITE_STORAGE_MONITORING_MOCK=true, and the page shows a permanent "demo data" banner.
 */
import type { PostgrestError } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { Database, Json } from "@/integrations/supabase/types";
import {
  AUDIT_INTEGRATIONS, ENVIRONMENTS, EVENT_CATEGORIES, EVENT_SOURCES, OPERATIONS, REPORTED_HEALTH, SEVERITIES, TARGET_TYPES,
  type ConnectionTest, type EventFilters, type EventPage, type HistoryEntry, type PolicyOption, type SensorOption,
  type StatusError, type StorageEvent, type StorageTarget, type TargetInput, type TargetStatus, type TestCheck, type TestStatus,
} from "./types";
import { isDeviceOnline } from "@/lib/deviceStatus";
import { ConflictError, TEST_EXPIRY_MS, type StorageMonitoringApi } from "./contract";

export { ConflictError, TEST_EXPIRY_MS, type StorageMonitoringApi } from "./contract";

const TIMEOUT_MS = 15_000;

function asEnum<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}
function asEnumOrNull<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  return typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : null;
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Map a PostgREST error to a message safe to show; details stay in the console log only. */
export function toUserError(err: PostgrestError | Error): Error {
  if (err instanceof ConflictError) return err;
  const code = "code" in err ? err.code : undefined;
  if (import.meta.env.DEV) console.error("[storage-monitoring]", err);
  if (code === "23505") return new Error("A monitored target with this name already exists.");
  if (code === "42501") return new Error("You do not have permission to do this.");
  if (code === "23514" || code === "22023") return new Error(err.message || "The configuration was rejected by the server.");
  if (code === "42P01" || code === "PGRST205" || code === "PGRST202") {
    return new Error("Storage monitoring is not deployed on this server (migration 20261202100000_storage_monitoring.sql not applied).");
  }
  if (err.name === "AbortError" || /abort|timeout/i.test(err.message)) return new Error("The server did not respond in time. Try again.");
  return new Error(err.message || "Request failed.");
}

type TargetRow = Database["public"]["Tables"]["storage_targets"]["Row"];
type StatusRow = Database["public"]["Tables"]["storage_target_status"]["Row"];
type EventRow = Database["public"]["Tables"]["storage_events"]["Row"];
type TestRow = Database["public"]["Tables"]["storage_target_tests"]["Row"];

function parseErrors(j: Json): StatusError[] {
  if (!Array.isArray(j)) return [];
  return j.flatMap((e) => {
    if (!isRecord(e)) return [];
    const code = typeof e.code === "string" ? e.code.slice(0, 64) : "UNKNOWN";
    const message = typeof e.message === "string" ? e.message.slice(0, 500) : "";
    const at = typeof e.at === "string" ? e.at : "";
    return [{ code, message, at }];
  });
}

function mapStatus(s: StatusRow | undefined): TargetStatus | null {
  if (!s) return null;
  return {
    health: asEnum(s.health, REPORTED_HEALTH, "unknown"),
    lastHeartbeatAt: s.last_heartbeat_at,
    lastEventAt: s.last_event_at,
    lastReconcileAt: s.last_reconcile_at,
    sensorVersion: s.sensor_version,
    errors: parseErrors(s.errors),
  };
}

function mapTarget(r: TargetRow, status: StatusRow | undefined, count: number): StorageTarget {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    targetType: asEnum(r.target_type, TARGET_TYPES, "local"),
    path: r.path,
    server: r.server,
    shareOrExport: r.share_or_export,
    subPath: r.sub_path,
    eventSource: asEnum(r.event_source, EVENT_SOURCES, "endpoint_sensor"),
    sensorDeviceId: r.sensor_device_id,
    auditIntegration: asEnumOrNull(r.audit_integration, AUDIT_INTEGRATIONS),
    reconcileIntervalMinutes: r.reconcile_interval_minutes,
    recursive: r.recursive,
    includePatterns: r.include_patterns ?? [],
    excludePatterns: r.exclude_patterns ?? [],
    fileExtensions: r.file_extensions ?? [],
    maxInspectBytes: r.max_inspect_bytes,
    eventCategories: (r.event_categories ?? []).filter((c): c is (typeof EVENT_CATEGORIES)[number] => (EVENT_CATEGORIES as readonly string[]).includes(c)),
    policyId: r.policy_id,
    retentionDays: r.retention_days,
    forwardToSiem: r.forward_to_siem,
    credentialRef: r.credential_ref,
    tags: r.tags ?? [],
    owner: r.owner,
    businessUnit: r.business_unit,
    environment: asEnumOrNull(r.environment, ENVIRONMENTS),
    enabled: r.enabled,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    status: mapStatus(status),
    recentEventCount: count,
  };
}

function mapEvent(r: EventRow): StorageEvent {
  return {
    id: r.id,
    traceId: r.trace_id,
    targetId: r.target_id,
    targetName: r.target_name,
    occurredAt: r.occurred_at,
    receivedAt: r.received_at,
    eventSource: asEnum(r.event_source, EVENT_SOURCES, "endpoint_sensor"),
    operation: asEnum(r.operation, OPERATIONS, "modify"),
    operationBasis: r.operation_basis === "observed" ? "observed" : "inferred",
    objectPath: r.object_path,
    objectKind: asEnum(r.object_kind, ["file", "directory", "unknown"] as const, "unknown"),
    destPath: r.dest_path,
    actor: r.actor,
    actorKind: asEnum(r.actor_kind, ["user", "service", "unknown"] as const, "unknown"),
    attribution: asEnum(r.attribution, ["verified", "reported", "unknown"] as const, "unknown"),
    result: asEnum(r.result, ["success", "failure", "unknown"] as const, "unknown"),
    policyId: r.policy_id,
    policyName: r.policy_name,
    policyMatch: r.policy_match,
    severity: asEnumOrNull(r.severity, SEVERITIES),
    deviceId: r.device_id,
    correlationId: r.correlation_id,
    details: isRecord(r.details) ? r.details : {},
  };
}

function mapTest(r: TestRow, now = Date.now()): ConnectionTest {
  let status: TestStatus = asEnum(r.status, ["pending", "running", "passed", "failed", "expired"] as const, "pending");
  if ((status === "pending" || status === "running") && now - Date.parse(r.requested_at) > TEST_EXPIRY_MS) status = "expired";
  const checks: TestCheck[] = Array.isArray(r.checks)
    ? r.checks.flatMap((c) => (isRecord(c) && typeof c.name === "string"
        ? [{ name: c.name.slice(0, 120), ok: c.ok === true, detail: typeof c.detail === "string" ? c.detail.slice(0, 500) : "" }]
        : []))
    : [];
  return { id: r.id, status, requestedAt: r.requested_at, completedAt: r.completed_at, checks };
}

/** Row payload from the form. company_id is added for inserts; RLS rejects any other company. */
function toRow(t: TargetInput) {
  const remote = t.targetType !== "local";
  return {
    name: t.name.trim(),
    description: t.description?.trim() || null,
    target_type: t.targetType,
    path: t.path?.trim() || null,
    server: remote ? t.server?.trim() || null : null,
    share_or_export: remote ? t.shareOrExport?.trim() || null : null,
    sub_path: remote ? t.subPath?.trim() || null : null,
    event_source: t.eventSource,
    sensor_device_id: t.sensorDeviceId ?? "",
    audit_integration: t.eventSource === "server_audit" ? t.auditIntegration : null,
    reconcile_interval_minutes: t.eventSource === "reconciliation" ? t.reconcileIntervalMinutes : null,
    recursive: t.recursive,
    include_patterns: t.includePatterns,
    exclude_patterns: t.excludePatterns,
    file_extensions: t.fileExtensions,
    max_inspect_bytes: t.maxInspectBytes,
    event_categories: t.eventCategories,
    policy_id: t.policyId,
    retention_days: t.retentionDays,
    forward_to_siem: t.forwardToSiem,
    credential_ref: remote ? t.credentialRef?.trim() || null : null,
    tags: t.tags,
    owner: t.owner?.trim() || null,
    business_unit: t.businessUnit?.trim() || null,
    environment: t.environment,
    enabled: t.enabled,
  };
}

/** Escape LIKE wildcards in user search text. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

const signal = () => AbortSignal.timeout(TIMEOUT_MS);

async function fetchTarget(id: string): Promise<StorageTarget> {
  const [t, s, c] = await Promise.all([
    supabase.from("storage_targets").select("*").eq("id", id).abortSignal(signal()).single(),
    supabase.from("storage_target_status").select("*").eq("target_id", id).abortSignal(signal()).maybeSingle(),
    supabase.rpc("storage_target_recent_counts").abortSignal(signal()),
  ]);
  if (t.error) throw toUserError(t.error);
  if (s.error) throw toUserError(s.error);
  if (c.error) throw toUserError(c.error);
  const n = (c.data ?? []).find((r) => r.target_id === id)?.event_count ?? 0;
  return mapTarget(t.data, s.data ?? undefined, Number(n));
}

const supabaseStorageApi: StorageMonitoringApi = {
  mode: "live",

  async listTargets() {
    const [t, s, c] = await Promise.all([
      supabase.from("storage_targets").select("*").order("name").abortSignal(signal()),
      supabase.from("storage_target_status").select("*").abortSignal(signal()),
      supabase.rpc("storage_target_recent_counts").abortSignal(signal()),
    ]);
    if (t.error) throw toUserError(t.error);
    if (s.error) throw toUserError(s.error);
    // Department-scoped roles cannot read events; counts are then unavailable, not an error.
    const counts = new Map<string, number>((c.error ? [] : c.data ?? []).map((r) => [r.target_id, Number(r.event_count)]));
    const status = new Map((s.data ?? []).map((r) => [r.target_id, r]));
    return (t.data ?? []).map((r) => mapTarget(r, status.get(r.id), counts.get(r.id) ?? 0));
  },

  async eventCounts(from, to) {
    const { data, error } = await supabase.rpc("storage_monitoring_overview", { _from: from, _to: to }).abortSignal(signal());
    if (error) throw toUserError(error);
    const o = isRecord(data) ? data : {};
    return {
      eventsInPeriod: Number(o.events_in_period ?? 0) || 0,
      policyMatchesInPeriod: Number(o.policy_matches_in_period ?? 0) || 0,
      lastEventAt: typeof o.last_event_at === "string" ? o.last_event_at : null,
    };
  },

  async createTarget(input) {
    const { data: auth, error: authErr } = await supabase.auth.getUser();
    if (authErr || !auth.user) throw new Error("Your session expired. Sign in again.");
    const { data: companyId, error: cErr } = await supabase.rpc("get_user_company_id", { _user_id: auth.user.id });
    if (cErr || !companyId) throw toUserError(cErr ?? new Error("No company"));
    const { data, error } = await supabase
      .from("storage_targets")
      .insert({ ...toRow(input), company_id: companyId })
      .select("id")
      .abortSignal(signal())
      .single();
    if (error) throw toUserError(error);
    return fetchTarget(data.id);
  },

  async updateTarget(id, expectedVersion, input) {
    const { data, error } = await supabase
      .from("storage_targets")
      .update(toRow(input))
      .eq("id", id)
      .eq("version", expectedVersion)
      .select("id")
      .abortSignal(signal());
    if (error) throw toUserError(error);
    if (!data || data.length === 0) throw new ConflictError();
    return fetchTarget(id);
  },

  async setEnabled(id, expectedVersion, enabled) {
    const { data, error } = await supabase
      .from("storage_targets")
      .update({ enabled })
      .eq("id", id)
      .eq("version", expectedVersion)
      .select("id")
      .abortSignal(signal());
    if (error) throw toUserError(error);
    if (!data || data.length === 0) throw new ConflictError();
    return fetchTarget(id);
  },

  async removeTarget(id) {
    const { data, error } = await supabase.from("storage_targets").delete().eq("id", id).select("id").abortSignal(signal());
    if (error) throw toUserError(error);
    if (!data || data.length === 0) throw new Error("Target not found or you do not have permission to remove it.");
  },

  async requestTest(input, targetId) {
    // Config sent to the sensor: the form minus anything secret (there is none: only a reference).
    const row = toRow(input);
    const config: Json = { ...row, event_categories: row.event_categories as string[] };
    const { data, error } = await supabase
      .rpc("request_storage_target_test", { _config: config, ...(targetId ? { _target_id: targetId } : {}) })
      .abortSignal(signal());
    if (error) throw toUserError(error);
    if (typeof data !== "string") throw new Error("Unexpected response from the server.");
    return data;
  },

  async getTest(testId) {
    const { data, error } = await supabase.from("storage_target_tests").select("*").eq("id", testId).abortSignal(signal()).single();
    if (error) throw toUserError(error);
    return mapTest(data);
  },

  async listEvents(f) {
    const size = Math.min(Math.max(1, f.pageSize), 200);
    const page = Math.max(0, f.page);
    let q = supabase
      .from("storage_events")
      .select("*", { count: "exact" })
      .gte("occurred_at", f.from)
      .lt("occurred_at", f.to)
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(page * size, page * size + size - 1);
    if (f.targetId) q = q.eq("target_id", f.targetId);
    if (f.operations?.length) q = q.in("operation", f.operations);
    if (f.severities?.length) q = q.in("severity", f.severities);
    if (f.sources?.length) q = q.in("event_source", f.sources);
    if (f.attributions?.length) q = q.in("attribution", f.attributions);
    if (f.policyMatchOnly) q = q.eq("policy_match", true);
    const actor = f.actor?.trim().slice(0, 256);
    if (actor) q = q.ilike("actor", `%${likeEscape(actor)}%`);
    const path = f.pathContains?.trim().slice(0, 1024);
    if (path) q = q.ilike("object_path", `%${likeEscape(path)}%`);
    const { data, error, count } = await q.abortSignal(signal());
    if (error) throw toUserError(error);
    return { rows: (data ?? []).map(mapEvent), total: count ?? 0 };
  },

  async targetHistory(targetId) {
    const { data, error } = await supabase
      .from("audit_events")
      .select("id, occurred_at, action, actor_id, details")
      .in("target_type", ["storage_targets", "storage_target"])
      .eq("target_id", targetId)
      .order("occurred_at", { ascending: false })
      .limit(50)
      .abortSignal(signal());
    if (error) throw toUserError(error);
    return (data ?? []).map((r) => {
      const d = isRecord(r.details) ? r.details : {};
      const cols = Array.isArray(d.changed_columns) ? d.changed_columns.filter((x): x is string => typeof x === "string") : [];
      return { id: String(r.id), occurredAt: r.occurred_at, action: r.action, actorId: r.actor_id, changedColumns: cols };
    });
  },

  async listPolicies() {
    const { data, error } = await supabase.from("dlp_policies").select("id, name, status").neq("status", "retired").order("name").abortSignal(signal());
    if (error) throw toUserError(error);
    return (data ?? []).map((p) => ({ id: p.id, name: p.name, status: p.status }));
  },

  async listSensors() {
    const { data, error } = await supabase.from("devices").select("device_id, username, os, status, last_seen").order("device_id").abortSignal(signal());
    if (error) throw toUserError(error);
    return (data ?? []).map((d) => ({
      deviceId: d.device_id,
      label: [d.device_id, d.os].filter(Boolean).join(" · "),
      online: isDeviceOnline(d),
    }));
  },

  async logExport(rows, from, to) {
    const { error } = await supabase
      .rpc("log_audit_event", { _action: "activity.export", _target_type: "storage_events", _details: { rows, from, to } })
      .abortSignal(signal());
    if (error) throw new Error(`Export not recorded in the audit log: ${error.message}`);
  },
};

/** Mock data only in dev builds and only when explicitly requested. Production always uses live. */
export const MOCK_ENABLED = import.meta.env.DEV && import.meta.env.VITE_STORAGE_MONITORING_MOCK === "true";

/** Loads the mock module on first use so production bundles never contain demo data. */
function lazyMockApi(): StorageMonitoringApi {
  type Fn = (...args: unknown[]) => Promise<unknown>;
  return new Proxy({} as StorageMonitoringApi, {
    get(_t, prop) {
      if (prop === "mode") return "mock";
      return async (...args: unknown[]) => {
        const { mockStorageApi } = await import("./mock");
        const fn = (mockStorageApi as unknown as Record<string | symbol, Fn>)[prop];
        if (typeof fn !== "function") throw new Error(`Unknown API method ${String(prop)}`);
        return fn(...args);
      };
    },
  });
}

export const storageApi: StorageMonitoringApi = MOCK_ENABLED ? lazyMockApi() : supabaseStorageApi;
