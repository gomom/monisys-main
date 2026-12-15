import { useMemo, useState } from "react";
import { format, formatDistanceToNow, subDays } from "date-fns";
import { AlertTriangle, FlaskConical, Lock, Pause, Pencil, Play, Trash2, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { useTargetHistory } from "@/hooks/useStorageMonitoring";
import { LABELS, attributionLevel, categorySupport, coverageNotes } from "@/lib/storage-monitoring/capabilities";
import { activityStatement, effectiveHealth, remediationFor } from "@/lib/storage-monitoring/health";
import { displayLocation } from "@/lib/storage-monitoring/validation";
import type { PolicyOption, StorageTarget } from "@/lib/storage-monitoring/types";
import { HealthBadge, ProtocolBadge, SourceBadge, SupportBadge } from "./badges";
import { CoveragePanel } from "./CoveragePanel";
import { EventsView, type EventScope } from "./EventsView";

function When({ iso, never = "Never" }: { iso: string | null; never?: string }) {
  if (!iso) return <span className="text-muted-foreground">{never}</span>;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return <span className="text-muted-foreground">Invalid time</span>;
  return <time dateTime={iso} title={d.toLocaleString()}>{formatDistanceToNow(d, { addSuffix: true })}</time>;
}

function Item({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-muted-foreground">{k}</dt>
      <dd className="break-words text-xs">{children}</dd>
    </div>
  );
}

export function TargetDetailSheet({ target, onClose, canManage, canViewHistory, policies, onEdit, onToggle, onTest, onRemove }: {
  target: StorageTarget | null;
  onClose: () => void;
  canManage: boolean;
  canViewHistory: boolean;
  policies: PolicyOption[];
  onEdit: (t: StorageTarget) => void;
  onToggle: (t: StorageTarget) => void;
  onTest: (t: StorageTarget) => void;
  onRemove: (t: StorageTarget) => void;
}) {
  const [tab, setTab] = useState("overview");
  const [policyMatchOnly, setPolicyMatchOnly] = useState(false);
  const history = useTargetHistory(target?.id ?? null, !!target && canViewHistory && tab === "history");
  // Stable for the lifetime of the open drawer so the events query key does not churn.
  const range = useMemo(() => ({ from: subDays(new Date(), 7).toISOString(), to: new Date(Date.now() + 60_000).toISOString() }), [target?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!target) return <Sheet open={false} onOpenChange={() => onClose()} />;

  const h = effectiveHealth(target);
  const policy = target.policyId ? policies.find((p) => p.id === target.policyId) : null;
  const scope: EventScope = { ...range, targetId: target.id, policyMatchOnly };
  const errors = target.status?.errors ?? [];

  return (
    <Sheet open={!!target} onOpenChange={(o) => { if (!o) { onClose(); setTab("overview"); setPolicyMatchOnly(false); } }}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        <SheetHeader className="space-y-2 pr-6">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle className="mr-1">{target.name}</SheetTitle>
            <HealthBadge state={h.state} description={h.description} />
          </div>
          <SheetDescription className="break-all font-mono text-xs">{displayLocation(target)}</SheetDescription>
          <div className="flex flex-wrap gap-1.5">
            <ProtocolBadge type={target.targetType} />
            <SourceBadge source={target.eventSource} />
          </div>
          {canManage && (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="outline" onClick={() => onEdit(target)}><Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden />Edit</Button>
              <Button size="sm" variant="outline" onClick={() => onTest(target)}><FlaskConical className="mr-1.5 h-3.5 w-3.5" aria-hidden />Test connection</Button>
              <Button size="sm" variant="outline" onClick={() => onToggle(target)}>
                {target.enabled ? <><Pause className="mr-1.5 h-3.5 w-3.5" aria-hidden />Pause</> : <><Play className="mr-1.5 h-3.5 w-3.5" aria-hidden />Resume</>}
              </Button>
              <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => onRemove(target)}><Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />Remove</Button>
            </div>
          )}
        </SheetHeader>

        {!target.enabled && (
          <p className="mt-4 rounded-md border bg-muted p-3 text-xs font-medium" role="status">Monitoring is paused. No events are collected for this path until it is resumed.</p>
        )}
        {(h.state === "stale" || h.state === "error") && (
          <p className="mt-4 flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs" role="alert">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden />{h.description}
          </p>
        )}

        <Tabs value={tab} onValueChange={setTab} className="mt-4">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="activity">Activity</TabsTrigger>
            {canViewHistory && <TabsTrigger value="history">Change history</TabsTrigger>}
          </TabsList>

          <TabsContent value="overview" className="space-y-5">
            <section aria-labelledby="sd-health" className="space-y-2">
              <h3 id="sd-health" className="text-xs font-semibold">Sensor health</h3>
              <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3 sm:grid-cols-4">
                <Item k="Last heartbeat"><When iso={target.status?.lastHeartbeatAt ?? null} /></Item>
                <Item k="Last event"><When iso={target.status?.lastEventAt ?? null} never="None observed" /></Item>
                <Item k="Last reconciliation">{target.eventSource === "reconciliation" ? <When iso={target.status?.lastReconcileAt ?? null} /> : <span className="text-muted-foreground">Not configured</span>}</Item>
                <Item k={target.eventSource === "server_audit" ? "Collector" : "Sensor"}>
                  <span className="font-mono">{target.sensorDeviceId}</span>
                  {target.status?.sensorVersion && <span className="block text-muted-foreground">v{target.status.sensorVersion}</span>}
                </Item>
              </dl>
              <p className="text-xs">{activityStatement(target)}</p>
            </section>

            {errors.length > 0 && (
              <section aria-labelledby="sd-errors" className="space-y-2">
                <h3 id="sd-errors" className="text-xs font-semibold">Recent errors</h3>
                <ul className="space-y-2">
                  {errors.map((e, i) => {
                    const r = remediationFor(e);
                    return (
                      <li key={`${e.code}-${i}`} className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
                        <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" aria-hidden />{r.title}
                          <span className="font-mono text-[10px] text-muted-foreground">{e.code}</span>
                          {e.at && <span className="text-[10px] font-normal text-muted-foreground"><When iso={e.at} /></span>}
                        </p>
                        {e.message && <p className="mt-1 text-[11px] text-muted-foreground">{e.message}</p>}
                        <p className="mt-2 flex items-center gap-1 text-[11px] font-medium"><Wrench className="h-3 w-3" aria-hidden />How to fix</p>
                        <ol className="ml-4 list-decimal text-[11px]">{r.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            <section aria-labelledby="sd-config" className="space-y-2">
              <h3 id="sd-config" className="text-xs font-semibold">Configuration</h3>
              <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3">
                <Item k="Source">{LABELS.source[target.eventSource]}{target.auditIntegration && <span className="block text-muted-foreground">{LABELS.integration[target.auditIntegration]}</span>}</Item>
                <Item k="Attribution">{LABELS.attribution[attributionLevel(target.targetType, target.eventSource)]}</Item>
                {target.targetType !== "local" && target.path && <Item k="Mount path"><span className="font-mono">{target.path}</span></Item>}
                {target.reconcileIntervalMinutes && <Item k="Scan interval">Every {target.reconcileIntervalMinutes} min</Item>}
                <Item k="Recursive">{target.recursive ? "Yes, including sub-folders" : "Top level only"}</Item>
                <Item k="Policy">{policy ? `${policy.name}${policy.status !== "active" ? ` (${policy.status.replace("_", " ")})` : ""}` : target.policyId ? "Unknown policy" : "None (record only)"}</Item>
                <Item k="Retention">{target.retentionDays ?? 180} days</Item>
                <Item k="SIEM forwarding">{target.forwardToSiem ? "Requested" : "Off"}</Item>
                <Item k="Credential">
                  {target.credentialRef ? <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" aria-hidden />Reference configured</span> : <span className="text-muted-foreground">None</span>}
                </Item>
                <Item k="File types">{target.fileExtensions.length ? target.fileExtensions.join(", ") : "All"}</Item>
                <Item k="Include">{target.includePatterns.length ? <span className="font-mono">{target.includePatterns.join(", ")}</span> : "Everything"}</Item>
                <Item k="Exclude">{target.excludePatterns.length ? <span className="font-mono">{target.excludePatterns.join(", ")}</span> : "Nothing"}</Item>
                {(target.owner || target.businessUnit || target.environment) && (
                  <Item k="Ownership">{[target.owner, target.businessUnit, target.environment].filter(Boolean).join(" · ")}</Item>
                )}
                {target.tags.length > 0 && <Item k="Tags">{target.tags.join(", ")}</Item>}
                <Item k="Last changed">{format(new Date(target.updatedAt), "yyyy-MM-dd HH:mm")} · v{target.version}</Item>
              </dl>
              <div className="flex flex-wrap gap-1.5">
                {target.eventCategories.map((c) => (
                  <span key={c} className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]">
                    {LABELS.category[c]} <SupportBadge support={categorySupport(target.targetType, target.eventSource, c)} />
                  </span>
                ))}
              </div>
            </section>

            <CoveragePanel notes={coverageNotes(target.targetType, target.eventSource, target.auditIntegration, target.recursive)} />
          </TabsContent>

          <TabsContent value="activity">
            <p className="mb-2 text-[11px] text-muted-foreground">Last 7 days.</p>
            <EventsView compact scope={scope} onScopeChange={(s) => s.policyMatchOnly !== undefined && setPolicyMatchOnly(s.policyMatchOnly)} targets={[target]} canExport={false} />
          </TabsContent>

          {canViewHistory && (
            <TabsContent value="history">
              {history.isLoading ? (
                <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
              ) : history.error ? (
                <p className="text-xs text-destructive" role="alert">Could not load change history: {(history.error as Error).message}</p>
              ) : !history.data?.length ? (
                <p className="text-xs text-muted-foreground">No recorded changes.</p>
              ) : (
                <ol className="space-y-2">
                  {history.data.map((h) => (
                    <li key={h.id} className="rounded-md border p-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{h.action.replace("storage_targets.", "").replace("storage_target.", "")}</span>
                        <time dateTime={h.occurredAt} className="text-muted-foreground">{format(new Date(h.occurredAt), "yyyy-MM-dd HH:mm:ss")}</time>
                      </div>
                      {h.changedColumns.length > 0 && <p className="mt-1 text-[11px] text-muted-foreground">Changed: {h.changedColumns.join(", ")}</p>}
                      {h.actorId && <p className="text-[11px] text-muted-foreground">By: <span className="font-mono">{h.actorId}</span></p>}
                    </li>
                  ))}
                </ol>
              )}
              <p className="mt-3 text-[11px] text-muted-foreground">From the tamper-evident audit log. Values are not recorded, only which fields changed.</p>
            </TabsContent>
          )}
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
