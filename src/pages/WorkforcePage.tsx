import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Download, History, Loader2, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Delta, KpiCard, Panel, PeriodPicker, RatingTimeline } from "@/components/analytics/widgets";
import {
  AiPanel, AttendancePanel, CategoriesPanel, NeedsAttention, RankingsPanel, TopEventsPanel, UsagePanel,
} from "@/components/analytics/dashboardSections";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { DepartmentSilentAgents } from "@/components/SilentAgentsNotice";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import {
  addDays, bucketKeys, type Dashboard, type DateStr, fillTimeline, latestActivityDay, lookbackRange, parseDashboard, pctChange, periodRange, type PeriodKind,
  type PeriodRange, pointChange, share, shiftAnchor, todayInZone, workRelated,
} from "@/lib/analytics";
import { downloadText, toCsv } from "@/lib/export-csv";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration } from "@/lib/time-zone";

const ALL = "__all__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

async function loadDashboard(r: PeriodRange, dept: string, employee: string): Promise<Dashboard> {
  const { data, error } = await supabase.rpc("dashboard_summary", {
    _from: r.from, _to: r.to,
    _department_id: dept === ALL ? null : dept,
    _employee_ids: employee === ALL ? null : [employee],
  });
  if (error) throw error;
  return parseDashboard(data);
}

