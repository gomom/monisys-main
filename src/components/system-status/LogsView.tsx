import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download, Eraser, Loader2, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { useLicense } from "@/hooks/useLicense";
import { useSystemLogs } from "@/hooks/useSystemLogs";
import { downloadText } from "@/lib/export-csv";
import { formatCount } from "@/lib/operations";
import {
  csvHeader, csvLines, exportFilename, filterArgs, hasClockSkew, isUuid, LIMITS, type LogFilters, logPageSchema, type LogRow,
  ndjsonLines, parseLogFilters, RANGE_PRESETS, type Severity, SEVERITIES, SOURCES, sourceLabel, writeLogFilters, zoomToBucket,
} from "@/lib/system-logs";
import { formatInZone, toLocalInputValue } from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { DeleteLogsDialog } from "./DeleteLogsDialog";
import { LogHistogram } from "./LogHistogram";
import { LogRowDetails } from "./LogRowDetails";
import { SeverityBadge } from "./severity";
import { SEVERITY_STYLE } from "./severity-style";

const ALL_SEVERITIES = SEVERITIES.map((s) => s.value) as Severity[];
const ALL = "__all__";

/**
 * System Status → Logs: every debug message, warning, error and significant event from agents,
 * server functions, scheduled jobs and the database, filterable and kept in the URL for
 * post-mortems. Admins and auditors read their own company's entries (the server enforces it);
 * admins can export; platform admins see every company and can delete.
 */
