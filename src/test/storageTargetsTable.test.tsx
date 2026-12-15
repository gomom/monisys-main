import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { TargetsTable, type TargetActions } from "@/components/storage/TargetsTable";
import type { StorageTarget } from "@/lib/storage-monitoring/types";

const actions: TargetActions = { onView: vi.fn(), onEdit: vi.fn(), onToggle: vi.fn(), onTest: vi.fn(), onRemove: vi.fn(), onAdd: vi.fn() };

const t = (over: Partial<StorageTarget>): StorageTarget => ({
  id: "t", name: "Finance", description: null, targetType: "smb", path: null, server: "fs01", shareOrExport: "Finance", subPath: null,
  eventSource: "server_audit", sensorDeviceId: "C1", auditIntegration: "windows_smb_audit", reconcileIntervalMinutes: null, recursive: true,
  includePatterns: [], excludePatterns: [], fileExtensions: [], maxInspectBytes: null, eventCategories: ["create"], policyId: null,
  retentionDays: null, forwardToSiem: false, credentialRef: "vault:x", tags: [], owner: null, businessUnit: null, environment: null,
  enabled: true, version: 1, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", recentEventCount: 0,
  status: { health: "healthy", lastHeartbeatAt: new Date().toISOString(), lastEventAt: null, lastReconcileAt: null, sensorVersion: null, errors: [] },
  ...over,
});

const renderTable = (targets: StorageTarget[], canManage: boolean) =>
  render(<TargetsTable targets={targets} loading={false} error={null} onRetry={vi.fn()} canManage={canManage} policyNames={new Map()} status="all" onStatusChange={vi.fn()} actions={actions} />);

describe("TargetsTable", () => {
  it("offers the add action in the empty state only to admins", () => {
    const { unmount } = renderTable([], true);
    expect(screen.getByRole("button", { name: "Add monitored path" })).toBeInTheDocument();
    unmount();
    renderTable([], false);
    expect(screen.queryByRole("button", { name: "Add monitored path" })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask an administrator/)).toBeInTheDocument();
  });

  it("shows paused and stale states explicitly and masks credentials", () => {
    renderTable([
      t({ id: "a", name: "Paused share", enabled: false }),
      t({ id: "b", name: "Stale share", status: { health: "healthy", lastHeartbeatAt: new Date(Date.now() - 3600_000).toISOString(), lastEventAt: null, lastReconcileAt: null, sensorVersion: null, errors: [] } }),
    ], false);
    expect(screen.getAllByText("Paused").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Stale").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Credential reference configured").length).toBe(2);
    expect(screen.queryByText("vault:x")).not.toBeInTheDocument();
  });

  it("shows a loading state and an actionable error", () => {
    const { rerender } = render(<TargetsTable targets={[]} loading error={null} onRetry={vi.fn()} canManage policyNames={new Map()} status="all" onStatusChange={vi.fn()} actions={actions} />);
    expect(screen.getByLabelText("Loading monitored paths")).toBeInTheDocument();
    rerender(<TargetsTable targets={[]} loading={false} error="boom" onRetry={vi.fn()} canManage policyNames={new Map()} status="all" onStatusChange={vi.fn()} actions={actions} />);
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});
