import { describe, expect, it } from "vitest";
import {
  attributionLevel, categorySupport, coverageNotes, isIntegrationAllowed, isSourceAllowed, limitedCategories, supportedCategories,
} from "@/lib/storage-monitoring/capabilities";
import { activityStatement, effectiveHealth, remediationFor, staleThresholdMs } from "@/lib/storage-monitoring/health";
import { displayLocation, parseNfs, parseUnc, validateTarget } from "@/lib/storage-monitoring/validation";
import { likeEscape } from "@/lib/storage-monitoring/api";
import { mockStorageApi } from "@/lib/storage-monitoring/mock";
import { ConflictError } from "@/lib/storage-monitoring/contract";
import type { StorageTarget, TargetInput } from "@/lib/storage-monitoring/types";

const base: TargetInput = {
  name: "Finance", description: null, targetType: "smb", path: null, server: "fs01.corp.example", shareOrExport: "Finance",
  subPath: null, eventSource: "server_audit", sensorDeviceId: "FS-COLLECTOR-01", auditIntegration: "windows_smb_audit",
  reconcileIntervalMinutes: null, recursive: true, includePatterns: [], excludePatterns: [], fileExtensions: [],
  maxInspectBytes: null, eventCategories: ["create", "modify", "delete"], policyId: null, retentionDays: 180,
  forwardToSiem: false, credentialRef: null, tags: [], owner: null, businessUnit: null, environment: null, enabled: true,
};
const target = (over: Partial<StorageTarget> = {}): StorageTarget => ({
  ...base, id: "t1", version: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  status: { health: "healthy", lastHeartbeatAt: new Date().toISOString(), lastEventAt: null, lastReconcileAt: null, sensorVersion: null, errors: [] },
  recentEventCount: 0, ...over,
});

describe("capability matrix (mirrors storage_category_supported)", () => {
  it("never lets a mounted-share sensor claim read or permission events", () => {
    for (const t of ["smb", "nfs"] as const) {
      expect(categorySupport(t, "endpoint_sensor", "read")).toBe("unsupported");
      expect(categorySupport(t, "endpoint_sensor", "permission")).toBe("unsupported");
      expect(categorySupport(t, "endpoint_sensor", "create")).toBe("partial");
    }
  });
  it("marks copy as inferred everywhere it is available", () => {
    for (const t of ["local", "smb", "nfs"] as const) for (const s of ["endpoint_sensor", "server_audit", "reconciliation"] as const) {
      const v = categorySupport(t, s, "copy");
      expect(["inferred", "unsupported"]).toContain(v);
    }
  });
  it("only server audit attributes to accounts; polling never does", () => {
    expect(attributionLevel("smb", "server_audit")).toBe("verified");
    expect(attributionLevel("nfs", "reconciliation")).toBe("none");
    expect(attributionLevel("smb", "endpoint_sensor")).toBe("endpoint_user");
  });
  it("restricts sources and integrations by protocol", () => {
    expect(isSourceAllowed("local", "server_audit")).toBe(false);
    expect(isIntegrationAllowed("nfs", "windows_smb_audit")).toBe(false);
    expect(isIntegrationAllowed("smb", "samba_full_audit")).toBe(true);
    expect(supportedCategories("local", "reconciliation")).toContain("reconcile");
  });
  it("lists the categories that need an acknowledgement", () => {
    expect(limitedCategories("nfs", "endpoint_sensor", ["create", "copy"])).toEqual(["create", "copy"]);
    expect(limitedCategories("smb", "server_audit", ["create", "read"])).toEqual([]);
  });
  it("warns that NFS clients are not notified of other clients' changes", () => {
    expect(coverageNotes("nfs", "endpoint_sensor", null, true).join(" ")).toMatch(/other NFS clients/);
    expect(coverageNotes("nfs", "server_audit", "linux_auditd_nfs", true).join(" ")).toMatch(/AUTH_SYS/);
  });
});