export function LogsView() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => parseLogFilters(params), [params]);
  const update = useCallback((patch: Partial<LogFilters>) => {
    setParams((prev) => writeLogFilters(prev, { ...parseLogFilters(prev), ...patch }), { replace: true });
  }, [setParams]);

  const { roles } = useAuth();
  const { data: license } = useLicense();
  const isAdmin = roles.includes("admin");
  const isPlatformAdmin = license?.isPlatformAdmin === true;
  const tz = useCompanyPrefs().data?.timezone ?? "UTC";

  const [expanded, setExpanded] = useState<string | null>(null);
  const [atTop, setAtTop] = useState(true);
  const topRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = topRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setAtTop(e.isIntersecting), { rootMargin: "200px 0px 0px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const logs = useSystemLogs(filters, {
    holdLive: !atTop || expanded !== null,
    onLiveIdle: () => { update({ live: false }); toast.info("Live updates stopped after 30 minutes without activity"); },
  });

  // Close an open row when the result set changes underneath it.
  useEffect(() => setExpanded(null), [logs.range]);

  const companiesQ = useQuery({
    queryKey: ["system-logs-companies"], enabled: isPlatformAdmin, staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, name").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const companyName = (id: string | null) => (id === null ? "Platform" : companiesQ.data?.find((c) => c.id === id)?.name ?? id.slice(0, 8));

  const [exporting, setExporting] = useState(false);
  const exportLogs = async (format: "csv" | "ndjson") => {
    if (exporting) return;
    setExporting(true);
    const range = { from: logs.range.from, to: logs.range.to };
    const args = filterArgs(filters, range);
    const chunks: string[] = format === "csv" ? [csvHeader()] : [];
    let cursor: unknown = null;
    let count = 0;
    let truncated = false;
    try {
      for (;;) {
        const { data, error } = await supabase.rpc("system_logs_export", { ...args, _format: format, _cursor: cursor as never });
        if (error) return void toast.error(error.message);
        const page = logPageSchema.parse(data);
        if (page.rows.length > 0) chunks.push(format === "csv" ? csvLines(page.rows) : ndjsonLines(page.rows));
        count += page.rows.length;
        if (!page.more || !page.next_cursor) break;
        if (count >= LIMITS.exportRows) { truncated = true; break; }
        cursor = page.next_cursor;
      }
      if (count === 0) return void toast.info("Nothing to export");
      const body = chunks.join(format === "csv" ? "\r\n" : "\n") + (format === "csv" ? "\r\n" : "\n");
      downloadText(exportFilename(format, range), body, format === "csv" ? "text/csv;charset=utf-8" : "application/x-ndjson", format === "csv");
      toast.success(truncated
        ? `Exported the newest ${formatCount(count)} entries (the limit). Narrow the time range to export the rest.`
        : `Exported ${formatCount(count)} entries`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  const onCorrelation = (id: string) => update({ correlation: id, severities: [], range: "7d", from: null, to: null, live: false, since: null });
  const onAround = (row: LogRow) => {
    const t = Date.parse(row.occurred_at);
    update({
      range: "custom", from: new Date(t - 5 * 60_000).toISOString(), to: new Date(t + 5 * 60_000).toISOString(),
      device: row.device_id, severities: [], live: false, since: null, correlation: null, q: "",
    });
  };

  const showDate = logs.range && Date.parse(logs.range.to) - Date.parse(logs.range.from) > 26 * 3600_000;
  const timeCell = (iso: string) => {
    const s = formatInZone(iso, tz);
    const ms = String(new Date(iso).getMilliseconds()).padStart(3, "0");
    return `${showDate ? `${s.slice(5, 10)} ` : ""}${s.slice(11)}.${ms}`;
  };

  return (
    <div className="space-y-3">
      <Toolbar
        filters={filters} update={update} facets={logs.facets} tz={tz}
        companies={isPlatformAdmin ? companiesQ.data ?? [] : null}
        actions={(
          <>
            <Button size="sm" variant="outline" onClick={logs.refresh} disabled={logs.loading}>
              <RefreshCw className={cn("h-3 w-3", logs.loading && "animate-spin")} /> Refresh
            </Button>
            <Button size="sm" variant="outline" onClick={() => update({ since: new Date().toISOString() })}
              title="Hide everything up to now; nothing is deleted and the link keeps this view">
              <Eraser className="h-3 w-3" /> Clear view
            </Button>
            {isAdmin || isPlatformAdmin ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={exporting}>
                    {exporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />} Export
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => void exportLogs("csv")}>CSV (spreadsheets)</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void exportLogs("ndjson")}>NDJSON (one JSON object per line)</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {isPlatformAdmin ? (
              <DeleteLogsDialog companyId={filters.company} companyLabel={filters.company ? companyName(filters.company) : "every company and the platform"} onDeleted={logs.refresh} />
            ) : null}
          </>
        )}
      />

      {filters.since ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          Hiding entries before {formatInZone(filters.since, tz)} ({tz}).
          <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => update({ since: null })}>Show them again</Button>
        </p>
      ) : null}
      {logs.range.error ? <p className="text-xs text-warning">{logs.range.error} Showing the last 24 hours instead.</p> : null}
      {logs.facetsError ? <p className="text-xs text-destructive">Counts could not be loaded: {logs.facetsError}</p> : null}

      <LogHistogram facets={logs.facets} range={logs.range} tz={tz} onZoom={(b) => logs.facets && update(zoomToBucket(filters, b, logs.facets.bucket_seconds))} />

      <div ref={topRef} />
      {logs.pending.length > 0 ? (
        <Button size="sm" variant="secondary" className="w-full" onClick={() => { logs.showPending(); setExpanded(null); topRef.current?.scrollIntoView({ behavior: "smooth" }); }}>
          {logs.pending.length} new {logs.pending.length === 1 ? "entry" : "entries"}, show
        </Button>
      ) : null}
      {logs.droppedTop > 0 ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          The newest {formatCount(logs.droppedTop)} entries were taken off the top to keep the list fast.
          <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={logs.refresh}>Back to the newest</Button>
        </p>
      ) : null}
      {logs.live ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-success" aria-hidden /> Live: checking every 5 seconds
          {!atTop || expanded ? " (new entries wait while you read)" : ""}.
          {logs.liveError ? <span className="text-destructive"> Last check failed: {logs.liveError}</span> : null}
        </p>
      ) : null}

      {logs.error ? (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/40 p-3 text-sm text-destructive">
          {logs.error} <Button size="sm" variant="outline" onClick={logs.refresh}>Retry</Button>
        </div>
      ) : null}

      <div className="rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-6"><span className="sr-only">Expand</span></TableHead>
              <TableHead className="whitespace-nowrap">{filters.group ? "Last seen" : "Time"} ({tz})</TableHead>
              <TableHead>Severity</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Module</TableHead>
              {isPlatformAdmin && !filters.company ? <TableHead>Company</TableHead> : null}
              <TableHead>Device</TableHead>
              <TableHead className="w-full">Message</TableHead>
              <TableHead className="text-right">{filters.group ? "Count" : "Repeats"}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {logs.loading && logs.rows.length === 0 && logs.groups.length === 0 ? (
              <TableRow><TableCell colSpan={9}><Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" /></TableCell></TableRow>
            ) : null}
            {!logs.loading && !logs.error && logs.rows.length === 0 && logs.groups.length === 0 ? (
              <TableRow><TableCell colSpan={9} className="py-6 text-center text-sm text-muted-foreground">No log entries match these filters.</TableCell></TableRow>
            ) : null}

            {(filters.group ? logs.groups.map((g) => ({ key: g.fingerprint, row: g.latest, count: g.occurrences, at: g.last_at, severity: g.severity, first: g.first_at }))
              : logs.rows.map((r) => ({ key: String(r.id), row: r, count: r.repeat_count, at: r.occurred_at, severity: r.severity, first: null as string | null })))
              .map(({ key, row, count, at, severity, first }) => {
                const open = expanded === key;
                return (
                  <Fragment key={key}>
                    <TableRow className={cn("cursor-pointer align-top", open && "bg-muted/50")} onClick={() => setExpanded(open ? null : key)}
                      aria-expanded={open} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setExpanded(open ? null : key); } }}>
                      <TableCell className="py-2">{open ? <ChevronDown className="h-3.5 w-3.5" aria-hidden /> : <ChevronRight className="h-3.5 w-3.5" aria-hidden />}</TableCell>
                      <TableCell className="whitespace-nowrap py-2 font-mono text-xs tabular-nums">
                        {timeCell(at)}
                        {!filters.group && hasClockSkew(row) ? <TriangleAlert className="ml-1 inline h-3 w-3 text-warning" aria-label="Device clock differs from the server by more than 5 minutes" /> : null}
                        {first ? <div className="text-muted-foreground">since {timeCell(first)}</div> : null}
                      </TableCell>
                      <TableCell className="py-2"><SeverityBadge severity={severity} /></TableCell>
                      <TableCell className="whitespace-nowrap py-2 text-xs">{sourceLabel(row.source)}</TableCell>
                      <TableCell className="whitespace-nowrap py-2 font-mono text-xs">{row.module}</TableCell>
                      {isPlatformAdmin && !filters.company ? <TableCell className="whitespace-nowrap py-2 text-xs">{companyName(row.company_id)}</TableCell> : null}
                      <TableCell className="whitespace-nowrap py-2 text-xs">{row.device_id ?? "—"}</TableCell>
                      <TableCell className="max-w-0 py-2">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm" title={row.message}>{row.message}</span>
                          {row.correlation_id ? (
                            <button type="button" className="shrink-0 rounded border px-1 font-mono text-[10px] text-muted-foreground hover:bg-muted"
                              title="Show every entry from this request" onClick={(e) => { e.stopPropagation(); onCorrelation(row.correlation_id as string); }}>
                              {row.correlation_id.slice(0, 8)}
                            </button>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="py-2 text-right tabular-nums">{count > 1 ? `×${formatCount(count)}` : ""}</TableCell>
                    </TableRow>
                    {open ? (
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableCell colSpan={9} className="p-0">
                          <LogRowDetails row={row} tz={tz} canSetDebug={isAdmin} onCorrelation={onCorrelation} onAround={onAround} />
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
          </TableBody>
        </Table>
      </div>

      {!filters.group && logs.more ? (
        <Button variant="outline" className="w-full" onClick={() => void logs.loadOlder()} disabled={logs.loadingOlder}>
          {logs.loadingOlder ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Load older entries
        </Button>
      ) : null}
      {filters.group ? <p className="text-xs text-muted-foreground">Grouped by message pattern (numbers and IDs ignored); the 200 most recent patterns.</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

function Toolbar({ filters, update, facets, tz, companies, actions }: {
  filters: LogFilters;
  update: (p: Partial<LogFilters>) => void;
  facets: ReturnType<typeof useSystemLogs>["facets"];
  tz: string;
  companies: { id: string; name: string }[] | null;
  actions: React.ReactNode;
}) {
  // Search: 300 ms after typing stops; under 2 characters searches nothing.
  const [q, setQ] = useState(filters.q);
  useEffect(() => setQ(filters.q), [filters.q]);
  useEffect(() => {
    if (q === filters.q) return;
    const t = window.setTimeout(() => update({ q }), 300);
    return () => window.clearTimeout(t);
  }, [q, filters.q, update]);

  const [cid, setCid] = useState(filters.correlation ?? "");
  useEffect(() => setCid(filters.correlation ?? ""), [filters.correlation]);
  const cidBad = cid.trim() !== "" && !isUuid(cid);
  const applyCid = () => { if (!cidBad) update({ correlation: cid.trim() ? cid.trim().toLowerCase() : null }); };

  const [device, setDevice] = useState(filters.device ?? "");
  useEffect(() => setDevice(filters.device ?? ""), [filters.device]);
  const applyDevice = () => update({ device: device.trim() ? device.trim().slice(0, LIMITS.device) : null });

  const [customFrom, setCustomFrom] = useState(() => toLocalInputValue(new Date(filters.from ?? Date.now() - 3600_000)));
  const [customTo, setCustomTo] = useState(() => toLocalInputValue(new Date(filters.to ?? Date.now())));
  const [showCustom, setShowCustom] = useState(filters.range === "custom");
  useEffect(() => {
    if (filters.range === "custom" && filters.from && filters.to) {
      setCustomFrom(toLocalInputValue(new Date(filters.from)));
      setCustomTo(toLocalInputValue(new Date(filters.to)));
      setShowCustom(true);
    }
  }, [filters.range, filters.from, filters.to]);
  const applyCustom = () => {
    const f = Date.parse(customFrom);
    const t = Date.parse(customTo);
    if (!Number.isFinite(f) || !Number.isFinite(t) || f >= t) return void toast.error("The start must be before the end.");
    if (t - f > 31 * 86_400_000) return void toast.error("The time range can be at most 31 days.");
    update({ range: "custom", from: new Date(f).toISOString(), to: new Date(t).toISOString(), live: false });
  };

  const effective = filters.severities.length > 0 ? filters.severities : ALL_SEVERITIES;
  const toggleSeverity = (v: Severity) => {
    const next = effective.includes(v) ? effective.filter((x) => x !== v) : [...effective, v];
    if (next.length === 0) return; // keep at least one
    update({ severities: next.length === ALL_SEVERITIES.length ? [] : next.sort((a, b) => a - b) });
  };

  const moduleOptions = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const x of facets?.top_modules ?? []) m.set(x.module, x.n);
    for (const x of filters.modules) if (!m.has(x)) m.set(x, null);
    return [...m.entries()];
  }, [facets, filters.modules]);

  return (
    <div className="space-y-2 rounded-lg border bg-card p-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <Label htmlFor="log-range" className="text-xs">Time range</Label>
          <Select value={showCustom ? "custom" : filters.range} onValueChange={(v) => {
            if (v === "custom") return setShowCustom(true);
            setShowCustom(false);
            update({ range: v as LogFilters["range"], from: null, to: null });
          }}>
            <SelectTrigger id="log-range" className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {RANGE_PRESETS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}
              <SelectItem value="custom">Custom…</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {showCustom ? (
          <div className="flex items-end gap-1">
            <div className="space-y-1">
              <Label htmlFor="log-from" className="text-xs">From (your local time)</Label>
              <Input id="log-from" type="datetime-local" className="w-48" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="log-to" className="text-xs">To</Label>
              <Input id="log-to" type="datetime-local" className="w-48" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
            </div>
            <Button size="sm" variant="secondary" onClick={applyCustom}>Apply</Button>
          </div>
        ) : null}

        <div className="min-w-[200px] flex-1 space-y-1">
          <Label htmlFor="log-q" className="text-xs">Search messages</Label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input id="log-q" className="pl-8" value={q} maxLength={LIMITS.search} placeholder={'Words, "exact phrase", -exclude'} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Severity" className="flex flex-wrap gap-1">
          {SEVERITIES.map((s) => {
            const on = effective.includes(s.value);
            const Icon = SEVERITY_STYLE[s.value].icon;
            const n = facets?.by_severity[String(s.value)] ?? 0;
            return (
              <Button key={s.value} size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} onClick={() => toggleSeverity(s.value)}
                className={cn("h-7 gap-1 px-2 text-xs", !on && "text-muted-foreground line-through decoration-1")}>
                <Icon className={cn("h-3.5 w-3.5", on && SEVERITY_STYLE[s.value].text)} aria-hidden />
                {s.label} <span className="tabular-nums text-muted-foreground">{formatCount(n)}</span>
              </Button>
            );
          })}
        </div>

        <Select value={filters.sources[0] ?? ALL} onValueChange={(v) => update({ sources: v === ALL ? [] : [v] })}>
          <SelectTrigger className="h-7 w-44 text-xs" aria-label="Source"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {SOURCES.map((s) => (
              <SelectItem key={s.value} value={s.value}>{s.label}{facets?.by_source[s.value] ? ` (${formatCount(facets.by_source[s.value])})` : ""}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" className="h-7 text-xs">
              Modules{filters.modules.length > 0 ? ` (${filters.modules.length})` : ""} <ChevronDown className="h-3 w-3" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-2" align="start">
            {moduleOptions.length === 0 ? <p className="p-2 text-xs text-muted-foreground">No modules in this range.</p> : null}
            <div className="max-h-72 space-y-1 overflow-auto">
              {moduleOptions.map(([m, n]) => {
                const id = `mod-${m}`;
                const checked = filters.modules.includes(m);
                return (
                  <div key={m} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-muted">
                    <Checkbox id={id} checked={checked} disabled={!checked && filters.modules.length >= LIMITS.modules}
                      onCheckedChange={(c) => update({ modules: c ? [...filters.modules, m] : filters.modules.filter((x) => x !== m) })} />
                    <label htmlFor={id} className="flex-1 truncate font-mono text-xs">{m}</label>
                    {n !== null ? <span className="text-xs tabular-nums text-muted-foreground">{formatCount(n)}</span> : null}
                  </div>
                );
              })}
            </div>
            {filters.modules.length > 0 ? <Button size="sm" variant="ghost" className="mt-1 w-full text-xs" onClick={() => update({ modules: [] })}>Clear modules</Button> : null}
          </PopoverContent>
        </Popover>

        <Input className="h-7 w-40 text-xs" aria-label="Device" placeholder="Device" list="log-devices" value={device} maxLength={LIMITS.device}
          onChange={(e) => setDevice(e.target.value)} onBlur={applyDevice} onKeyDown={(e) => { if (e.key === "Enter") applyDevice(); }} />
        <datalist id="log-devices">{(facets?.top_devices ?? []).map((d) => <option key={d.device_id} value={d.device_id} />)}</datalist>

        <div className="flex items-center gap-1">
          <Input className={cn("h-7 w-72 font-mono text-xs", cidBad && "border-destructive")} aria-label="Correlation ID" aria-invalid={cidBad}
            placeholder="Correlation ID" value={cid} onChange={(e) => setCid(e.target.value)} onBlur={applyCid} onKeyDown={(e) => { if (e.key === "Enter") applyCid(); }} />
          {cidBad ? <span className="text-xs text-destructive">Not a valid ID</span> : null}
        </div>

        {companies ? (
          <Select value={filters.company ?? ALL} onValueChange={(v) => update({ company: v === ALL ? null : v })}>
            <SelectTrigger className="h-7 w-48 text-xs" aria-label="Company"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All companies and platform</SelectItem>
              {companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}

        <div className="ml-auto flex items-center gap-4">
          <div className="flex items-center gap-2">
            <Switch id="log-group" checked={filters.group} onCheckedChange={(c) => update({ group: c, live: c ? false : filters.live })} />
            <Label htmlFor="log-group" className="text-xs">Group repeats</Label>
          </div>
          <div className="flex items-center gap-2" title={filters.range === "custom" ? "Live updates work with the preset ranges" : filters.group ? "Turn off grouping for live updates" : ""}>
            <Switch id="log-live" checked={filters.live} disabled={filters.range === "custom" || filters.group} onCheckedChange={(c) => update({ live: c })} />
            <Label htmlFor="log-live" className="text-xs">Live</Label>
          </div>
        </div>
      </div>

      {(filters.device || filters.correlation || filters.modules.length > 0 || filters.sources.length > 0 || filters.q) ? (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="text-muted-foreground">Filtered by:</span>
          {filters.sources.map((s) => <Badge key={s} variant="secondary">{sourceLabel(s)}</Badge>)}
          {filters.modules.map((m) => <Badge key={m} variant="secondary" className="font-mono">{m}</Badge>)}
          {filters.device ? <Badge variant="secondary">device {filters.device}</Badge> : null}
          {filters.correlation ? <Badge variant="secondary" className="font-mono">request {filters.correlation.slice(0, 8)}</Badge> : null}
          {filters.q ? <Badge variant="secondary">“{filters.q}”</Badge> : null}
          <Button size="sm" variant="link" className="h-auto p-0 text-xs"
            onClick={() => update({ sources: [], modules: [], device: null, correlation: null, q: "" })}>Clear filters</Button>
        </div>
      ) : null}
      <p className="sr-only">Times are shown in {tz}.</p>
    </div>
  );
}
