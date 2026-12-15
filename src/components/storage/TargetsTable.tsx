import { useMemo, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Eye, FlaskConical, FolderPlus, Lock, MoreHorizontal,
  Pause, Pencil, Play, Search, Trash2, X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { effectiveHealth, isUnhealthy, type HealthState } from "@/lib/storage-monitoring/health";
import { displayLocation } from "@/lib/storage-monitoring/validation";
import type { EventSource, StorageTarget, TargetType } from "@/lib/storage-monitoring/types";
import { LABELS } from "@/lib/storage-monitoring/capabilities";
import { HealthBadge, ProtocolBadge, SourceBadge } from "./badges";

export type StatusFilter = "all" | "enabled" | "paused" | "attention";
type SortKey = "name" | "health" | "lastSeen" | "events";
const PAGE_SIZE = 10;
const ALL = "__all__";

const HEALTH_RANK: Record<HealthState, number> = { error: 0, stale: 1, degraded: 2, pending: 3, healthy: 4, paused: 5 };

export interface TargetActions {
  onView: (t: StorageTarget) => void;
  onEdit: (t: StorageTarget) => void;
  onToggle: (t: StorageTarget) => void;
  onTest: (t: StorageTarget) => void;
  onRemove: (t: StorageTarget) => void;
  onAdd: () => void;
}

export function TargetsTable({ targets, loading, error, onRetry, canManage, policyNames, status, onStatusChange, actions }: {
  targets: StorageTarget[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  canManage: boolean;
  policyNames: Map<string, string>;
  status: StatusFilter;
  onStatusChange: (s: StatusFilter) => void;
  actions: TargetActions;
}) {
  const [search, setSearch] = useState("");
  const [protocol, setProtocol] = useState<TargetType | typeof ALL>(ALL);
  const [source, setSource] = useState<EventSource | typeof ALL>(ALL);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "health", asc: true });
  const [page, setPage] = useState(0);

  // Recomputed whenever targets refetch (every 30 s), which also refreshes staleness.
  const rows = useMemo(() => {
    const now = Date.now();
    const q = search.trim().toLowerCase();
    const list = targets
      .map((t) => ({ t, h: effectiveHealth(t, now), loc: displayLocation(t) }))
      .filter(({ t, h, loc }) =>
        (!q || [t.name, loc, t.owner ?? "", t.businessUnit ?? "", ...t.tags].some((s) => s.toLowerCase().includes(q)))
        && (protocol === ALL || t.targetType === protocol)
        && (source === ALL || t.eventSource === source)
        && (status === "all" || (status === "enabled" && t.enabled) || (status === "paused" && !t.enabled) || (status === "attention" && t.enabled && isUnhealthy(h.state))));
    const dir = sort.asc ? 1 : -1;
    list.sort((a, b) => {
      let c = 0;
      if (sort.key === "name") c = a.t.name.localeCompare(b.t.name);
      else if (sort.key === "health") c = HEALTH_RANK[a.h.state] - HEALTH_RANK[b.h.state];
      else if (sort.key === "lastSeen") c = Date.parse(a.h.lastSeenAt ?? "0") - Date.parse(b.h.lastSeenAt ?? "0");
      else c = a.t.recentEventCount - b.t.recentEventCount;
      return c * dir || a.t.name.localeCompare(b.t.name);
    });
    return list;
  }, [targets, search, protocol, source, status, sort]);

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages - 1);
  const visible = rows.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
  const filtered = !!search || protocol !== ALL || source !== ALL || status !== "all";

  const toggleSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, asc: !s.asc } : { key, asc: key === "name" || key === "health" }));
  const SortHead = ({ k, children, className }: { k: SortKey; children: React.ReactNode; className?: string }) => {
    const active = sort.key === k;
    const Icon = !active ? ArrowUpDown : sort.asc ? ArrowUp : ArrowDown;
    return (
      <TableHead className={className} aria-sort={active ? (sort.asc ? "ascending" : "descending") : "none"}>
        <button type="button" onClick={() => toggleSort(k)} className="inline-flex items-center gap-1 rounded hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {children}<Icon className="h-3 w-3" aria-hidden />
        </button>
      </TableHead>
    );
  };

  return (
    <section aria-labelledby="targets-heading" className="rounded-xl border border-border/60 bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 p-3">
        <h2 id="targets-heading" className="mr-auto text-sm font-semibold">Monitored paths</h2>
        <div className="relative w-full sm:w-56">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search monitored paths" placeholder="Search name, path, tag…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(0); }} className="h-8 pl-8 text-xs" maxLength={200} />
        </div>
        <Select value={protocol} onValueChange={(v) => { setProtocol(v as TargetType | typeof ALL); setPage(0); }}>
          <SelectTrigger className="h-8 w-[130px] text-xs" aria-label="Filter by protocol"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All protocols</SelectItem>
            <SelectItem value="local">Local</SelectItem>
            <SelectItem value="smb">SMB/CIFS</SelectItem>
            <SelectItem value="nfs">NFS</SelectItem>
          </SelectContent>
        </Select>
        <Select value={source} onValueChange={(v) => { setSource(v as EventSource | typeof ALL); setPage(0); }}>
          <SelectTrigger className="h-8 w-[170px] text-xs" aria-label="Filter by event source"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {(Object.keys(LABELS.source) as EventSource[]).map((s) => <SelectItem key={s} value={s}>{LABELS.source[s]}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={(v) => { onStatusChange(v as StatusFilter); setPage(0); }}>
          <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Filter by status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any status</SelectItem>
            <SelectItem value="enabled">Enabled</SelectItem>
            <SelectItem value="paused">Paused</SelectItem>
            <SelectItem value="attention">Needs attention</SelectItem>
          </SelectContent>
        </Select>
        {filtered && (
          <Button variant="ghost" size="sm" className="h-8 gap-1 text-xs" onClick={() => { setSearch(""); setProtocol(ALL); setSource(ALL); onStatusChange("all"); setPage(0); }}>
            <X className="h-3.5 w-3.5" aria-hidden /> Clear
          </Button>
        )}
      </div>

      {loading ? (
        <div className="space-y-2 p-4" aria-busy="true" aria-label="Loading monitored paths">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
        </div>
      ) : error ? (
        <div className="flex flex-col items-center gap-3 p-10 text-center" role="alert">
          <p className="text-sm text-destructive">Could not load monitored paths: {error}</p>
          <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
        </div>
      ) : targets.length === 0 ? (
        <div className="flex flex-col items-center gap-3 p-12 text-center">
          <FolderPlus className="h-8 w-8 text-muted-foreground/50" aria-hidden />
          <div>
            <p className="text-sm font-medium">No monitored paths yet</p>
            <p className="mt-1 max-w-md text-xs text-muted-foreground">
              Add a local folder, SMB/CIFS share or NFS export. Nothing on shared storage is monitored until a target is configured and its sensor reports.
            </p>
          </div>
          {canManage ? <Button size="sm" onClick={actions.onAdd}>Add monitored path</Button> : <p className="text-xs text-muted-foreground">Ask an administrator to add one.</p>}
        </div>
      ) : rows.length === 0 ? (
        <p className="p-10 text-center text-sm text-muted-foreground">No monitored paths match these filters.</p>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <SortHead k="name">Name / location</SortHead>
                <TableHead className="hidden lg:table-cell">Protocol</TableHead>
                <TableHead className="hidden md:table-cell">Source</TableHead>
                <TableHead className="hidden xl:table-cell">Recursive</TableHead>
                <TableHead className="hidden xl:table-cell">Policy</TableHead>
                <SortHead k="health">Health</SortHead>
                <SortHead k="lastSeen" className="hidden md:table-cell">Last report</SortHead>
                <SortHead k="events" className="hidden sm:table-cell text-right">24 h events</SortHead>
                <TableHead className="w-10"><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map(({ t, h, loc }) => (
                <TableRow key={t.id} className={cn("cursor-pointer", !t.enabled && "bg-muted/40")} onClick={() => actions.onView(t)}>
                  <TableCell className="max-w-[150px] sm:max-w-[280px]">
                    <button type="button" className="block max-w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded"
                      onClick={(e) => { e.stopPropagation(); actions.onView(t); }} aria-label={`View details for ${t.name}`}>
                      <span className={cn("block truncate text-sm font-medium", !t.enabled && "text-muted-foreground")}>{t.name}</span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground" title={loc}>{loc}</span>
                    </button>
                    {t.credentialRef && (
                      <span className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground"><Lock className="h-2.5 w-2.5" aria-hidden />Credential reference configured</span>
                    )}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell"><ProtocolBadge type={t.targetType} /></TableCell>
                  <TableCell className="hidden md:table-cell"><SourceBadge source={t.eventSource} /></TableCell>
                  <TableCell className="hidden xl:table-cell text-xs">{t.recursive ? "Yes" : "Top level only"}</TableCell>
                  <TableCell className="hidden xl:table-cell max-w-[160px] truncate text-xs">
                    {t.policyId ? policyNames.get(t.policyId) ?? <span className="text-muted-foreground">Unknown policy</span> : <span className="text-muted-foreground">None</span>}
                  </TableCell>
                  <TableCell><HealthBadge state={h.state} description={h.description} /></TableCell>
                  <TableCell className="hidden md:table-cell text-xs text-muted-foreground">
                    {h.lastSeenAt ? <time dateTime={h.lastSeenAt} title={new Date(h.lastSeenAt).toLocaleString()}>{formatDistanceToNow(new Date(h.lastSeenAt), { addSuffix: true })}</time> : "Never"}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-right text-xs tabular-nums">{t.recentEventCount}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions for ${t.name}`}><MoreHorizontal className="h-4 w-4" /></Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => actions.onView(t)}><Eye className="mr-2 h-3.5 w-3.5" />View details</DropdownMenuItem>
                        {canManage && (
                          <>
                            <DropdownMenuItem onSelect={() => actions.onEdit(t)}><Pencil className="mr-2 h-3.5 w-3.5" />Edit</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => actions.onTest(t)}><FlaskConical className="mr-2 h-3.5 w-3.5" />Test connection</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => actions.onToggle(t)}>
                              {t.enabled ? <><Pause className="mr-2 h-3.5 w-3.5" />Pause monitoring</> : <><Play className="mr-2 h-3.5 w-3.5" />Resume monitoring</>}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => actions.onRemove(t)}><Trash2 className="mr-2 h-3.5 w-3.5" />Remove</DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex items-center justify-between border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
            <span aria-live="polite">{rows.length} target{rows.length === 1 ? "" : "s"}{filtered ? ` (of ${targets.length})` : ""}</span>
            {pages > 1 && (
              <div className="flex items-center gap-1">
                <span>Page {current + 1} of {pages}</span>
                <Button variant="ghost" size="icon" className="h-7 w-7" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
                <Button variant="ghost" size="icon" className="h-7 w-7" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
