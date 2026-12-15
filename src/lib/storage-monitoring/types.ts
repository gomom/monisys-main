/**
 * Storage monitoring domain model. Mirrors supabase/migrations/20261202100000_storage_monitoring.sql;
 * the database repeats every check (defense in depth), so keep the two in sync.
 */

export const TARGET_TYPES = ["local", "smb", "nfs"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

/** Where the data comes from. Determines what can be observed and whether actors can be attributed. */
export const EVENT_SOURCES = ["endpoint_sensor", "server_audit", "reconciliation"] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

/** Native audit facilities a collector can read when the source is `server_audit`. */
export const AUDIT_INTEGRATIONS = [
  "windows_smb_audit",
  "samba_full_audit",
  "linux_auditd_nfs",
  "netapp_fpolicy",
  "other_nas",
] as const;
export type AuditIntegration = (typeof AUDIT_INTEGRATIONS)[number];

export const EVENT_CATEGORIES = ["create", "modify", "delete", "rename", "read", "permission", "copy", "reconcile"] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const ENVIRONMENTS = ["production", "staging", "development", "other"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Health reported by the sensor/collector. `unknown` = nothing reported yet. */
export const REPORTED_HEALTH = ["healthy", "degraded", "error", "unknown"] as const;
export type ReportedHealth = (typeof REPORTED_HEALTH)[number];

export interface StatusError {
  code: string;
  message: string;
  at: string; // ISO
}

/** Written only by the sensor/collector (service role); read-only in the console. */
export interface TargetStatus {
  health: ReportedHealth;
  lastHeartbeatAt: string | null;
  lastEventAt: string | null;
  lastReconcileAt: string | null;
  sensorVersion: string | null;
  errors: StatusError[];
}

export interface StorageTarget {
  id: string;
  name: string;
  description: string | null;
  targetType: TargetType;
  /** Local path, or the mount point the endpoint sensor watches. */
  path: string | null;
  server: string | null;
  /** SMB share name or NFS export path. */
  shareOrExport: string | null;
  subPath: string | null;
  eventSource: EventSource;
  sensorDeviceId: string | null;
  auditIntegration: AuditIntegration | null;
  reconcileIntervalMinutes: number | null;
  recursive: boolean;
  includePatterns: string[];
  excludePatterns: string[];
  fileExtensions: string[];
  maxInspectBytes: number | null;
  eventCategories: EventCategory[];
  policyId: string | null;
  retentionDays: number | null;
  forwardToSiem: boolean;
  /** Name of a secret held by the collector host's secret store. Never the secret itself. */
  credentialRef: string | null;
  tags: string[];
  owner: string | null;
  businessUnit: string | null;
  environment: Environment | null;
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  status: TargetStatus | null;
  /** Events received in the last 24 h (server-side count). */
  recentEventCount: number;
}

/** Editable fields (create/update). Server-managed fields are excluded. */
export type TargetInput = Omit<StorageTarget, "id" | "version" | "createdAt" | "updatedAt" | "status" | "recentEventCount">;

export const OPERATIONS = ["create", "modify", "delete", "rename", "move", "read", "permission", "ownership", "copy", "reconcile"] as const;
export type Operation = (typeof OPERATIONS)[number];

/** observed = the source reported this operation; inferred = derived by correlation or state diff. */
export type OperationBasis = "observed" | "inferred";
/**
 * verified = the storage server's audit record named the account;
 * reported = the endpoint's logged-in user (may not be who changed a remote share);
 * unknown = no attribution possible (polling, unresolved SID/UID).
 */
export type Attribution = "verified" | "reported" | "unknown";
export type EventResult = "success" | "failure" | "unknown";

export interface StorageEvent {
  id: string;
  traceId: string | null;
  targetId: string | null;
  targetName: string;
  occurredAt: string;
  receivedAt: string;
  eventSource: EventSource;
  operation: Operation;
  operationBasis: OperationBasis;
  objectPath: string;
  objectKind: "file" | "directory" | "unknown";
  destPath: string | null;
  actor: string | null;
  actorKind: "user" | "service" | "unknown";
  attribution: Attribution;
  result: EventResult;
  policyId: string | null;
  policyName: string | null;
  policyMatch: boolean;
  severity: Severity | null;
  deviceId: string | null;
  correlationId: string | null;
  /** Small structured metadata only (sizes, hashes, protocol codes). Never file contents. */
  details: Record<string, unknown>;
}

export interface EventFilters {
  from: string; // ISO, inclusive
  to: string; // ISO, exclusive
  targetId?: string;
  operations?: Operation[];
  actor?: string;
  pathContains?: string;
  severities?: Severity[];
  policyMatchOnly?: boolean;
  sources?: EventSource[];
  attributions?: Attribution[];
  page: number; // 0-based
  pageSize: number;
}

export interface EventPage {
  rows: StorageEvent[];
  total: number;
}

export interface OverviewStats {
  activeTargets: number;
  pausedTargets: number;
  unhealthyTargets: number;
  eventsInPeriod: number;
  policyMatchesInPeriod: number;
  lastEventAt: string | null;
}

export type TestStatus = "pending" | "running" | "passed" | "failed" | "expired";
export interface TestCheck {
  name: string;
  ok: boolean;
  detail: string;
}
export interface ConnectionTest {
  id: string;
  status: TestStatus;
  requestedAt: string;
  completedAt: string | null;
  checks: TestCheck[];
}

export interface HistoryEntry {
  id: string;
  occurredAt: string;
  action: string;
  actorId: string | null;
  changedColumns: string[];
}

export interface PolicyOption {
  id: string;
  name: string;
  status: string;
}

export interface SensorOption {
  deviceId: string;
  label: string;
  online: boolean;
}
