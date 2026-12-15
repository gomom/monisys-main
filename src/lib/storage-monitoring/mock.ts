/**
 * DEMO DATA ONLY. In-memory implementation of the storage-monitoring contract so the console can be
 * developed and reviewed without a sensor or collector. Never used in production builds (see
 * MOCK_ENABLED in api.ts); the page shows a permanent banner while it is active.
 */
import { ConflictError, TEST_EXPIRY_MS, type StorageMonitoringApi } from "./contract";
import type {
  ConnectionTest, EventFilters, HistoryEntry, Operation, StorageEvent, StorageTarget, TargetInput,
} from "./types";
import { validateTarget } from "./validation";

const now = () => Date.now();
const iso = (msAgo: number) => new Date(now() - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

let seq = 0;
const id = (p: string) => `${p}-demo-${(++seq).toString().padStart(4, "0")}`;

const BASE: Omit<TargetInput, "name" | "targetType" | "eventSource" | "sensorDeviceId"> = {
  description: null, path: null, server: null, shareOrExport: null, subPath: null, auditIntegration: null,
  reconcileIntervalMinutes: null, recursive: true, includePatterns: [], excludePatterns: ["~$*", "*.tmp"],
  fileExtensions: [], maxInspectBytes: null, eventCategories: ["create", "modify", "delete", "rename"],
  policyId: null, retentionDays: 180, forwardToSiem: false, credentialRef: null, tags: [], owner: null,
  businessUnit: null, environment: "production", enabled: true,
};

function mk(input: Partial<TargetInput> & Pick<TargetInput, "name" | "targetType" | "eventSource" | "sensorDeviceId">, status: StorageTarget["status"], count: number): StorageTarget {
  return {
    ...BASE, ...input, id: id("tgt"), version: 1, createdAt: iso(30 * 24 * HOUR), updatedAt: iso(2 * 24 * HOUR),
    status, recentEventCount: count,
  };
}

const POLICIES = [
  { id: "pol-demo-finance", name: "Finance data on shares", status: "active" },
  { id: "pol-demo-hr", name: "HR records", status: "active" },
  { id: "pol-demo-src", name: "Source code exfiltration", status: "draft" },
];
const SENSORS = [
  { deviceId: "FS-COLLECTOR-01", label: "FS-COLLECTOR-01 · Windows Server 2022", online: true },
  { deviceId: "LNX-NFS-01", label: "LNX-NFS-01 · Ubuntu 24.04", online: true },
  { deviceId: "WS-ENG-114", label: "WS-ENG-114 · Windows 11", online: true },
  { deviceId: "SCAN-02", label: "SCAN-02 · Ubuntu 22.04", online: false },
];

function seedTargets(): StorageTarget[] {
  return [
    mk({ name: "Finance share", targetType: "smb", server: "fs01.corp.example", shareOrExport: "Finance", eventSource: "server_audit",
      auditIntegration: "windows_smb_audit", sensorDeviceId: "FS-COLLECTOR-01", policyId: "pol-demo-finance", credentialRef: "vault:storage/fs01-audit-reader",
      eventCategories: ["create", "modify", "delete", "rename", "read", "permission", "copy"], owner: "Finance IT", businessUnit: "Finance", tags: ["pci"] },
      { health: "healthy", lastHeartbeatAt: iso(40_000), lastEventAt: iso(3 * MIN), lastReconcileAt: null, sensorVersion: "2.4.1", errors: [] }, 0),
    mk({ name: "Engineering NFS", targetType: "nfs", server: "nas02.corp.example", shareOrExport: "/exports/eng", path: "/mnt/eng", eventSource: "endpoint_sensor",
      sensorDeviceId: "LNX-NFS-01", policyId: "pol-demo-src", eventCategories: ["create", "modify", "delete", "rename"], businessUnit: "Engineering" },
      { health: "degraded", lastHeartbeatAt: iso(55_000), lastEventAt: iso(6 * HOUR), lastReconcileAt: null, sensorVersion: "2.4.1",
        errors: [{ code: "NOTIFY_UNSUPPORTED", message: "inotify on NFS mount only reports changes made by this client", at: iso(20 * MIN) }] }, 0),
    mk({ name: "HR archive (nightly scan)", targetType: "smb", server: "10.20.0.15", shareOrExport: "HR$", subPath: "Archive", path: "/mnt/hr-archive",
      eventSource: "reconciliation", reconcileIntervalMinutes: 60, sensorDeviceId: "SCAN-02", policyId: "pol-demo-hr", credentialRef: "vault:storage/hr-scan",
      eventCategories: ["create", "modify", "delete", "rename", "permission", "reconcile"], businessUnit: "HR" },
      { health: "healthy", lastHeartbeatAt: iso(9 * HOUR), lastEventAt: iso(9 * HOUR), lastReconcileAt: iso(9 * HOUR), sensorVersion: "2.3.0", errors: [] }, 0),
    mk({ name: "Engineering workstation exports", targetType: "local", path: "D:\\Exports", eventSource: "endpoint_sensor", sensorDeviceId: "WS-ENG-114",
      eventCategories: ["create", "modify", "delete", "rename", "copy"], environment: "development" },
      { health: "healthy", lastHeartbeatAt: iso(30_000), lastEventAt: iso(12 * MIN), lastReconcileAt: null, sensorVersion: "2.4.1", errors: [] }, 0),
    mk({ name: "Legal holds", targetType: "smb", server: "fs01.corp.example", shareOrExport: "Legal", eventSource: "server_audit", auditIntegration: "windows_smb_audit",
      sensorDeviceId: "FS-COLLECTOR-01", enabled: false, eventCategories: ["create", "modify", "delete", "rename", "read"] },
      { health: "healthy", lastHeartbeatAt: iso(3 * 24 * HOUR), lastEventAt: iso(3 * 24 * HOUR), lastReconcileAt: null, sensorVersion: "2.4.1", errors: [] }, 0),
    mk({ name: "Marketing assets", targetType: "smb", server: "nas03.corp.example", shareOrExport: "Marketing", eventSource: "server_audit",
      auditIntegration: "samba_full_audit", sensorDeviceId: "FS-COLLECTOR-01", eventCategories: ["create", "modify", "delete", "rename"] },
      { health: "error", lastHeartbeatAt: iso(2 * MIN), lastEventAt: null, lastReconcileAt: null, sensorVersion: "2.4.1",
        errors: [{ code: "AUDIT_POLICY_DISABLED", message: "vfs_full_audit is not loaded for share [Marketing]", at: iso(2 * MIN) }] }, 0),
  ];
}

const ACTORS = ["CORP\\j.doe", "CORP\\a.khan", "CORP\\svc-backup", "CORP\\m.lopez"];
const FILES = ["Q4-forecast.xlsx", "payroll-2026-11.csv", "contract-acme.pdf", "build.zip", "design-v3.fig", "notes.docx", "Board deck.pptx"];

function seedEvents(targets: StorageTarget[]): StorageEvent[] {
  const out: StorageEvent[] = [];
  let r = 7;
  const rnd = () => ((r = (r * 1103515245 + 12345) % 2147483648) / 2147483648);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  for (let i = 0; i < 240; i++) {
    const t = pick(targets.filter((x) => x.status?.lastEventAt));
    const cats = t.eventCategories.filter((c) => c !== "reconcile");
    const op: Operation = (cats.length ? pick(cats) : "modify") as Operation;
    const file = pick(FILES);
    const sep = t.targetType === "smb" || /^[A-Za-z]:/.test(t.path ?? "") ? "\\" : "/";
    const base = t.targetType === "local" ? t.path ?? "" : t.targetType === "nfs" ? `${t.server}:${t.shareOrExport}` : `\\\\${t.server}\\${t.shareOrExport}`;
    const audit = t.eventSource === "server_audit";
    const recon = t.eventSource === "reconciliation";
    const actor = recon ? null : audit ? pick(ACTORS) : "WS-ENG-114\\dev";
    const match = !!t.policyId && rnd() < 0.18;
    out.push({
      id: id("evt"), traceId: `trc_${Math.floor(rnd() * 1e12).toString(16)}`, targetId: t.id, targetName: t.name,
      occurredAt: iso(Math.floor(rnd() * 7 * 24 * HOUR)), receivedAt: iso(Math.floor(rnd() * 7 * 24 * HOUR)),
      eventSource: t.eventSource, operation: op, operationBasis: op === "copy" || recon ? "inferred" : "observed",
      objectPath: `${base}${sep}${file}`, objectKind: "file", destPath: op === "rename" ? `${base}${sep}old-${file}` : null,
      actor, actorKind: actor ? (actor.includes("svc-") ? "service" : "user") : "unknown",
      attribution: audit ? "verified" : recon ? "unknown" : "reported",
      result: rnd() < 0.06 ? "failure" : "success",
      policyId: match ? t.policyId : null, policyName: match ? POLICIES.find((p) => p.id === t.policyId)?.name ?? null : null,
      policyMatch: match, severity: match ? pick(["medium", "high", "critical"] as const) : null,
      deviceId: t.sensorDeviceId, correlationId: op === "copy" ? `cor_${i}` : null,
      details: { size_bytes: Math.floor(rnd() * 5e6), ...(audit ? { protocol: "SMB3.1.1", access_mask: "0x2" } : {}) },
    });
  }
  return out.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
}

const targets: StorageTarget[] = seedTargets();
const events: StorageEvent[] = seedEvents(targets);
for (const t of targets) t.recentEventCount = events.filter((e) => e.targetId === t.id && Date.parse(e.occurredAt) > now() - 24 * HOUR).length;
const tests = new Map<string, { requestedAt: number; ok: boolean; input: TargetInput }>();
const history = new Map<string, HistoryEntry[]>();

const delay = (ms = 250) => new Promise((res) => setTimeout(res, ms));
const clone = <T,>(v: T): T => structuredClone(v);

function record(targetId: string, action: string, changedColumns: string[] = []) {
  const list = history.get(targetId) ?? [];
  list.unshift({ id: id("aud"), occurredAt: new Date().toISOString(), action, actorId: "you (demo)", changedColumns });
  history.set(targetId, list);
}

function assertValid(input: TargetInput) {
  const errs = validateTarget(input);
  const first = Object.values(errs)[0];
  if (first) throw new Error(first);
}

export const mockStorageApi: StorageMonitoringApi = {
  mode: "mock",
  async listTargets() { await delay(); return clone(targets); },
  async eventCounts(from, to) {
    await delay();
    const inRange = events.filter((e) => e.occurredAt >= from && e.occurredAt < to);
    const last = targets.map((t) => t.status?.lastEventAt).filter((x): x is string => !!x).sort().pop() ?? null;
    return { eventsInPeriod: inRange.length, policyMatchesInPeriod: inRange.filter((e) => e.policyMatch).length, lastEventAt: last };
  },
  async createTarget(input) {
    await delay();
    assertValid(input);
    if (targets.some((t) => t.name.toLowerCase() === input.name.trim().toLowerCase())) throw new Error("A monitored target with this name already exists.");
    const t: StorageTarget = { ...clone(input), name: input.name.trim(), id: id("tgt"), version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), status: null, recentEventCount: 0 };
    targets.push(t);
    record(t.id, "storage_targets.insert");
    return clone(t);
  },
  async updateTarget(tid, expectedVersion, input) {
    await delay();
    assertValid(input);
    const i = targets.findIndex((t) => t.id === tid);
    if (i < 0) throw new Error("Target not found.");
    if (targets[i].version !== expectedVersion) throw new ConflictError();
    if (targets.some((t) => t.id !== tid && t.name.toLowerCase() === input.name.trim().toLowerCase())) throw new Error("A monitored target with this name already exists.");
    const before = targets[i];
    const changed = (Object.keys(input) as (keyof TargetInput)[]).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(input[k]));
    targets[i] = { ...before, ...clone(input), version: before.version + 1, updatedAt: new Date().toISOString() };
    record(tid, "storage_targets.update", changed as string[]);
    return clone(targets[i]);
  },
  async setEnabled(tid, expectedVersion, enabled) {
    await delay();
    const t = targets.find((x) => x.id === tid);
    if (!t) throw new Error("Target not found.");
    if (t.version !== expectedVersion) throw new ConflictError();
    t.enabled = enabled;
    t.version += 1;
    record(tid, "storage_targets.update", ["enabled"]);
    return clone(t);
  },
  async removeTarget(tid) {
    await delay();
    const i = targets.findIndex((t) => t.id === tid);
    if (i < 0) throw new Error("Target not found.");
    targets.splice(i, 1);
    // Events keep their target_name snapshot, as in the database (target_id set null).
    for (const e of events) if (e.targetId === tid) e.targetId = null;
  },
  async requestTest(input) {
    await delay();
    const errs = validateTarget(input);
    const first = Object.values(errs)[0];
    if (first) throw new Error(first);
    const tid = id("tst");
    tests.set(tid, { requestedAt: now(), ok: SENSORS.find((s) => s.deviceId === input.sensorDeviceId)?.online ?? false, input: clone(input) });
    return tid;
  },
  async getTest(tid): Promise<ConnectionTest> {
    await delay(150);
    const t = tests.get(tid);
    if (!t) throw new Error("Test not found.");
    const age = now() - t.requestedAt;
    const requestedAt = new Date(t.requestedAt).toISOString();
    if (!t.ok) {
      return { id: tid, status: age > TEST_EXPIRY_MS ? "expired" : "pending", requestedAt, completedAt: null, checks: [] };
    }
    if (age < 2500) return { id: tid, status: age < 1000 ? "pending" : "running", requestedAt, completedAt: null, checks: [] };
    const audit = t.input.eventSource === "server_audit";
    return {
      id: tid, status: "passed", requestedAt, completedAt: new Date(t.requestedAt + 2500).toISOString(),
      checks: [
        { name: "Sensor reachable", ok: true, detail: `${t.input.sensorDeviceId} answered (demo).` },
        { name: t.input.targetType === "local" ? "Path exists" : audit ? "Audit source readable" : "Mount reachable", ok: true, detail: "Simulated result — demo data." },
        { name: "List permission", ok: true, detail: "Simulated result — demo data." },
        ...(audit ? [{ name: "Audit policy enabled", ok: true, detail: "Simulated result — demo data." }] : []),
      ],
    };
  },
  async listEvents(f: EventFilters) {
    await delay();
    const path = f.pathContains?.toLowerCase().trim();
    const actor = f.actor?.toLowerCase().trim();
    const rows = events.filter((e) =>
      e.occurredAt >= f.from && e.occurredAt < f.to
      && (!f.targetId || e.targetId === f.targetId)
      && (!f.operations?.length || f.operations.includes(e.operation))
      && (!f.severities?.length || (e.severity !== null && f.severities.includes(e.severity)))
      && (!f.sources?.length || f.sources.includes(e.eventSource))
      && (!f.attributions?.length || f.attributions.includes(e.attribution))
      && (!f.policyMatchOnly || e.policyMatch)
      && (!path || e.objectPath.toLowerCase().includes(path))
      && (!actor || (e.actor ?? "").toLowerCase().includes(actor)));
    const start = f.page * f.pageSize;
    return { rows: clone(rows.slice(start, start + f.pageSize)), total: rows.length };
  },
  async targetHistory(tid) { await delay(); return clone(history.get(tid) ?? []); },
  async listPolicies() { await delay(); return clone(POLICIES); },
  async listSensors() { await delay(); return clone(SENSORS); },
  async logExport() { await delay(50); },
};