describe("validateTarget", () => {
  it("accepts a valid SMB server-audit target", () => {
    expect(validateTarget(base)).toEqual({});
  });
  it("requires a mount path for endpoint sensors on shares", () => {
    const e = validateTarget({ ...base, eventSource: "endpoint_sensor", auditIntegration: null });
    expect(e.path).toBeDefined();
    expect(validateTarget({ ...base, eventSource: "endpoint_sensor", auditIntegration: null, path: "/mnt/finance" })).toEqual({});
  });
  it("rejects categories the source cannot see", () => {
    const e = validateTarget({ ...base, eventSource: "endpoint_sensor", auditIntegration: null, path: "/mnt/f", eventCategories: ["read"] });
    expect(e.eventCategories).toMatch(/read/);
  });
  it("rejects traversal, relative paths and control characters", () => {
    expect(validateTarget({ ...base, targetType: "local", server: null, shareOrExport: null, eventSource: "endpoint_sensor", auditIntegration: null, path: "/srv/../etc" }).path).toBeDefined();
    expect(validateTarget({ ...base, targetType: "local", server: null, shareOrExport: null, eventSource: "endpoint_sensor", auditIntegration: null, path: "data" }).path).toBeDefined();
    expect(validateTarget({ ...base, subPath: "a\u0000b" }).subPath).toBeDefined();
    expect(validateTarget({ ...base, shareOrExport: "Fin/ance" }).shareOrExport).toBeDefined();
  });
  it("validates hosts, NFS exports and the reconciliation interval", () => {
    expect(validateTarget({ ...base, server: "bad host" }).server).toBeDefined();
    expect(validateTarget({ ...base, server: "10.0.0.5" })).toEqual({});
    const nfs = { ...base, targetType: "nfs" as const, shareOrExport: "exports", auditIntegration: "linux_auditd_nfs" as const };
    expect(validateTarget(nfs).shareOrExport).toBeDefined();
    const rec = { ...base, eventSource: "reconciliation" as const, auditIntegration: null, path: "/mnt/x", eventCategories: ["create" as const] };
    expect(validateTarget({ ...rec, reconcileIntervalMinutes: 2 }).reconcileIntervalMinutes).toBeDefined();
    expect(validateTarget({ ...rec, reconcileIntervalMinutes: 60 })).toEqual({});
  });
  it("accepts a credential reference but never a local credential or a pasted secret shape", () => {
    expect(validateTarget({ ...base, credentialRef: "vault:storage/fs01" })).toEqual({});
    expect(validateTarget({ ...base, credentialRef: "pass word with spaces" }).credentialRef).toBeDefined();
  });
  it("bounds numeric limits", () => {
    expect(validateTarget({ ...base, retentionDays: 0 }).retentionDays).toBeDefined();
    expect(validateTarget({ ...base, maxInspectBytes: Number.NaN }).maxInspectBytes).toBeDefined();
    expect(validateTarget({ ...base, fileExtensions: [".pdf"] }).fileExtensions).toBeDefined();
  });
});

describe("location parsing", () => {
  it("parses UNC and NFS forms", () => {
    expect(parseUnc("\\\\fs01\\Finance\\Reports\\2026")).toEqual({ server: "fs01", share: "Finance", subPath: "Reports\\2026" });
    expect(parseUnc("//fs01/Finance")).toEqual({ server: "fs01", share: "Finance", subPath: null });
    expect(parseUnc("C:\\data")).toBeNull();
    expect(parseNfs("nas:/exports/eng/")).toEqual({ server: "nas", export: "/exports/eng" });
    expect(parseNfs("/exports")).toBeNull();
  });
  it("renders locations", () => {
    expect(displayLocation({ ...base, subPath: "Q4" })).toBe("\\\\fs01.corp.example\\Finance\\Q4");
    expect(displayLocation({ ...base, targetType: "nfs", shareOrExport: "/x", subPath: null })).toBe("fs01.corp.example:/x");
  });
});

