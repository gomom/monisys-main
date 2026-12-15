import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { FlaskRound, FolderPlus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { canViewMonitoring } from "@/lib/roles";
import {
  storageKeys, useStorageEventCounts, useStorageMutations, useStoragePolicies, useStorageTargets,
} from "@/hooks/useStorageMonitoring";
import { storageApi } from "@/lib/storage-monitoring/api";
import { effectiveHealth, isUnhealthy } from "@/lib/storage-monitoring/health";
import type { StorageTarget } from "@/lib/storage-monitoring/types";
import { OverviewCards } from "@/components/storage/OverviewCards";
import { TargetsTable, type StatusFilter } from "@/components/storage/TargetsTable";
import { TargetFormDialog } from "@/components/storage/TargetFormDialog";
import { TestTargetDialog } from "@/components/storage/ConnectionTestPanel";
import { TargetDetailSheet } from "@/components/storage/TargetDetailSheet";
import { EventsView, type EventScope } from "@/components/storage/EventsView";
import { PauseDialog, RemoveDialog } from "@/components/storage/ConfirmDialogs";
import { DataSourcesNote } from "@/components/storage/DataSourcesNote";

const PERIODS = { "24h": { label: "Last 24 hours", ms: 24 * 3600_000 }, "7d": { label: "Last 7 days", ms: 7 * 24 * 3600_000 }, "30d": { label: "Last 30 days", ms: 30 * 24 * 3600_000 } } as const;
type Period = keyof typeof PERIODS;

/** Round to the minute so query keys stay stable between renders. */
function rangeFor(p: Period, tick: number) {
  const to = Math.ceil(tick / 60_000) * 60_000;
  return { from: new Date(to - PERIODS[p].ms).toISOString(), to: new Date(to).toISOString() };
}

/** Page body; roles come from the caller so the content can be rendered and tested without a session. */
export function StorageMonitoringContent({ roles }: { roles: readonly string[] }) {
  const canManage = roles.includes("admin");
  const canViewHistory = roles.includes("admin") || roles.includes("auditor");
  const canSeeEvents = canViewMonitoring(roles);
  const qc = useQueryClient();

  const [period, setPeriod] = useState<Period>("24h");
  const [tick, setTick] = useState(() => Date.now());
  const range = useMemo(() => rangeFor(period, tick), [period, tick]);
  // Slide the window forward every minute so new events enter the period.
  useEffect(() => { const h = setInterval(() => setTick(Date.now()), 60_000); return () => clearInterval(h); }, []);
  const [tab, setTab] = useState("paths");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [eventScope, setEventScope] = useState<Pick<EventScope, "targetId" | "policyMatchOnly">>({ targetId: null, policyMatchOnly: false });

  const targets = useStorageTargets();
  const counts = useStorageEventCounts(range.from, range.to, canSeeEvents);
  const policies = useStoragePolicies();
  const { setEnabled, remove } = useStorageMutations();

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<StorageTarget | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [testing, setTesting] = useState<StorageTarget | null>(null);
  const [pausing, setPausing] = useState<StorageTarget | null>(null);
  const [removing, setRemoving] = useState<StorageTarget | null>(null);

  const list = useMemo(() => targets.data ?? [], [targets.data]);
  const detail = detailId ? list.find((t) => t.id === detailId) ?? null : null;
  const policyNames = useMemo(() => new Map((policies.data ?? []).map((p) => [p.id, p.name])), [policies.data]);

  const summary = useMemo(() => {
    const now = Date.now();
    const states = list.map((t) => effectiveHealth(t, now).state);
    const active = list.filter((t) => t.enabled).length;
    return {
      active,
      paused: list.length - active,
      unhealthy: list.filter((t, i) => t.enabled && isUnhealthy(states[i])).length,
      reporting: states.filter((s) => s === "healthy" || s === "degraded").length,
    };
  }, [list]);

  const refresh = () => {
    setTick(Date.now());
    void qc.invalidateQueries({ queryKey: storageKeys.targets });
    void qc.invalidateQueries({ queryKey: ["storage-monitoring", "counts"] });
    void qc.invalidateQueries({ queryKey: ["storage-monitoring", "events"] });
  };

  const openAdd = () => { setEditing(null); setFormOpen(true); };
  const openEdit = (t: StorageTarget) => { setEditing(t); setFormOpen(true); };

  const toggle = async (t: StorageTarget) => {
    if (t.enabled) { setPausing(t); return; }
    try {
      await setEnabled.mutateAsync({ id: t.id, version: t.version, enabled: true });
      toast.success(`Resumed monitoring of "${t.name}". Changes made while paused were not recorded.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not resume");
    }
  };
  const confirmPause = async () => {
    if (!pausing) return;
    try {
      await setEnabled.mutateAsync({ id: pausing.id, version: pausing.version, enabled: false });
      toast.success(`Paused monitoring of "${pausing.name}"`);
      setPausing(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not pause");
    }
  };
  const confirmRemove = async () => {
    if (!removing) return;
    try {
      await remove.mutateAsync(removing.id);
      toast.success(`Removed "${removing.name}". Existing events are kept until retention expires.`);
      if (detailId === removing.id) setDetailId(null);
      setRemoving(null);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove");
    }
  };

  const lastEvent = counts.data?.lastEventAt ?? null;
  const sensorLine = targets.isLoading ? "Checking sensors…"
    : targets.error ? "Sensor health unavailable"
    : list.length === 0 ? "No targets configured"
    : `${summary.reporting} of ${list.length} target${list.length === 1 ? "" : "s"} reporting${summary.unhealthy ? ` · ${summary.unhealthy} need attention` : ""}`;

  return (
    <>
      <div className="space-y-5">
        {storageApi.mode === "mock" && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border-2 border-dashed border-amber-500 bg-amber-500/10 p-3 text-sm">
            <FlaskRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
            <p><strong>Demo data.</strong> This page is running against an in-memory mock (VITE_STORAGE_MONITORING_MOCK). Nothing shown is live monitoring and changes are not saved.</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <div className="mr-auto min-w-0">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-live="polite">
              <span className="inline-flex items-center gap-1.5">
                <span className={summary.unhealthy ? "h-2 w-2 rounded-full bg-destructive" : list.length ? "h-2 w-2 rounded-full bg-success" : "h-2 w-2 rounded-full bg-muted-foreground"} aria-hidden />
                <span className="font-medium text-foreground">{sensorLine}</span>
              </span>
              {canSeeEvents && (
                <span>Last event received: {counts.isLoading ? "…" : lastEvent ? <time dateTime={lastEvent} title={new Date(lastEvent).toLocaleString()}>{formatDistanceToNow(new Date(lastEvent), { addSuffix: true })}</time> : "none"}</span>
              )}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Endpoint agent file events (not tied to a target) remain on <Link to="/storage-activity" className="underline underline-offset-2">File Activity</Link>.
            </p>
          </div>
          <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
            <SelectTrigger className="h-9 w-[150px] text-xs" aria-label="Time range"><SelectValue /></SelectTrigger>
            <SelectContent>{(Object.keys(PERIODS) as Period[]).map((p) => <SelectItem key={p} value={p}>{PERIODS[p].label}</SelectItem>)}</SelectContent>
          </Select>
          <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={refresh} disabled={targets.isFetching}>
            <RefreshCw className={targets.isFetching ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} aria-hidden />Refresh
          </Button>
          {canManage && (
            <Button size="sm" className="h-9 gap-1.5" onClick={openAdd}><FolderPlus className="h-3.5 w-3.5" aria-hidden />Add monitored path</Button>
          )}
        </div>

        <DataSourcesNote />

        <OverviewCards
          data={{
            activeTargets: summary.active, pausedTargets: summary.paused, unhealthyTargets: summary.unhealthy,
            eventsInPeriod: canSeeEvents ? counts.data?.eventsInPeriod ?? null : null,
            policyMatchesInPeriod: canSeeEvents ? counts.data?.policyMatchesInPeriod ?? null : null,
          }}
          targetsLoading={targets.isLoading}
          countsLoading={canSeeEvents && counts.isLoading}
          targetsError={targets.error ? (targets.error as Error).message : null}
          countsError={!canSeeEvents ? "Not available for your role" : counts.error ? (counts.error as Error).message : null}
          periodLabel={PERIODS[period].label}
          onShowUnhealthy={() => { setTab("paths"); setStatusFilter("attention"); }}
          onShowPolicyMatches={() => { setTab("activity"); setEventScope({ targetId: null, policyMatchOnly: true }); }}
        />

        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="paths">Monitored paths</TabsTrigger>
            {canSeeEvents && <TabsTrigger value="activity">Activity</TabsTrigger>}
          </TabsList>
          <TabsContent value="paths">
            <TargetsTable
              targets={list}
              loading={targets.isLoading}
              error={targets.error ? (targets.error as Error).message : null}
              onRetry={() => targets.refetch()}
              canManage={canManage}
              policyNames={policyNames}
              status={statusFilter}
              onStatusChange={setStatusFilter}
              actions={{
                onView: (t) => setDetailId(t.id), onEdit: openEdit, onToggle: toggle, onTest: setTesting, onRemove: setRemoving, onAdd: openAdd,
              }}
            />
          </TabsContent>
          {canSeeEvents && (
            <TabsContent value="activity">
              <EventsView
                scope={{ ...range, ...eventScope }}
                onScopeChange={(s) => setEventScope((cur) => ({ ...cur, ...s }))}
                targets={list}
                canExport={canSeeEvents}
              />
            </TabsContent>
          )}
        </Tabs>
      </div>

      {canManage && <TargetFormDialog open={formOpen} onOpenChange={setFormOpen} target={editing} />}
      {canManage && <TestTargetDialog target={testing} onClose={() => setTesting(null)} />}
      {canManage && <PauseDialog target={pausing} busy={setEnabled.isPending} onCancel={() => setPausing(null)} onConfirm={confirmPause} />}
      {canManage && <RemoveDialog target={removing} busy={remove.isPending} onCancel={() => setRemoving(null)} onConfirm={confirmRemove} />}
      <TargetDetailSheet
        target={detail}
        onClose={() => setDetailId(null)}
        canManage={canManage}
        canViewHistory={canViewHistory}
        policies={policies.data ?? []}
        onEdit={openEdit}
        onToggle={toggle}
        onTest={setTesting}
        onRemove={setRemoving}
      />
    </>
  );
}

const StorageMonitoringPage = () => {
  const { roles } = useAuth();
  return (
    <AppLayout title="Storage Monitoring" subtitle="Configure monitored local paths and SMB/CIFS or NFS shares, check sensor health and review file activity">
      <StorageMonitoringContent roles={roles} />
    </AppLayout>
  );
};

export default StorageMonitoringPage;
