import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { AppLayout } from "@/components/layout/AppLayout";
import { SilentAgentsNotice } from "@/components/SilentAgentsNotice";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { silentAgents } from "@/lib/deviceStatus";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration, formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";

type Live = Database["public"]["Functions"]["live_status"]["Returns"][number];
const ALL = "__all__";
const REFRESH_MS = 15_000;
const STATE_TEXT: Record<string, string> = { active: "Active", idle: "Idle", away: "Locked", off: "Logged out" };

export default function LiveMonitoringPage() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const [dept, setDept] = useState(ALL);
  const [search, setSearch] = useState("");
  const [showOffline, setShowOffline] = useState(true);

  const deptQ = useQuery({
    queryKey: ["live-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const deptName = useMemo(() => new Map((deptQ.data ?? []).map((d) => [d.id, d.name])), [deptQ.data]);

  // Polling, not Realtime: the native deployment has no Realtime service. React Query pauses
  // the interval while the tab is hidden.
  const q = useQuery({
    queryKey: ["live-status", dept],
    refetchInterval: REFRESH_MS,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("live_status", { _department_id: dept === ALL ? null : dept });
      if (error) throw error;
      return { rows: data ?? [], at: new Date().toISOString() };
    },
  });
  const rows = q.data?.rows ?? [];
  const needle = search.trim().toLowerCase();
  const shown = rows.filter((r) => (showOffline || r.status === "online") && (!needle
    || [r.employee_name, r.username, r.device_id, r.current_app, r.current_domain].some((v) => (v ?? "").toLowerCase().includes(needle))));
  const online = rows.filter((r) => r.status === "online");
  const counts = {
    online: online.length,
    active: online.filter((r) => r.state === "active").length,
    idle: online.filter((r) => r.state === "idle" || r.state === "away").length,
    offline: rows.length - online.length,
  };

  return (
    <AppLayout title="Live Monitoring" subtitle="Who is working now, and in which app or site">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Select value={dept} onValueChange={setDept}>
            <SelectTrigger className="h-8 w-[200px]" aria-label="Department"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL}>All departments</SelectItem>
              {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-muted-foreground" aria-hidden />
            <Input className="h-8 w-[240px] pl-8" placeholder="Search person, device, app or site" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search" />
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox aria-label="Show offline" checked={showOffline} onCheckedChange={(v) => setShowOffline(v === true)} /> Show offline</label>
          <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
            {q.isFetching ? "Refreshing…" : q.data ? `Updated ${formatInZone(q.data.at, tz).slice(11)} (${tz}), every ${REFRESH_MS / 1000} s` : ""}
          </span>
        </div>

        <SilentAgentsNotice silent={silentAgents(rows)} total={rows.length} />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label="Online" value={counts.online} />
          <Stat label="Active now" value={counts.active} tone="success" />
          <Stat label="Idle or locked" value={counts.idle} tone="warning" />
          <Stat label="Offline" value={counts.offline} tone="muted" />
        </div>

        {q.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{q.error instanceof Error ? q.error.message : "Failed to load"}</div> : null}

        <div className="rounded-xl border bg-card">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Employee</TableHead><TableHead>Status</TableHead><TableHead>Current app or site</TableHead>
              <TableHead className="text-right">Work-related today</TableHead><TableHead className="text-right">Active today</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {q.isLoading && <TableRow><TableCell colSpan={5}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
              {!q.isLoading && shown.length === 0 && (
                <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">
                  {rows.length === 0 ? <>No devices in view. Agents appear after their first check-in; department managers see only bound employees in their departments (<Link className="underline" to="/admin/organization">Organization</Link>).</> : "No match."}
                </TableCell></TableRow>
              )}
              {shown.map((r) => <LiveRow key={r.device_id} r={r} tz={tz} deptName={deptName} />)}
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground">
          Shows the app and website only, never window titles or screen content. "Today" starts at midnight {tz}.
        </p>
      </div>
    </AppLayout>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "success" | "warning" | "muted" }) {
  return (
    <div className="rounded-xl border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={cn("text-2xl font-semibold tabular-nums", tone === "success" && "text-success", tone === "warning" && "text-warning", tone === "muted" && "text-muted-foreground")}>{value}</div>
    </div>
  );
}

function LiveRow({ r, tz, deptName }: { r: Live; tz: string; deptName: Map<string, string> }) {
  const online = r.status === "online";
  const since = r.since ? formatInZone(r.since, tz) : null;
  const sinceText = since ? (since.slice(0, 10) === formatInZone(new Date().toISOString(), tz).slice(0, 10) ? since.slice(11, 16) : since.slice(0, 16)) : "—";
  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">{r.employee_name ?? r.username ?? "Unknown user"}</div>
        <div className="text-xs text-muted-foreground">
          {r.employee_id ? (r.department_id ? deptName.get(r.department_id) ?? "" : "No department") : "not bound to an employee"} · {r.device_id}
        </div>
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <span aria-hidden className={cn("h-2 w-2 rounded-full", online ? "bg-success" : "bg-muted-foreground/40")} />
          <span className="text-sm">{online ? "Online" : "Offline"}</span>
          {online && r.state ? <Badge variant="outline" className="text-[10px]">{STATE_TEXT[r.state] ?? r.state}</Badge> : null}
        </div>
        <div className="text-xs text-muted-foreground">{online ? (since ? `since ${sinceText}` : "session start unknown") : `last seen ${sinceText}`}</div>
      </TableCell>
      <TableCell>
        {online && r.current_app ? (
          <div className="min-w-0">
            <div className="truncate text-sm" title={r.current_app}>{r.current_app}</div>
            {r.current_domain ? <div className="truncate text-xs text-muted-foreground" title={r.current_domain}>{r.current_domain}</div> : null}
          </div>
        ) : <span className="text-xs text-muted-foreground">—</span>}
      </TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.work_related_today)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatDuration(r.active_today)}</TableCell>
    </TableRow>
  );
}
