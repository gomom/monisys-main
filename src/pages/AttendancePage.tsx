import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Download, Loader2, Plus, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { DepartmentSilentAgents } from "@/components/SilentAgentsNotice";
import { KpiCard, Panel, PeriodPicker } from "@/components/analytics/widgets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { addDays, type DateStr, periodRange, type PeriodKind, type PeriodRange, shiftAnchor, todayInZone } from "@/lib/analytics";
import { type AttendanceRow, formatClock, formatMinutes, type Grouping, groupAttendance, zonedDateTime } from "@/lib/attendance";
import { downloadText, toCsv } from "@/lib/export-csv";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration, formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const MAX_DAYS = 93;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
type Offline = Database["public"]["Tables"]["offline_activities"]["Row"];
type TimeOff = Database["public"]["Tables"]["employee_time_off"]["Row"];

export default function AttendancePage() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const weekStart = prefs.data?.weekStart ?? 1;
  const today = todayInZone(tz);
  const [kind, setKind] = useState<PeriodKind>("week");
  const [anchor, setAnchor] = useState<DateStr | null>(null);
  const [customEnd, setCustomEnd] = useState<DateStr | null>(null);
  const [dept, setDept] = useState(ALL);
  const a = anchor ?? today;
  const e = customEnd ?? a;
  const range = useMemo(() => {
    try {
      const r = periodRange(kind, a, tz, weekStart, e);
      if (r.days > MAX_DAYS) return { r: null, error: `Attendance covers at most ${MAX_DAYS} days at a time` };
      return { r, error: null };
    } catch (err) { return { r: null, error: errMsg(err) }; }
  }, [kind, a, e, tz, weekStart]);

  const deptQ = useQuery({
    queryKey: ["att-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const empQ = useQuery({
    queryKey: ["att-employees"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employees").select("id, full_name, department_id, status").order("full_name").limit(5000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const deptName = useMemo(() => new Map((deptQ.data ?? []).map((d) => [d.id, d.name])), [deptQ.data]);

  const attQ = useQuery({
    queryKey: ["attendance", range.r?.start, range.r?.end, dept],
    enabled: !!range.r && !prefs.isLoading,
    staleTime: 60_000,
    queryFn: async (): Promise<AttendanceRow[]> => {
      const r = range.r as PeriodRange;
      const { data, error } = await supabase.rpc("attendance_days", { _from: r.start, _to: r.end, _department_id: dept === ALL ? null : dept });
      if (error) throw error;
      return (data ?? []) as AttendanceRow[];
    },
  });

  const onShift = (dir: 1 | -1) => {
    if (!range.r) return;
    const s = shiftAnchor(kind, range.r, dir);
    setAnchor(s.anchor);
    if (s.customEnd) setCustomEnd(s.customEnd);
  };
  const onKind = (k: PeriodKind) => {
    setKind(k);
    if (k === "custom" && !customEnd && range.r) { setAnchor(range.r.start); setCustomEnd(addDays(range.r.end, -1)); }
  };

  return (
    <AppLayout title="Time & Attendance" subtitle="Working hours, late starts, early departures and absences against each person's schedule">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PeriodPicker kind={kind} onKind={onKind} range={range.r} onShift={onShift} anchor={a} customEnd={e}
            onAnchor={setAnchor} onCustomEnd={setCustomEnd} canGoForward={!!range.r && range.r.end <= today} />
          <Select value={dept} onValueChange={setDept}>
            <SelectTrigger className="h-8 w-[200px]" aria-label="Department"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL}>All departments</SelectItem>
              {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Days and times in each employee's time zone (company: {tz}). Schedules, holidays and tolerances are set in{" "}
          <Link to="/admin/schedules" className="underline">Work Schedules</Link>. A day is late or early only beyond its tolerance; approved offline time counts as presence.
        </p>
        <DepartmentSilentAgents dept={dept} />
        {range.error ? <p className="text-sm text-destructive">{range.error}</p> : null}
        {attQ.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{errMsg(attQ.error)}</div> : null}

        <Tabs defaultValue="report" className="space-y-4">
          <TabsList>
            <TabsTrigger value="report">Work time report</TabsTrigger>
            <TabsTrigger value="timesheet">Timesheet</TabsTrigger>
            <TabsTrigger value="offline">Offline activity</TabsTrigger>
            <TabsTrigger value="timeoff">Time off</TabsTrigger>
          </TabsList>
          <TabsContent value="report">
            {attQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Report rows={attQ.data ?? []} range={range.r} weekStart={weekStart} deptName={deptName} />}
          </TabsContent>
          <TabsContent value="timesheet">
            {attQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Timesheet rows={attQ.data ?? []} range={range.r} />}
          </TabsContent>
          <TabsContent value="offline"><OfflineSection employees={empQ.data ?? []} tz={tz} today={today} /></TabsContent>
          <TabsContent value="timeoff"><TimeOffSection employees={empQ.data ?? []} today={today} /></TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
}

// ---------------------------------------------------------------------------------------------
function Report({ rows, range, weekStart, deptName }: { rows: AttendanceRow[]; range: PeriodRange | null; weekStart: number; deptName: Map<string, string> }) {
  const [by, setBy] = useState<Grouping>("day");
  const groups = useMemo(() => groupAttendance(rows, by, weekStart), [rows, by, weekStart]);
  const total = useMemo(() => groupAttendance(rows.map((r) => ({ ...r, employee_id: "all", employee_name: "all" })), "month", weekStart)
    .reduce((acc, g) => ({ workdays: acc.workdays + g.workdays, late: acc.late + g.late, early: acc.early + g.early, absent: acc.absent + g.absent, present: acc.present + g.present }),
      { workdays: 0, late: 0, early: 0, absent: 0, present: 0 }), [rows, weekStart]);
  const allFirst = groupAttendance(rows.map((r) => ({ ...r, employee_id: "all", employee_name: "all", day: rows[0]?.day ?? r.day })), "day");
  const noSchedule = rows.length > 0 && rows.every((r) => r.day_type === "no_schedule");

  const exportCsv = async () => {
    if (!range) return;
    try {
      const { error } = await supabase.rpc("log_audit_event", { _action: "report.export", _target_type: "attendance", _details: { rows: groups.length, from: range.start, to: range.end, grouping: by } });
      if (error) throw new Error(`Export not recorded in the audit log: ${error.message}`);
      downloadText(`attendance-${range.start}-to-${range.end}-${by}.csv`, toCsv(
        ["employee", "department", "period_start", "workdays", "present_days", "late_starts", "late_minutes", "early_departures", "early_minutes", "absences", "time_off_days",
          "avg_first_activity", "avg_last_activity", "at_work_seconds", "active_seconds", "productive_seconds", "work_related_seconds", "offline_seconds", "scheduled_seconds"],
        groups.map((g) => [g.employee_name, g.department_id ? deptName.get(g.department_id) ?? "" : "", g.period, g.workdays, g.present, g.late, Math.round(g.lateSeconds / 60), g.early, Math.round(g.earlySeconds / 60),
          g.absent, g.timeOff, formatMinutes(g.avgFirst), formatMinutes(g.avgLast), g.atWork, g.active, g.productive, g.workRelated, g.offline, g.scheduled]),
      ));
    } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div className="space-y-4">
      {noSchedule ? (
        <div className="rounded-xl border bg-card p-4 text-sm">
          No work schedule applies to these employees yet, so there are no late starts, early departures or absences.{" "}
          <Link to="/admin/schedules" className="underline">Create a default schedule</Link>.
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label="Expected workdays" value={String(total.workdays)} detail={`${total.present} days present`} definition="Employee-days that are workdays in the schedule (or calendar working days), excluding holidays and time off." />
        <KpiCard label="Late starts" value={String(total.late)} definition="Workdays where the first activity or approved offline time began after the scheduled start plus the late tolerance." />
        <KpiCard label="Early departures" value={String(total.early)} definition="Finished workdays where the last activity ended before the scheduled end minus the early tolerance." />
        <KpiCard label="Absences" value={String(total.absent)} definition="Workdays whose start has passed with no activity and no approved offline time." />
        <KpiCard label="Average first activity" value={formatMinutes(allFirst[0]?.avgFirst ?? null)} definition="Average clock time of the first activity on days with activity, in each employee's time zone." />
        <KpiCard label="Average last activity" value={formatMinutes(allFirst[0]?.avgLast ?? null)} definition="Average clock time of the last activity on days with activity, in each employee's time zone." />
      </div>
      <Panel title="Work time" subtitle="Per employee and period"
        action={
          <div className="flex items-center gap-2">
            <Select value={by} onValueChange={(v) => setBy(v as Grouping)}>
              <SelectTrigger className="h-8 w-[130px] text-xs" aria-label="Group by"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="day">By day</SelectItem><SelectItem value="week">By week</SelectItem><SelectItem value="month">By month</SelectItem></SelectContent>
            </Select>
            <Button size="sm" variant="outline" onClick={() => void exportCsv()} disabled={groups.length === 0}><Download className="h-4 w-4" /> Export</Button>
          </div>
        }>
        {groups.length === 0 ? <p className="text-sm text-muted-foreground">No employees in view. Bind agents to employees in <Link to="/admin/organization" className="underline">Organization</Link>.</p> : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Employee</TableHead><TableHead>{by === "day" ? "Day" : by === "week" ? "Week of" : "Month"}</TableHead>
                <TableHead className="text-right">{by === "day" ? "First" : "Avg first"}</TableHead><TableHead className="text-right">{by === "day" ? "Last" : "Avg last"}</TableHead>
                <TableHead className="text-right">At work</TableHead><TableHead className="text-right">Active</TableHead><TableHead className="text-right">Work-related</TableHead>
                <TableHead className="text-right">Scheduled</TableHead><TableHead>Flags</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {groups.map((g) => {
                  const day = by === "day" ? rows.find((r) => r.employee_id === g.employee_id && r.day === g.period) : undefined;
                  return (
                    <TableRow key={`${g.employee_id}-${g.period}`}>
                      <TableCell><div className="font-medium">{g.employee_name}</div><div className="text-xs text-muted-foreground">{g.department_id ? deptName.get(g.department_id) ?? "" : "No department"}</div></TableCell>
                      <TableCell className="tabular-nums">{by === "month" ? g.period.slice(0, 7) : g.period}</TableCell>
                      <TableCell className="text-right tabular-nums">{day ? formatClock(day.first_activity, day.timezone) : formatMinutes(g.avgFirst)}</TableCell>
                      <TableCell className="text-right tabular-nums">{day ? formatClock(day.last_activity, day.timezone) : formatMinutes(g.avgLast)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatDuration(g.atWork)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatDuration(g.active)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatDuration(g.workRelated)}</TableCell>
                      <TableCell className="text-right tabular-nums">{g.workdays ? formatDuration(g.scheduled) : "—"}</TableCell>
                      <TableCell className="space-x-1 whitespace-nowrap">
                        {day && day.day_type !== "workday" ? <Badge variant="outline" className="text-[10px]">{dayTypeLabel(day)}</Badge> : null}
                        {g.late ? <Badge variant="outline" className="border-warning/40 text-[10px] text-warning">late {g.late > 1 ? `×${g.late} ` : ""}{Math.round(g.lateSeconds / 60)}m</Badge> : null}
                        {g.early ? <Badge variant="outline" className="border-warning/40 text-[10px] text-warning">early {g.early > 1 ? `×${g.early} ` : ""}{Math.round(g.earlySeconds / 60)}m</Badge> : null}
                        {g.absent ? <Badge variant="outline" className="border-destructive/40 text-[10px] text-destructive">absent{g.absent > 1 ? ` ×${g.absent}` : ""}</Badge> : null}
                        {g.offline ? <Badge variant="outline" className="text-[10px]">offline {formatDuration(g.offline)}</Badge> : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>
    </div>
  );
}

function dayTypeLabel(r: AttendanceRow): string {
  if (r.day_type === "time_off") return (r.time_off_kind ?? "time off").replace("_", " ");
  if (r.day_type === "holiday") return r.calendar_name ? `holiday: ${r.calendar_name}` : "holiday";
  if (r.day_type === "no_schedule") return "no schedule";
  return r.day_type;
}

// ---------------------------------------------------------------------------------------------
function Timesheet({ rows, range }: { rows: AttendanceRow[]; range: PeriodRange | null }) {
  if (!range) return null;
  if (range.days > 31) return <p className="text-sm text-muted-foreground">The timesheet shows up to 31 days; choose a shorter period.</p>;
  const days: string[] = [];
  for (let d = range.start; d < range.end; d = addDays(d, 1)) days.push(d);
  const people = [...new Map(rows.map((r) => [r.employee_id, r.employee_name])).entries()];
  const cell = new Map(rows.map((r) => [`${r.employee_id}|${r.day}`, r]));
  const mark = (r: AttendanceRow | undefined): { text: string; cls: string; title: string } => {
    if (!r) return { text: "", cls: "", title: "" };
    if (r.day_type === "time_off") return { text: "OFF", cls: "bg-muted text-muted-foreground", title: dayTypeLabel(r) };
    if (r.day_type === "holiday") return { text: "H", cls: "bg-muted text-muted-foreground", title: dayTypeLabel(r) };
    if (r.absent) return { text: "A", cls: "bg-destructive/15 text-destructive", title: "Absent" };
    const hrs = r.at_work_seconds ? `${Math.round((r.at_work_seconds / 3600) * 10) / 10}` : "";
    const flags = [r.late_seconds !== null ? "late" : "", r.early_seconds !== null ? "early" : ""].filter(Boolean).join(", ");
    return {
      text: hrs || (r.day_type === "weekend" ? "·" : ""),
      cls: flags ? "bg-warning/15 text-warning" : hrs ? "bg-success/10 text-success" : "",
      title: [r.day_type, hrs ? `${hrs} h at work` : "", flags].filter(Boolean).join(" · "),
    };
  };
  return (
    <Panel title="Timesheet" subtitle="Hours at work per day (first to last activity, including approved offline time)">
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span><span className="rounded bg-success/10 px-1 text-success">7.5</span> on time</span>
        <span><span className="rounded bg-warning/15 px-1 text-warning">7.5</span> late or early</span>
        <span><span className="rounded bg-destructive/15 px-1 text-destructive">A</span> absent</span>
        <span><span className="rounded bg-muted px-1">H</span> holiday</span>
        <span><span className="rounded bg-muted px-1">OFF</span> time off</span>
        <span>· weekend</span>
      </div>
      {people.length === 0 ? <p className="text-sm text-muted-foreground">No employees in view.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 z-10 bg-card p-1.5 text-left font-medium">Employee</th>
                {days.map((d) => <th key={d} scope="col" className="min-w-[2.5rem] p-1 text-center font-normal text-muted-foreground">{d.slice(8)}<div className="text-[9px]">{["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"][new Date(`${d}T00:00:00Z`).getUTCDay()]}</div></th>)}
              </tr>
            </thead>
            <tbody>
              {people.map(([id, name]) => (
                <tr key={id} className="border-t">
                  <th scope="row" className="sticky left-0 z-10 bg-card p-1.5 text-left font-medium">{name}</th>
                  {days.map((d) => {
                    const m = mark(cell.get(`${id}|${d}`));
                    return <td key={d} className="p-0.5 text-center"><span title={m.title} className={cn("block rounded px-1 py-1 tabular-nums", m.cls)}>{m.text}</span></td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
type EmpLite = { id: string; full_name: string; status: string };
const OFFLINE_KINDS: Offline["kind"][] = ["meeting", "call", "field_work", "training", "other"];

function OfflineSection({ employees, tz, today }: { employees: EmpLite[]; tz: string; today: DateStr }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [emp, setEmp] = useState("");
  const [day, setDay] = useState(today);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("10:00");
  const [kind, setKind] = useState<Offline["kind"]>("meeting");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<"pending" | "all">("pending");
  const name = new Map(employees.map((e) => [e.id, e.full_name]));
  const q = useQuery({
    queryKey: ["offline", status],
    queryFn: async () => {
      let req = supabase.from("offline_activities").select("*").order("start_at", { ascending: false }).limit(500);
      if (status === "pending") req = req.eq("status", "pending");
      const { data, error } = await req;
      if (error) throw error;
      return data ?? [];
    },
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["offline"] }); void qc.invalidateQueries({ queryKey: ["attendance"] }); };
  const decide = async (id: string, approve: boolean) => {
    const decisionNote = approve ? null : window.prompt("Reason for rejecting (optional)") ?? null;
    const { error } = await supabase.rpc("decide_offline_activity", { _id: id, _approve: approve, _note: decisionNote });
    if (error) return toast.error(error.message);
    refresh();
  };
  const remove = async (id: string) => {
    const { error } = await supabase.from("offline_activities").delete().eq("id", id);
    if (error) toast.error(error.message); else refresh();
  };
  return (
    <Panel title="Offline activity" subtitle={`Work away from the computer (meetings, calls, field work). Times in ${tz}. Approved entries count as presence and work-related time.`}>
      <CompanyIdInsert>{(companyId) => (
        <div className="mb-4 grid gap-2 md:grid-cols-7">
          <Select value={emp} onValueChange={setEmp}>
            <SelectTrigger aria-label="Employee"><SelectValue placeholder="Employee" /></SelectTrigger>
            <SelectContent className="max-h-72">{employees.filter((x) => x.status === "active").map((x) => <SelectItem key={x.id} value={x.id}>{x.full_name}</SelectItem>)}</SelectContent>
          </Select>
          <Input type="date" aria-label="Date" value={day} max={today} onChange={(e) => setDay(e.target.value)} />
          <Input type="time" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input type="time" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
          <Select value={kind} onValueChange={(v) => setKind(v as Offline["kind"])}>
            <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
            <SelectContent>{OFFLINE_KINDS.map((k) => <SelectItem key={k} value={k}>{k.replace("_", " ")}</SelectItem>)}</SelectContent>
          </Select>
          <Input placeholder="What was done" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          <Button onClick={() => void addWithCompany(companyId)}><Plus className="h-4 w-4" /> Record</Button>
        </div>
      )}</CompanyIdInsert>
      <div className="mb-2 flex items-center gap-2">
        <Select value={status} onValueChange={(v) => setStatus(v as "pending" | "all")}>
          <SelectTrigger className="h-8 w-[160px] text-xs" aria-label="Show"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="pending">Waiting for approval</SelectItem><SelectItem value="all">All (latest 500)</SelectItem></SelectContent>
        </Select>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>When ({tz})</TableHead><TableHead>Kind</TableHead><TableHead>Note</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">Nothing here.</TableCell></TableRow>}
          {(q.data ?? []).map((o) => (
            <TableRow key={o.id}>
              <TableCell>{name.get(o.employee_id) ?? "—"}</TableCell>
              <TableCell className="whitespace-nowrap tabular-nums">{formatInZone(o.start_at, tz).slice(0, 16)} – {formatInZone(o.end_at, tz).slice(11, 16)}</TableCell>
              <TableCell>{o.kind.replace("_", " ")}</TableCell>
              <TableCell className="max-w-[260px] truncate" title={o.note}>{o.note}</TableCell>
              <TableCell>
                <Badge variant="outline" className={cn("text-[10px]", o.status === "approved" && "text-success", o.status === "rejected" && "text-destructive")}>{o.status}</Badge>
                {o.decision_note ? <div className="text-[10px] text-muted-foreground" title={o.decision_note}>{o.decision_note}</div> : null}
              </TableCell>
              <TableCell className="whitespace-nowrap text-right">
                {o.status === "pending" && o.created_by !== user?.id ? (
                  <>
                    <Button size="sm" variant="outline" className="h-7" onClick={() => void decide(o.id, true)}><Check className="h-3 w-3" /> Approve</Button>
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => void decide(o.id, false)}><X className="h-3 w-3" /> Reject</Button>
                  </>
                ) : null}
                {o.status === "pending" && o.created_by === user?.id ? <span className="mr-2 text-[10px] text-muted-foreground">needs another approver</span> : null}
                {o.status === "pending" ? <Button size="icon" variant="ghost" aria-label="Delete entry" onClick={() => void remove(o.id)}><Trash2 className="h-4 w-4" /></Button> : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );

  async function addWithCompany(companyId: string) {
    if (!emp) return toast.error("Choose an employee");
    if (note.trim().length < 3) return toast.error("Describe the work (at least 3 characters)");
    let start: Date, end: Date;
    try {
      start = zonedDateTime(day, from, tz);
      end = zonedDateTime(to > from ? day : addDays(day, 1), to, tz);
    } catch (e) { return toast.error(errMsg(e)); }
    if (end.getTime() <= start.getTime()) return toast.error("The end must be after the start");
    if (end.getTime() - start.getTime() > 16 * 3600_000) return toast.error("At most 16 hours per entry");
    const { error } = await supabase.from("offline_activities").insert({
      company_id: companyId, employee_id: emp, start_at: start.toISOString(), end_at: end.toISOString(), kind, note: note.trim(),
    });
    if (error) return toast.error(error.message);
    toast.success("Recorded; another admin or manager must approve it");
    setNote(""); refresh();
  }
}

/** Renders children with the caller's company id (needed for inserts under RLS). */
function CompanyIdInsert({ children }: { children: (companyId: string) => React.ReactNode }) {
  const { profile } = useAuth();
  if (!profile?.company_id) return <p className="text-sm text-destructive">Your account is not linked to a company.</p>;
  return <>{children(profile.company_id)}</>;
}

// ---------------------------------------------------------------------------------------------
const TIME_OFF_KINDS: TimeOff["kind"][] = ["vacation", "sick", "business_trip", "other"];

function TimeOffSection({ employees, today }: { employees: EmpLite[]; today: DateStr }) {
  const qc = useQueryClient();
  const [emp, setEmp] = useState("");
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [kind, setKind] = useState<TimeOff["kind"]>("vacation");
  const [note, setNote] = useState("");
  const name = new Map(employees.map((e) => [e.id, e.full_name]));
  const q = useQuery({
    queryKey: ["time-off"],
    queryFn: async () => {
      const { data, error } = await supabase.from("employee_time_off").select("*").order("start_date", { ascending: false }).limit(500);
      if (error) throw error;
      return data ?? [];
    },
  });
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["time-off"] }); void qc.invalidateQueries({ queryKey: ["attendance"] }); };
  const add = async (companyId: string) => {
    if (!emp) return toast.error("Choose an employee");
    if (!from || !to || to < from) return toast.error("Choose a valid date range");
    if (note.length > 300) return toast.error("Note must be at most 300 characters");
    const { error } = await supabase.from("employee_time_off").insert({ company_id: companyId, employee_id: emp, start_date: from, end_date: to, kind, note: note.trim() || null });
    if (error) return toast.error(error.message);
    setNote(""); refresh();
  };
  const remove = async (id: string) => {
    const { error } = await supabase.from("employee_time_off").delete().eq("id", id);
    if (error) toast.error(error.message); else refresh();
  };
  return (
    <Panel title="Time off" subtitle="Days off are not counted as absences. Admins, and managers for their departments, can record them.">
      <CompanyIdInsert>{(companyId) => (
        <div className="mb-4 grid gap-2 md:grid-cols-6">
          <Select value={emp} onValueChange={setEmp}>
            <SelectTrigger aria-label="Employee"><SelectValue placeholder="Employee" /></SelectTrigger>
            <SelectContent className="max-h-72">{employees.filter((x) => x.status === "active").map((x) => <SelectItem key={x.id} value={x.id}>{x.full_name}</SelectItem>)}</SelectContent>
          </Select>
          <Input type="date" aria-label="First day" value={from} onChange={(e) => setFrom(e.target.value)} />
          <Input type="date" aria-label="Last day" value={to} onChange={(e) => setTo(e.target.value)} />
          <Select value={kind} onValueChange={(v) => setKind(v as TimeOff["kind"])}>
            <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
            <SelectContent>{TIME_OFF_KINDS.map((k) => <SelectItem key={k} value={k}>{k.replace("_", " ")}</SelectItem>)}</SelectContent>
          </Select>
          <Input placeholder="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          <Button onClick={() => void add(companyId)}><Plus className="h-4 w-4" /> Add</Button>
        </div>
      )}</CompanyIdInsert>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>From</TableHead><TableHead>To</TableHead><TableHead>Kind</TableHead><TableHead>Note</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">No time off recorded.</TableCell></TableRow>}
          {(q.data ?? []).map((t) => (
            <TableRow key={t.id}>
              <TableCell>{name.get(t.employee_id) ?? "—"}</TableCell>
              <TableCell className="tabular-nums">{t.start_date}</TableCell>
              <TableCell className="tabular-nums">{t.end_date}</TableCell>
              <TableCell>{t.kind.replace("_", " ")}</TableCell>
              <TableCell className="max-w-[240px] truncate" title={t.note ?? ""}>{t.note ?? "—"}</TableCell>
              <TableCell className="text-right"><Button size="icon" variant="ghost" aria-label="Delete time off" onClick={() => void remove(t.id)}><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
