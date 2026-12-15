import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, Search, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { toCsv, downloadText } from "@/lib/export-csv";
import { browserTimeZone, formatDuration, formatInZone, timeZoneOptions, toLocalInputValue } from "@/lib/time-zone";

type TimelineRow = Database["public"]["Functions"]["get_activity_timeline"]["Returns"][number];

const PAGE_SIZE = 200;
const EXPORT_MAX_ROWS = 5000;
const MAX_RANGE_DAYS = 31;
const ALL = "__all__";
const EVENT_TYPES = ["app_usage", "web_activity", "search_query", "idle", "session", "lock", "unlock", "file", "usb", "app_install", "screenshot", "heartbeat"];
const PRESETS: { label: string; hours: number }[] = [
  { label: "Last hour", hours: 1 },
  { label: "Last 24 hours", hours: 24 },
  { label: "Last 7 days", hours: 24 * 7 },
  { label: "Last 31 days", hours: 24 * MAX_RANGE_DAYS },
];

interface Filters {
  from: string; // datetime-local, browser zone
  to: string;
  device: string;
  user: string;
  type: string;
  category: string;
  search: string;
}

function initialFilters(): Filters {
  const now = new Date();
  return {
    from: toLocalInputValue(new Date(now.getTime() - 24 * 3600 * 1000)),
    to: toLocalInputValue(now),
    device: ALL, user: ALL, type: ALL, category: ALL, search: "",
  };
}

/** Validates the form; returns RPC args or an error message. */
function toArgs(f: Filters): { ok: true; args: Database["public"]["Functions"]["get_activity_timeline"]["Args"] } | { ok: false; error: string } {
  const from = new Date(f.from);
  const to = new Date(f.to);
  if (isNaN(from.getTime()) || isNaN(to.getTime())) return { ok: false, error: "Enter a valid start and end time" };
  if (to <= from) return { ok: false, error: "End must be after start" };
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86400 * 1000) return { ok: false, error: `Range must not exceed ${MAX_RANGE_DAYS} days` };
  const search = f.search.trim();
  if (search.length > 100) return { ok: false, error: "Search text must be at most 100 characters" };
  return {
    ok: true,
    args: {
      _from: from.toISOString(),
      _to: to.toISOString(),
      _device_ids: f.device === ALL ? undefined : [f.device],
      _usernames: f.user === ALL ? undefined : [f.user],
      _types: f.type === ALL ? undefined : [f.type],
      _categories: f.category === ALL ? undefined : [f.category],
      _search: search || undefined,
      _limit: PAGE_SIZE,
    },
  };
}

const sourceLabel: Record<string, string> = {
  reported: "reported by agent",
  derived: "until next activity (≤15 min)",
  unknown: "end unknown",
  instant: "point event",
};