export default function WorkforcePage() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const today = todayInZone(tz);
  const [kind, setKind] = useState<PeriodKind>("week");
  const [anchor, setAnchor] = useState<DateStr | null>(null);
  const [customEnd, setCustomEnd] = useState<DateStr | null>(null);
  const [dept, setDept] = useState(ALL);
  const [employee, setEmployee] = useState(ALL);
  const a = anchor ?? today;
  const e = customEnd ?? a;

  const range: { r: PeriodRange | null; error: string | null } = useMemo(() => {
    try {
      return { r: periodRange(kind, a, tz, prefs.data?.weekStart ?? 1, e), error: null };
    } catch (err) {
      return { r: null, error: errMsg(err) };
    }
  }, [kind, a, e, tz, prefs.data?.weekStart]);

  const deptQ = useQuery({
    queryKey: ["workforce-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const empQ = useQuery({
    queryKey: ["workforce-employees"],
    queryFn: async () => {
      // RLS returns only employees in the caller's scope.
      const { data, error } = await supabase.from("employees").select("id, full_name, department_id, status").order("full_name").limit(5000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const deptName = useMemo(() => new Map((deptQ.data ?? []).map((d) => [d.id, d.name])), [deptQ.data]);

  const dashQ = useQuery({
    queryKey: ["workforce-dashboard", range.r?.from, range.r?.to, dept, employee],
    enabled: !!range.r && !prefs.isLoading,
    staleTime: 60_000,
    queryFn: () => loadDashboard(range.r as PeriodRange, dept, employee),
  });
  const d = dashQ.data;

  const onShift = (dir: 1 | -1) => {
    if (!range.r) return;
    const s = shiftAnchor(kind, range.r, dir);
    setAnchor(s.anchor);
    if (s.customEnd) setCustomEnd(s.customEnd);
  };
  const onKind = (k: PeriodKind) => {
    setKind(k);
    if (k === "custom" && !customEnd) { setAnchor(range.r?.start ?? a); setCustomEnd(range.r ? addDays(range.r.end, -1) : a); }
  };

  const onShowDay = (day: DateStr) => {
    if (kind === "custom") setKind("week");
    setAnchor(day);
  };

  return (
    <AppLayout title="Dashboard" subtitle="Productivity, time and attendance across your teams">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PeriodPicker kind={kind} onKind={onKind} range={range.r} onShift={onShift} anchor={a} customEnd={e}
            onAnchor={setAnchor} onCustomEnd={setCustomEnd} canGoForward={!!range.r && range.r.end <= today} />
          <div className="flex flex-wrap items-center gap-2">
            <Select value={dept} onValueChange={(v) => { setDept(v); setEmployee(ALL); }}>
              <SelectTrigger className="h-8 w-[190px]" aria-label="Department"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value={ALL}>All departments</SelectItem>
                {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={employee} onValueChange={setEmployee}>
              <SelectTrigger className="h-8 w-[190px]" aria-label="Employee"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value={ALL}>All employees</SelectItem>
                {(empQ.data ?? []).filter((x) => dept === ALL || x.department_id === dept).map((x) => (
                  <SelectItem key={x.id} value={x.id}>{x.full_name}{x.status === "archived" ? " (archived)" : ""}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" variant="outline" onClick={() => void dashQ.refetch()} disabled={dashQ.isFetching} aria-label="Refresh">
              <RefreshCw className={dashQ.isFetching ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
            </Button>
            <ExportButton data={d} range={range.r} deptName={deptName} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Times in {tz}{range.r ? `, compared with the previous ${range.r.days === 1 ? "day" : `${range.r.days} days`}` : ""}.
          Activity summaries refresh every 5 minutes. Work-related = productive + neutral; ratings come from{" "}
          <Link to="/admin/productivity-ratings" className="underline">Productivity Ratings</Link>.
        </p>

        <DepartmentSilentAgents dept={dept} />
        {range.error ? <p className="text-sm text-destructive">{range.error}</p> : null}
        {prefs.error ? <p className="text-sm text-destructive">Company settings unavailable: {errMsg(prefs.error)}</p> : null}
        {dashQ.error ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive" role="alert">
            {errMsg(dashQ.error)}
          </div>
        ) : null}
        {dashQ.isLoading && range.r ? <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div> : null}

        {d && range.r ? (d.kpis.current ? <DashboardBody d={d} range={range.r} deptName={deptName} dept={dept} employee={employee} /> : (
          // Keyed by what is shown: changing it drops a search still running for the old selection.
          <EmptyState key={`${range.r.from}|${range.r.to}|${dept}|${employee}`} today={today} tz={tz} dept={dept} employee={employee} onShowDay={onShowDay} />
        )) : null}
      </div>
    </AppLayout>
  );
}

function EmptyState({ today, tz, dept, employee, onShowDay }: { today: DateStr; tz: string; dept: string; employee: string; onShowDay: (day: DateStr) => void }) {
  const latest = useMutation({
    mutationFn: async () => latestActivityDay((await loadDashboard(lookbackRange(today, tz), dept, employee)).timeline),
  });
  // Callbacks passed to mutate() do not run once this component is gone.
  const show = () => latest.mutate(undefined, { onSuccess: (day) => { if (day) onShowDay(day); } });
  const filtered = dept !== ALL || employee !== ALL;
  return (
    <div className="rounded-xl border bg-card p-8 text-center">
      <p className="font-medium">No activity recorded in this period</p>
      <p className="mt-1 text-sm text-muted-foreground">
        Check that agents are reporting (Devices) and that people are bound to employees
        (<Link to="/admin/organization" className="underline">Organization</Link>). Department managers only see employees in their departments.
      </p>
      <Button className="mt-4" size="sm" onClick={show} disabled={latest.isPending}>
        {latest.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <History className="mr-2 h-4 w-4" />}Show latest activity
      </Button>
      <div aria-live="polite">
        {latest.isError ? <p className="mt-2 text-sm text-destructive">Could not look for activity: {errMsg(latest.error)}</p> : null}
        {latest.isSuccess && latest.data === null ? (
          <p className="mt-2 text-sm text-muted-foreground">No activity in the last 12 months{filtered ? " for this selection" : ""}.</p>
        ) : null}
      </div>
    </div>
  );
}

function DashboardBody({ d, range, deptName, dept, employee }: { d: Dashboard; range: PeriodRange; deptName: Map<string, string>; dept: string; employee: string }) {
  const c = d.kpis.current!;
  const p = d.kpis.previous;
  const work = workRelated(c);
  const pWork = p ? workRelated(p) : null;
  const timeline = fillTimeline(d.timeline, bucketKeys(range, d.range.bucket));
  const online = useOnlineNow(dept);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Active time" value={formatDuration(c.active)} detail={`${c.people} ${c.people === 1 ? "person" : "people"}`}
          delta={<Delta value={pctChange(c.active, p?.active)} />}
          definition="Time with keyboard or mouse activity in the foreground app, summed over everyone in view. Idle and locked time are not included." />
        <KpiCard label="Work-related" value={`${share(work, c.active) ?? 0}%`} detail={formatDuration(work)}
          delta={<Delta value={pointChange(share(work, c.active), p ? share(pWork ?? 0, p.active) : null)} unit=" pt" />}
          definition="Productive plus neutral time, as a share of active time." />
        <KpiCard label="Productive" value={`${share(c.productive, c.active) ?? 0}%`} detail={formatDuration(c.productive)}
          delta={<Delta value={pointChange(share(c.productive, c.active), p ? share(p.productive, p.active) : null)} unit=" pt" />}
          definition="Time in apps and sites whose category is rated productive (department overrides applied), as a share of active time." />
        <KpiCard label="Unproductive" value={`${share(c.unproductive, c.active) ?? 0}%`} detail={formatDuration(c.unproductive)}
          delta={<Delta value={pointChange(share(c.unproductive, c.active), p ? share(p.unproductive, p.active) : null)} unit=" pt" goodWhenUp={false} />}
          definition="Time in apps and sites whose category is rated unproductive, as a share of active time." />
        <KpiCard label="Idle" value={`${share(c.idle, c.active + c.idle) ?? 0}%`} detail={formatDuration(c.idle)}
          delta={<Delta value={pctChange(c.idle, p?.idle)} goodWhenUp={false} />}
          definition="Time the computer was on and unlocked with no input beyond the agent's idle threshold (5 minutes by default), as a share of active + idle time." />
        <KpiCard label="Online now" value={online.data ? `${online.data.online} / ${online.data.total}` : online.error ? "—" : "…"}
          detail={online.error ? "unavailable" : "agents checked in, live"}
          definition="Agents that checked in during the last 3 minutes, for the selected department. Live: it does not follow the period." />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Activity over time" subtitle={d.range.bucket === "hour" ? `By hour (${d.range.timezone})` : `By day (${d.range.timezone})`} className="xl:col-span-2">
          <RatingTimeline points={timeline} bucket={d.range.bucket} />
        </Panel>
        <div className="grid content-start gap-4">
          <AttendancePanel range={range} dept={dept} employee={employee} />
          <AiPanel d={d} c={c} p={p} />
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <RankingsPanel d={d} deptName={deptName} className="xl:col-span-2" />
        <TopEventsPanel range={range} dept={dept} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <CategoriesPanel d={d} total={c.active} />
        <UsagePanel d={d} className="xl:col-span-2" />
      </div>

      <NeedsAttention d={d} deptName={deptName} />
    </div>
  );
}

function ExportButton({ data, range, deptName }: { data: Dashboard | undefined; range: PeriodRange | null; deptName: Map<string, string> }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!data || !range) return;
    setBusy(true);
    try {
      // Audit first: if the export cannot be recorded, it does not happen.
      const { error } = await supabase.rpc("log_audit_event", {
        _action: "activity.export", _target_type: "workforce_dashboard",
        _details: { rows: data.employees.length, from: range.from, to: range.to },
      });
      if (error) throw new Error(`Export not recorded in the audit log: ${error.message}`);
      const csv = toCsv(
        ["employee", "department", "bound", "active_seconds", "productive_seconds", "unproductive_seconds", "productive_share_pct",
          "previous_active_seconds", "previous_productive_seconds", "previous_unproductive_seconds"],
        data.employees.map((r) => [
          r.name, r.department_id ? deptName.get(r.department_id) ?? "" : "", r.unbound ? "no" : "yes",
          r.active, r.productive, r.unproductive, share(r.productive, r.active) ?? "",
          r.previous_active, r.previous_productive, r.previous_unproductive,
        ]),
      );
      downloadText(`workforce-${range.start}-to-${range.end}.csv`, csv);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="outline" onClick={() => void run()} disabled={!data?.kpis.current || busy}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Export
    </Button>
  );
}