describe("effective health", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("pauses, pends, goes stale and reports errors", () => {
    expect(effectiveHealth(target({ enabled: false }), now).state).toBe("paused");
    expect(effectiveHealth(target({ status: null }), now).state).toBe("pending");
    expect(effectiveHealth(target({ status: { ...target().status!, lastHeartbeatAt: ago(10 * 60_000) } }), now).state).toBe("stale");
    expect(effectiveHealth(target({ status: { ...target().status!, lastHeartbeatAt: ago(30_000), health: "error" } }), now).state).toBe("error");
    expect(effectiveHealth(target({ status: { ...target().status!, lastHeartbeatAt: ago(30_000), errors: [{ code: "X", message: "", at: "" }] } }), now).state).toBe("degraded");
    expect(effectiveHealth(target({ status: { ...target().status!, lastHeartbeatAt: ago(30_000) } }), now).state).toBe("healthy");
  });
  it("uses the scan interval for reconciliation staleness", () => {
    expect(staleThresholdMs({ eventSource: "reconciliation", reconcileIntervalMinutes: 60 })).toBe(125 * 60_000);
    const t = target({ eventSource: "reconciliation", reconcileIntervalMinutes: 60, status: { ...target().status!, lastReconcileAt: ago(90 * 60_000), lastHeartbeatAt: ago(90 * 60_000) } });
    expect(effectiveHealth(t, now).state).toBe("healthy");
  });
  it("only claims 'no changes' when the sensor is healthy", () => {
    const healthy = target({ status: { ...target().status!, lastHeartbeatAt: ago(30_000) } });
    expect(activityStatement(healthy, now)).toMatch(/healthy and no changes/);
    const stale = target({ status: { ...target().status!, lastHeartbeatAt: ago(3600_000) } });
    expect(activityStatement(stale, now)).toMatch(/does not mean nothing changed/);
  });
  it("has remediation for known codes and a fallback", () => {
    expect(remediationFor({ code: "NOTIFY_UNSUPPORTED", message: "" }).steps.join(" ")).toMatch(/server audit/);
    expect(remediationFor({ code: "WHATEVER", message: "" }).steps.length).toBeGreaterThan(0);
  });
});

describe("api helpers", () => {
  it("escapes LIKE wildcards", () => {
    expect(likeEscape("50%_off\\x")).toBe("50\\%\\_off\\\\x");
  });
});

describe("mock API contract", () => {
  it("creates, detects version conflicts and refuses duplicates", async () => {
    const created = await mockStorageApi.createTarget({ ...base, name: "Contract test" });
    expect(created.version).toBe(1);
    const updated = await mockStorageApi.updateTarget(created.id, 1, { ...base, name: "Contract test", recursive: false });
    expect(updated.version).toBe(2);
    await expect(mockStorageApi.updateTarget(created.id, 1, { ...base, name: "Contract test" })).rejects.toBeInstanceOf(ConflictError);
    await expect(mockStorageApi.createTarget({ ...base, name: "contract TEST" })).rejects.toThrow(/already exists/);
    await expect(mockStorageApi.createTarget({ ...base, name: "Bad", eventCategories: [] })).rejects.toThrow();
    await mockStorageApi.removeTarget(created.id);
  });
  it("never marks copies as observed or polling as attributed", async () => {
    const page = await mockStorageApi.listEvents({ from: "2000-01-01T00:00:00Z", to: "2100-01-01T00:00:00Z", page: 0, pageSize: 500 });
    for (const e of page.rows) {
      if (e.operation === "copy") expect(e.operationBasis).toBe("inferred");
      if (e.eventSource === "reconciliation") expect(e.attribution).toBe("unknown");
      if (e.attribution === "verified") expect(e.eventSource).toBe("server_audit");
    }
  });
});