export default function TimelinePage() {
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [timeZone, setTimeZone] = useState<string>(browserTimeZone());
  const [rows, setRows] = useState<TimelineRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [appliedArgs, setAppliedArgs] = useState<ReturnType<typeof toArgs> | null>(null);
  const zones = useMemo(() => timeZoneOptions(), []);

  const { data: devices } = useQuery({
    queryKey: ["timeline-devices"],
    queryFn: async () => {
      const { data, error } = await supabase.from("devices").select("device_id, username").order("device_id").limit(1000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const { data: categories } = useQuery({
    queryKey: ["timeline-categories"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("list_activity_categories");
      if (error) throw error;
      return (data ?? []).map((c) => c.category);
    },
  });
  const users = useMemo(
    () => [...new Set((devices ?? []).map((d) => d.username).filter((u): u is string => !!u))].sort(),
    [devices],
  );

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setFilters((f) => ({ ...f, [k]: v }));

  const fetchPage = async (args: Database["public"]["Functions"]["get_activity_timeline"]["Args"], cursor: TimelineRow | null) => {
    const { data, error } = await supabase.rpc("get_activity_timeline", {
      ...args,
      _cursor_ts: cursor ? cursor.event_ts : undefined,
      _cursor_id: cursor ? cursor.id : undefined,
    });
    if (error) throw new Error(error.message);
    return data ?? [];
  };

  const run = async (append: boolean) => {
    const parsed = append && appliedArgs ? appliedArgs : toArgs(filters);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setLoading(true);
    try {
      // Keyset cursor = (event_ts, id) of the last row, matching the API's sort order.
      const page = await fetchPage(parsed.args, append ? rows[rows.length - 1] ?? null : null);
      setRows((prev) => (append ? [...prev, ...page] : page));
      setHasMore(page.length === PAGE_SIZE);
      if (!append) setAppliedArgs(parsed);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load activity");
    } finally {
      setLoading(false);
    }
  };

  const exportCsv = async () => {
    const parsed = appliedArgs;
    if (!parsed || !parsed.ok) {
      toast.error("Load the timeline before exporting");
      return;
    }
    setExporting(true);
    try {
      const all: TimelineRow[] = [];
      let cursor: TimelineRow | null = null;
      while (all.length < EXPORT_MAX_ROWS) {
        const page = await fetchPage(parsed.args, cursor);
        all.push(...page);
        if (page.length < PAGE_SIZE) break;
        cursor = page[page.length - 1];
      }
      const rowsOut = all.slice(0, EXPORT_MAX_ROWS);
      // Audit first: if the export cannot be recorded, it does not happen.
      const { error: auditErr } = await supabase.rpc("log_audit_event", {
        _action: "activity.export",
        _target_type: "timeline",
        _details: {
          rows: rowsOut.length,
          truncated: all.length >= EXPORT_MAX_ROWS,
          from: parsed.args._from,
          to: parsed.args._to,
          filters: {
            device: !!parsed.args._device_ids, user: !!parsed.args._usernames,
            type: parsed.args._types ?? null, category: parsed.args._categories ?? null,
            search: parsed.args._search ? "set" : null,
          },
        },
      });
      if (auditErr) throw new Error(`Export not recorded in the audit log: ${auditErr.message}`);
      const csv = toCsv(
        [`start (${timeZone})`, `end (${timeZone})`, "start_utc", "duration_seconds", "duration_source", "event_type", "category", "app", "domain", "title", "url", "device_id", "username", "redacted"],
        rowsOut.map((r) => [
          formatInZone(r.start_at, timeZone), formatInZone(r.end_at, timeZone), r.start_at,
          r.duration_seconds ?? "", r.duration_source, r.event_type, r.category, r.app ?? "", r.domain ?? "",
          r.title ?? "", r.url ?? "", r.device_id, r.username ?? "", r.redacted ? "yes" : "no",
        ]),
      );
      downloadText(`activity-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}.csv`, csv);
      toast.success(`Exported ${rowsOut.length} rows${all.length >= EXPORT_MAX_ROWS ? ` (limit ${EXPORT_MAX_ROWS})` : ""}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  const applyPreset = (hours: number) => {
    const now = new Date();
    setFilters((f) => ({ ...f, from: toLocalInputValue(new Date(now.getTime() - hours * 3600 * 1000)), to: toLocalInputValue(now) }));
  };

  return (
    <AppLayout title="Unified Timeline" subtitle="Activity across devices and users">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">
              Activity across devices and users. Times shown in <span className="font-medium text-foreground">{timeZone}</span>; range inputs use your browser time zone ({browserTimeZone()}).
            </p>
          </div>
          <Button variant="outline" onClick={exportCsv} disabled={exporting || rows.length === 0}>
            {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
            Export CSV (audited)
          </Button>
        </div>

        <div className="grid gap-3 rounded-lg border bg-card p-4 md:grid-cols-4">
          <label className="space-y-1 text-xs text-muted-foreground">From
            <Input type="datetime-local" value={filters.from} onChange={(e) => set("from", e.target.value)} />
          </label>
          <label className="space-y-1 text-xs text-muted-foreground">To
            <Input type="datetime-local" value={filters.to} onChange={(e) => set("to", e.target.value)} />
          </label>
          <div className="space-y-1 text-xs text-muted-foreground">Display time zone
            <Select value={timeZone} onValueChange={setTimeZone}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">{zones.map((z) => <SelectItem key={z} value={z}>{z}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-end gap-1">
            {PRESETS.map((p) => <Button key={p.label} size="sm" variant="ghost" onClick={() => applyPreset(p.hours)}>{p.label}</Button>)}
          </div>

          <FilterSelect label="Device" value={filters.device} onChange={(v) => set("device", v)}
            options={(devices ?? []).map((d) => d.device_id)} />
          <FilterSelect label="User" value={filters.user} onChange={(v) => set("user", v)} options={users} />
          <FilterSelect label="Event type" value={filters.type} onChange={(v) => set("type", v)} options={EVENT_TYPES} />
          <FilterSelect label="Category" value={filters.category} onChange={(v) => set("category", v)} options={categories ?? []} />

          <label className="space-y-1 text-xs text-muted-foreground md:col-span-3">Search (app, title, site, URL, user, device)
            <Input value={filters.search} maxLength={100} placeholder="e.g. excel or github.com"
              onChange={(e) => set("search", e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void run(false); }} />
          </label>
          <div className="flex items-end">
            <Button className="w-full" onClick={() => void run(false)} disabled={loading}>
              {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />} Apply
            </Button>
          </div>
        </div>

        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Start</TableHead>
                <TableHead>End</TableHead>
                <TableHead>Duration</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>App / site</TableHead>
                <TableHead>Title</TableHead>
                <TableHead>Device / user</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow><TableCell colSpan={8} className="py-10 text-center text-sm text-muted-foreground">
                  {appliedArgs ? "No activity in this range." : "Choose a range and select Apply."}
                </TableCell></TableRow>
              )}
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{formatInZone(r.start_at, timeZone)}</TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{formatInZone(r.end_at, timeZone)}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs" title={sourceLabel[r.duration_source] ?? r.duration_source}>
                    {formatDuration(r.duration_seconds)}
                    <span className="ml-1 text-muted-foreground">({r.duration_source})</span>
                  </TableCell>
                  <TableCell><Badge variant="outline" className="text-[10px]">{r.event_type}</Badge></TableCell>
                  <TableCell className="text-xs">{r.category}</TableCell>
                  <TableCell className="max-w-[200px] truncate text-xs" title={[r.app, r.domain].filter(Boolean).join(" · ")}>
                    {[r.app, r.domain].filter(Boolean).join(" · ") || "—"}
                  </TableCell>
                  <TableCell className="max-w-[280px] truncate text-xs" title={r.title ?? ""}>
                    {r.redacted && <ShieldOff className="mr-1 inline h-3 w-3 text-warning" aria-label="redacted by privacy rule" />}
                    {r.title ?? "—"}
                  </TableCell>
                  <TableCell className="text-xs">
                    <div className="font-mono">{r.device_id}</div>
                    <div className="text-muted-foreground">{r.username ?? "—"}</div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {hasMore && (
            <div className="border-t p-3 text-center">
              <Button variant="ghost" onClick={() => void run(true)} disabled={loading}>
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Load more
              </Button>
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Durations: <b>reported</b> = sent by the agent; <b>derived</b> = time until the device's next activity, only when that is within 15 minutes;
          <b> end unknown</b> = no reliable end, shown as "—" (never counted as zero). <ShieldOff className="inline h-3 w-3" /> marks fields removed by a privacy rule before storage.
        </p>
      </div>
    </AppLayout>
  );
}

function FilterSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: readonly string[] }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">{label}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent className="max-h-72">
          <SelectItem value={ALL}>All</SelectItem>
          {options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
