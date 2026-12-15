import { describe, expect, it } from "vitest";
import { deviceStatusLabel, isDeviceOnline, ONLINE_WINDOW_MS } from "@/lib/deviceStatus";
import { canViewMonitoring, isStaff, roleRedirect } from "@/lib/roles";

describe("role routing (K7/K8)", () => {
  it("monitoring roles go anywhere", () => {
    for (const r of ["admin", "manager", "viewer", "analyst"]) expect(roleRedirect([r], "/events")).toBeNull();
    expect(roleRedirect(["auditor", "viewer"], "/events")).toBeNull();
  });

  it("auditors keep governance pages and their own portal", () => {
    expect(canViewMonitoring(["auditor"])).toBe(false);
    expect(isStaff(["auditor"])).toBe(true);
    expect(roleRedirect(["auditor"], "/admin/audit")).toBeNull();
    expect(roleRedirect(["auditor"], "/admin/policies")).toBeNull();
    expect(roleRedirect(["auditor"], "/me")).toBeNull();
    for (const p of ["/", "/events", "/screenshots", "/admin", "/admin/auditing"]) expect(roleRedirect(["auditor"], p)).toBe("/admin/audit");
  });

  it("employee-only and role-less accounts go to My activity", () => {
    expect(roleRedirect(["employee"], "/me")).toBeNull();
    expect(roleRedirect(["employee"], "/admin/audit")).toBe("/me");
    expect(roleRedirect([], "/")).toBe("/me");
  });
});

describe("device online status", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  it("is online for 3 minutes after the last check-in", () => {
    expect(isDeviceOnline({ last_seen: new Date(now - ONLINE_WINDOW_MS).toISOString() }, now)).toBe(true);
    expect(isDeviceOnline({ last_seen: new Date(now - ONLINE_WINDOW_MS - 1000).toISOString() }, now)).toBe(false);
    expect(isDeviceOnline({ last_seen: new Date(now + 5000).toISOString() }, now)).toBe(true);
  });
  it("treats missing or invalid times as offline", () => {
    expect(isDeviceOnline({ last_seen: null }, now)).toBe(false);
    expect(isDeviceOnline({}, now)).toBe(false);
    expect(isDeviceOnline(null, now)).toBe(false);
    expect(isDeviceOnline({ last_seen: "not a date" }, now)).toBe(false);
    expect(deviceStatusLabel({ last_seen: new Date(now).toISOString() }, now)).toBe("online");
    expect(deviceStatusLabel(undefined, now)).toBe("offline");
  });
});
