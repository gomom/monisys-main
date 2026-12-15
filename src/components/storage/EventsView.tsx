import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { ChevronLeft, ChevronRight, FileDown, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useStorageEvents } from "@/hooks/useStorageMonitoring";
import { storageApi } from "@/lib/storage-monitoring/api";
import { LABELS } from "@/lib/storage-monitoring/capabilities";
import { downloadText, toCsv } from "@/lib/export-csv";
import {
  OPERATIONS, SEVERITIES, type Attribution, type EventFilters, type EventSource, type Operation, type Severity,
  type StorageEvent, type StorageTarget,
} from "@/lib/storage-monitoring/types";
import { AttributionBadge, BasisBadge, SeverityBadge } from "./badges";
import { EventDetailSheet } from "./EventDetailSheet";

const ALL = "__all__";
const PAGE_SIZE = 25;
const EXPORT_MAX = 1000;

const OPERATION_LABEL = LABELS.operation;

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => { const h = setTimeout(() => setV(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}

export interface EventScope {
  from: string;
  to: string;
  targetId: string | null;
  policyMatchOnly: boolean;
}

export function EventsView({ scope, onScopeChange, targets, canExport, compact }: {
  scope: EventScope;
  onScopeChange?: (s: Partial<EventScope>) => void;
  targets: StorageTarget[];
  canExport: boolean;
  /** Embedded in the target drawer: fewer filters, smaller page. */
  compact?: boolean;
}) {
  const [operation, setOperation] = useState<Operation | typeof ALL>(ALL);
  const [severity, setSeverity] = useState<Severity | typeof ALL>(ALL);
  const [source, setSource] = useState<EventSource | typeof ALL>(ALL);
  const [attribution, setAttribution] = useState<Attribution | typeof ALL>(ALL);
  const [actorRaw, setActorRaw] = useState("");
  const [pathRaw, setPathRaw] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<StorageEvent | null>(null);
  const [exporting, setExporting] = useState(false);
  const actor = useDebounced(actorRaw);
  const path = useDebounced(pathRaw);
  const pageSize = compact ? 10 : PAGE_SIZE;

  const filters: EventFilters = useMemo(() => ({
    from: scope.from, to: scope.to, targetId: scope.targetId ?? undefined, policyMatchOnly: scope.policyMatchOnly,
    operations: operation === ALL ? undefined : [operation], severities: severity === ALL ? undefined : [severity],
    sources: source === ALL ? undefined : [source], attributions: attribution === ALL ? undefined : [attribution],
    actor: actor || undefined, pathContains: path || undefined, page, pageSize,
  }), [scope, operation, severity, source, attribution, actor, path, page, pageSize]);

  // Any filter change returns to the first page.
  useEffect(() => { setPage(0); }, [scope, operation, severity, source, attribution, actor, path]);

  const q = useStorageEvents(filters);
  const total = q.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const hasFilters = operation !== ALL || severity !== ALL || source !== ALL || attribution !== ALL || !!actorRaw || !!pathRaw || scope.policyMatchOnly || (!compact && !!scope.targetId);

  const clear = () => {
    setOperation(ALL); setSeverity(ALL); setSource(ALL); setAttribution(ALL); setActorRaw(""); setPathRaw("");
    onScopeChange?.({ policyMatchOnly: false, ...(compact ? {} : { targetId: null }) });
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const rows: StorageEvent[] = [];
      for (let p = 0; rows.length < EXPORT_MAX; p++) {
        const r = await storageApi.listEvents({ ...filters, page: p, pageSize: 200 });
        rows.push(...r.rows);
        if (r.rows.length < 200 || rows.length >= r.total) break;
      }
      const out = rows.slice(0, EXPORT_MAX);
      await storageApi.logExport(out.length, scope.from, scope.to);
      // Metadata only; no file contents exist in events.
      downloadText(`storage-events-${scope.from.slice(0, 10)}-to-${scope.to.slice(0, 10)}.csv`, toCsv(
        ["event_id", "trace_id", "occurred_at", "target", "operation", "basis", "object_path", "dest_path", "actor", "attribution", "source", "result", "policy", "severity"],
        out.map((e) => [e.id, e.traceId, e.occurredAt, e.targetName, e.operation, e.operationBasis, e.objectPath, e.destPath, e.actor, e.attribution, e.eventSource, e.result, e.policyName, e.severity]),
      ));
      toast.success(`Exported ${out.length} event${out.length === 1 ? "" : "s"}${total > EXPORT_MAX ? ` (first ${EXPORT_MAX} of ${total})` : ""}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  return (
    <section aria-label="File activity" className={cn(!compact && "rounded-xl border border-border/60 bg-card")}>
      <div className={cn("flex flex-wrap items-end gap-2", !compact && "border-b border-border/60 p-3")}>
        {!compact && (
          <div className="w-full sm:w-auto">
            <Label htmlFor="ev-target" className="sr-only">Monitored path</Label>
            <Select value={scope.targetId ?? ALL} onValueChange={(v) => onScopeChange?.({ targetId: v === ALL ? null : v })}>
              <SelectTrigger id="ev-target" className="h-8 w-full text-xs sm:w-[200px]" aria-label="Filter by monitored path"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All monitored paths</SelectItem>
                {targets.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        <Select value={operation} onValueChange={(v) => setOperation(v as Operation | typeof ALL)}>
          <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Filter by event type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All event types</SelectItem>
            {OPERATIONS.map((o) => <SelectItem key={o} value={o}>{OPERATION_LABEL[o]}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Filter by user or service identity" placeholder="User or service…" value={actorRaw} onChange={(e) => setActorRaw(e.target.value)} className="h-8 w-[160px] pl-8 text-xs" maxLength={256} />
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Filter by file or directory path" placeholder="Path contains…" value={pathRaw} onChange={(e) => setPathRaw(e.target.value)} className="h-8 w-[180px] pl-8 text-xs" maxLength={1024} />
        </div>
        {!compact && (
          <>
            <Select value={severity} onValueChange={(v) => setSeverity(v as Severity | typeof ALL)}>
              <SelectTrigger className="h-8 w-[130px] text-xs" aria-label="Filter by severity"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Any severity</SelectItem>
                {SEVERITIES.map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={source} onValueChange={(v) => setSource(v as EventSource | typeof ALL)}>
              <SelectTrigger className="h-8 w-[170px] text-xs" aria-label="Filter by event source"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Any source</SelectItem>
                {(Object.keys(LABELS.source) as EventSource[]).map((s) => <SelectItem key={s} value={s}>{LABELS.source[s]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={attribution} onValueChange={(v) => setAttribution(v as Attribution | typeof ALL)}>
              <SelectTrigger className="h-8 w-[170px] text-xs" aria-label="Filter by attribution confidence"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Any attribution</SelectItem>
                <SelectItem value="verified">Server-attributed</SelectItem>
                <SelectItem value="reported">Endpoint user</SelectItem>
                <SelectItem value="unknown">Unattributed</SelectItem>
              </SelectContent>
            </Select>
          </>
        )}
        <div className="flex items-center gap-2 px-1">
          <Switch id={compact ? "ev-pm-c" : "ev-pm"} checked={scope.policyMatchOnly} onCheckedChange={(v) => onScopeChange?.({ policyMatchOnly: v })} />
          <Label htmlFor={compact ? "ev-pm-c" : "ev-pm"} className="text-xs">Policy matches only</Label>
        </div>
        {hasFilters && <Button variant="ghost" size="sm" className="h-8 gap-1 text-xs" onClick={clear}><X className="h-3.5 w-3.5" aria-hidden />Clear</Button>}
        {!compact && canExport && (
          <Button variant="outline" size="sm" className="ml-auto h-8 gap-1.5 text-xs" onClick={exportCsv} disabled={exporting || total === 0}>
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileDown className="h-3.5 w-3.5" aria-hidden />}Export CSV
          </Button>
        )}
      </div>

      {q.isLoading ? (
        <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading events">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
      ) : q.error ? (
        <div className="flex flex-col items-center gap-3 p-10 text-center" role="alert">
          <p className="text-sm text-destructive">Could not load events: {(q.error as Error).message}</p>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
        </div>
      ) : total === 0 ? (
        <div className="p-10 text-center">
          <p className="text-sm font-medium">No events {hasFilters ? "match these filters" : "in this period"}</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-muted-foreground">
            No events means nothing was <em>observed</em>. Check each target's health: a stale or failing sensor also produces no events.
          </p>
        </div>
      ) : (
        <>
          <div className={cn("overflow-x-auto", q.isFetching && "opacity-70 transition-opacity")}>
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="w-[130px]">Time</TableHead>
                  <TableHead>Operation</TableHead>
                  <TableHead>Object</TableHead>
                  <TableHead className="hidden md:table-cell">Actor</TableHead>
                  {!compact && <TableHead className="hidden lg:table-cell">Target / source</TableHead>}
                  <TableHead className="hidden sm:table-cell">Result</TableHead>
                  <TableHead>Policy</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data?.rows.map((e) => (
                  <TableRow key={e.id} className="cursor-pointer" onClick={() => setSelected(e)}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                      <button type="button" className="rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={(ev) => { ev.stopPropagation(); setSelected(e); }} aria-label={`Open event ${e.id}`}>
                        <time dateTime={e.occurredAt}>{format(new Date(e.occurredAt), "MMM d, HH:mm:ss")}</time>
                      </button>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <span className="text-xs font-medium">{OPERATION_LABEL[e.operation]}</span>
                        <BasisBadge basis={e.operationBasis} />
                      </div>
                    </TableCell>
                    <TableCell className="max-w-[260px]">
                      <span className="block truncate font-mono text-[11px]" title={e.objectPath}>{e.objectPath}</span>
                      {e.destPath && <span className="block truncate font-mono text-[11px] text-muted-foreground" title={e.destPath}>→ {e.destPath}</span>}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <div className="flex flex-col items-start gap-1">
                        <span className="max-w-[160px] truncate text-xs">{e.actor ?? <span className="text-muted-foreground">Unknown</span>}</span>
                        <AttributionBadge attribution={e.attribution} />
                      </div>
                    </TableCell>
                    {!compact && (
                      <TableCell className="hidden lg:table-cell">
                        <span className="block max-w-[160px] truncate text-xs">{e.targetName}{e.targetId === null && <span className="text-muted-foreground"> (removed)</span>}</span>
                        <span className="text-[11px] text-muted-foreground">{LABELS.source[e.eventSource]}</span>
                      </TableCell>
                    )}
                    <TableCell className="hidden sm:table-cell text-xs capitalize">
                      <span className={cn(e.result === "failure" && "text-destructive")}>{e.result}</span>
                    </TableCell>
                    <TableCell>
                      {e.policyMatch ? (
                        <div className="flex flex-col items-start gap-1">
                          <SeverityBadge severity={e.severity} />
                          <span className="max-w-[140px] truncate text-[11px] text-muted-foreground">{e.policyName ?? "Policy"}</span>
                        </div>
                      ) : <span className="text-xs text-muted-foreground">No match</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
            <span aria-live="polite">{total.toLocaleString()} event{total === 1 ? "" : "s"}</span>
            <div className="flex items-center gap-1">
              <span>Page {page + 1} of {pages}</span>
              <Button variant="ghost" size="icon" className="h-7 w-7" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
              <Button variant="ghost" size="icon" className="h-7 w-7" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
            </div>
          </div>
        </>
      )}
      <EventDetailSheet event={selected} onClose={() => setSelected(null)} />
    </section>
  );
}
