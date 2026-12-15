import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pencil, Plus, Save, Star, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import { type BreakInput, scheduledSeconds, validateSchedule } from "@/lib/attendance";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration } from "@/lib/time-zone";

type Schedule = Database["public"]["Tables"]["work_schedules"]["Row"];
type Assignment = Database["public"]["Tables"]["work_schedule_assignments"]["Row"];
type CalendarDay = Database["public"]["Tables"]["work_calendar_days"]["Row"];
const DAYS: [number, string][] = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [7, "Sun"]];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Failed to load");
const hhmm = (t: string | null) => (t ? t.slice(0, 5) : "");

function parseBreaks(v: unknown): BreakInput[] {
  if (!Array.isArray(v)) return [];
  return v.filter((b): b is BreakInput => !!b && typeof b === "object" && typeof (b as BreakInput).start === "string" && typeof (b as BreakInput).end === "string");
}

export default function AdminWorkSchedules() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();
  const refresh = () => { for (const k of ["ws-schedules", "ws-assignments", "ws-calendar", "ws-company"]) void qc.invalidateQueries({ queryKey: [k] }); };

  const companyQ = useQuery({
    queryKey: ["ws-company", companyId], enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, timezone, attendance_day_start").eq("id", companyId as string).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const schedQ = useQuery({
    queryKey: ["ws-schedules", companyId], enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("work_schedules").select("*").eq("company_id", companyId as string).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const dayStart = companyQ.data?.attendance_day_start ?? 0;

  return (
    <AppLayout title="Work Schedules" subtitle="Working hours, breaks, tolerances, holidays and who works which schedule">
      {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
        <Tabs defaultValue="schedules" className="space-y-4">
          <TabsList>
            <TabsTrigger value="schedules">Schedules</TabsTrigger>
            <TabsTrigger value="assignments">Assignments</TabsTrigger>
            <TabsTrigger value="calendar">Calendar</TabsTrigger>
            <TabsTrigger value="settings">Attendance day</TabsTrigger>
          </TabsList>
          <TabsContent value="schedules">
            <SchedulesSection companyId={companyId} schedules={schedQ.data ?? []} loading={schedQ.isLoading} error={schedQ.error} dayStart={dayStart} onChange={refresh} />
          </TabsContent>
          <TabsContent value="assignments">
            <AssignmentsSection companyId={companyId} schedules={schedQ.data ?? []} onChange={refresh} />
          </TabsContent>
          <TabsContent value="calendar"><CalendarSection companyId={companyId} onChange={refresh} /></TabsContent>
          <TabsContent value="settings">
            <DayStartSection companyId={companyId} value={dayStart} timezone={companyQ.data?.timezone ?? "UTC"} onChange={refresh} />
          </TabsContent>
        </Tabs>
      )}
    </AppLayout>
  );
}

// ---------------------------------------------------------------------------------------------
type Draft = { id: string | null; name: string; workdays: number[]; start: string; end: string; breaks: BreakInput[]; late: string; early: string; isDefault: boolean };
const emptyDraft: Draft = { id: null, name: "", workdays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00", breaks: [{ start: "13:00", end: "13:30" }], late: "15", early: "15", isDefault: false };

function SchedulesSection({ companyId, schedules, loading, error, dayStart, onChange }: {
  companyId: string; schedules: Schedule[]; loading: boolean; error: unknown; dayStart: number; onChange: () => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const edit = (s: Schedule) => setDraft({
    id: s.id, name: s.name, workdays: s.workdays, start: hhmm(s.start_time), end: hhmm(s.end_time), breaks: parseBreaks(s.breaks),
    late: String(s.late_tolerance_min), early: String(s.early_tolerance_min), isDefault: s.is_default,
  });
  const save = async () => {
    if (!draft) return;
    const late = Number(draft.late), early = Number(draft.early);
    const problem = validateSchedule({ name: draft.name, workdays: draft.workdays, start: draft.start, end: draft.end, breaks: draft.breaks, lateTolerance: late, earlyTolerance: early, dayStartHour: dayStart });
    if (problem) return toast.error(problem);
    setSaving(true);
    // Only one default per company: clear the old one first.
    if (draft.isDefault) {
      const other = schedules.find((s) => s.is_default && s.id !== draft.id);
      if (other) {
        const { error: e } = await supabase.from("work_schedules").update({ is_default: false }).eq("id", other.id);
        if (e) { setSaving(false); return toast.error(e.message); }
      }
    }
    const row = { name: draft.name.trim(), workdays: draft.workdays, start_time: draft.start, end_time: draft.end, breaks: draft.breaks, late_tolerance_min: late, early_tolerance_min: early, is_default: draft.isDefault };
    const { error: e } = draft.id
      ? await supabase.from("work_schedules").update(row).eq("id", draft.id)
      : await supabase.from("work_schedules").insert({ ...row, company_id: companyId });
    setSaving(false);
    if (e) return toast.error(e.code === "23505" ? "A schedule with this name already exists" : e.message);
    toast.success("Schedule saved");
    setDraft(null);
    onChange();
  };
  const remove = async (s: Schedule) => {
    if (!window.confirm(`Delete "${s.name}"? Its assignments are removed too; attendance falls back to the department or company default.`)) return;
    const { error: e } = await supabase.from("work_schedules").delete().eq("id", s.id);
    if (e) toast.error(e.message); else onChange();
  };
  const preview = draft ? scheduledSeconds(draft.start, draft.end, draft.breaks) : null;

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-semibold">Schedules</h2>
          <p className="text-xs text-muted-foreground">Late start: first activity after start + tolerance. Early departure: last activity before end − tolerance. Breaks reduce scheduled hours.</p>
        </div>
        <Button onClick={() => setDraft({ ...emptyDraft, isDefault: schedules.length === 0 })}><Plus className="h-4 w-4" /> New schedule</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{errMsg(error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Days</TableHead><TableHead>Hours</TableHead><TableHead>Breaks</TableHead><TableHead>Tolerance (late / early)</TableHead><TableHead className="text-right">Scheduled</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && schedules.length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">No schedules yet. Without a schedule, attendance shows activity but no late starts, early departures or absences.</TableCell></TableRow>}
          {schedules.map((s) => {
            const br = parseBreaks(s.breaks);
            return (
              <TableRow key={s.id}>
                <TableCell className="font-medium">{s.name} {s.is_default && <Badge variant="secondary" className="ml-1 gap-1 text-[10px]"><Star className="h-3 w-3" />default</Badge>}</TableCell>
                <TableCell className="text-xs">{DAYS.filter(([n]) => s.workdays.includes(n)).map(([, l]) => l).join(" ") || "—"}</TableCell>
                <TableCell className="tabular-nums">{hhmm(s.start_time)}–{hhmm(s.end_time)}{s.end_time <= s.start_time ? " (+1 day)" : ""}</TableCell>
                <TableCell className="text-xs tabular-nums">{br.map((b) => `${b.start}–${b.end}`).join(", ") || "—"}</TableCell>
                <TableCell className="tabular-nums">{s.late_tolerance_min} / {s.early_tolerance_min} min</TableCell>
                <TableCell className="text-right tabular-nums">{formatDuration(scheduledSeconds(hhmm(s.start_time), hhmm(s.end_time), br))}</TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <Button size="icon" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => edit(s)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => void remove(s)}><Trash2 className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit schedule" : "New schedule"}</DialogTitle>
            <DialogDescription>Times are local to each employee's time zone. An end at or before the start ends the next day.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="ws-name">Name</Label><Input id="ws-name" value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Workdays</legend>
                <div className="flex flex-wrap gap-3">
                  {DAYS.map(([n, l]) => (
                    <label key={n} className="flex items-center gap-1.5 text-sm">
                      <Checkbox aria-label={l} checked={draft.workdays.includes(n)} onCheckedChange={(v) => setDraft({ ...draft, workdays: v === true ? [...draft.workdays, n].sort() : draft.workdays.filter((x) => x !== n) })} />{l}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="ws-start">Start</Label><Input id="ws-start" type="time" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="ws-end">End</Label><Input id="ws-end" type="time" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="ws-late">Late tolerance (min)</Label><Input id="ws-late" inputMode="numeric" value={draft.late} onChange={(e) => setDraft({ ...draft, late: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="ws-early">Early tolerance (min)</Label><Input id="ws-early" inputMode="numeric" value={draft.early} onChange={(e) => setDraft({ ...draft, early: e.target.value })} /></div>
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Breaks</legend>
                {draft.breaks.map((b, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input type="time" aria-label={`Break ${i + 1} start`} value={b.start} onChange={(e) => setDraft({ ...draft, breaks: draft.breaks.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)) })} />
                    <span className="text-xs text-muted-foreground">to</span>
                    <Input type="time" aria-label={`Break ${i + 1} end`} value={b.end} onChange={(e) => setDraft({ ...draft, breaks: draft.breaks.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)) })} />
                    <Button size="icon" variant="ghost" aria-label={`Remove break ${i + 1}`} onClick={() => setDraft({ ...draft, breaks: draft.breaks.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></Button>
                  </div>
                ))}
                {draft.breaks.length < 6 && <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft, breaks: [...draft.breaks, { start: "12:00", end: "12:30" }] })}><Plus className="h-3 w-3" /> Add break</Button>}
              </fieldset>
              <label className="flex items-center gap-2 text-sm"><Switch checked={draft.isDefault} onCheckedChange={(v) => setDraft({ ...draft, isDefault: v })} /> Company default (for employees without a department or employee assignment)</label>
              <p className="text-xs text-muted-foreground">Scheduled per day: {formatDuration(preview)}</p>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
            <Button onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function AssignmentsSection({ companyId, schedules, onChange }: { companyId: string; schedules: Schedule[]; onChange: () => void }) {
  const [targetType, setTargetType] = useState<"department" | "employee">("department");
  const [target, setTarget] = useState("");
  const [schedule, setSchedule] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const q = useQuery({
    queryKey: ["ws-assignments", companyId],
    queryFn: async () => {
      const [a, d, e] = await Promise.all([
        supabase.from("work_schedule_assignments").select("*").eq("company_id", companyId).order("valid_from"),
        supabase.from("departments").select("id, name, parent_id").eq("company_id", companyId).order("name"),
        supabase.from("employees").select("id, full_name, status").eq("company_id", companyId).order("full_name").limit(5000),
      ]);
      for (const r of [a, d, e]) if (r.error) throw r.error;
      return { assignments: (a.data ?? []) as Assignment[], departments: d.data ?? [], employees: e.data ?? [] };
    },
  });
  const tree = useMemo(() => buildDepartmentTree(q.data?.departments ?? []), [q.data]);
  const name = (a: Assignment) => (a.target_type === "department"
    ? tree.find((d) => d.id === a.target_id)?.path ?? "unknown department"
    : q.data?.employees.find((e) => e.id === a.target_id)?.full_name ?? "unknown employee");
  const add = async () => {
    if (!schedule || !target) return toast.error("Choose a schedule and who it applies to");
    if (to && from && to < from) return toast.error("The end date is before the start date");
    const { error } = await supabase.from("work_schedule_assignments").insert({
      company_id: companyId, schedule_id: schedule, target_type: targetType, target_id: target,
      valid_from: from || "2000-01-01", valid_to: to || null,
    });
    if (error) return toast.error(error.message);
    setTarget(""); onChange();
  };
  const remove = async (id: string) => {
    const { error } = await supabase.from("work_schedule_assignments").delete().eq("id", id);
    if (error) toast.error(error.message); else onChange();
  };
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Who works which schedule</h2>
      <p className="text-xs text-muted-foreground">An employee assignment wins over a department assignment; a department assignment also covers its sub-departments; everyone else uses the default schedule. Leave dates empty for "always".</p>
      <div className="grid gap-2 md:grid-cols-6">
        <Select value={targetType} onValueChange={(v) => { setTargetType(v as "department" | "employee"); setTarget(""); }}>
          <SelectTrigger aria-label="Applies to"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="department">Department</SelectItem><SelectItem value="employee">Employee</SelectItem></SelectContent>
        </Select>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger aria-label={targetType === "department" ? "Department" : "Employee"}><SelectValue placeholder={targetType === "department" ? "Department" : "Employee"} /></SelectTrigger>
          <SelectContent className="max-h-72">
            {targetType === "department"
              ? tree.map((d) => <SelectItem key={d.id} value={d.id}>{"  ".repeat(d.depth)}{d.name}</SelectItem>)
              : (q.data?.employees ?? []).filter((e) => e.status === "active").map((e) => <SelectItem key={e.id} value={e.id}>{e.full_name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={schedule} onValueChange={setSchedule}>
          <SelectTrigger aria-label="Schedule"><SelectValue placeholder="Schedule" /></SelectTrigger>
          <SelectContent>{schedules.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
        </Select>
        <Input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
        <Button onClick={() => void add()}><Plus className="h-4 w-4" /> Assign</Button>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Applies to</TableHead><TableHead>Schedule</TableHead><TableHead>From</TableHead><TableHead>To</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {(q.data?.assignments ?? []).length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No assignments.</TableCell></TableRow>}
          {(q.data?.assignments ?? []).map((a) => (
            <TableRow key={a.id}>
              <TableCell><Badge variant="outline" className="mr-2 text-[10px]">{a.target_type}</Badge>{name(a)}</TableCell>
              <TableCell>{schedules.find((s) => s.id === a.schedule_id)?.name ?? "—"}</TableCell>
              <TableCell className="tabular-nums">{a.valid_from === "2000-01-01" ? "always" : a.valid_from}</TableCell>
              <TableCell className="tabular-nums">{a.valid_to ?? "open"}</TableCell>
              <TableCell className="text-right"><Button size="icon" variant="ghost" aria-label="Remove assignment" onClick={() => void remove(a.id)}><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function CalendarSection({ companyId, onChange }: { companyId: string; onChange: () => void }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [day, setDay] = useState("");
  const [kind, setKind] = useState<CalendarDay["kind"]>("holiday");
  const [name, setName] = useState("");
  const [end, setEnd] = useState("14:00");
  const q = useQuery({
    queryKey: ["ws-calendar", companyId, year],
    queryFn: async () => {
      const { data, error } = await supabase.from("work_calendar_days").select("*").eq("company_id", companyId)
        .gte("day", `${year}-01-01`).lte("day", `${year}-12-31`).order("day");
      if (error) throw error;
      return data ?? [];
    },
  });
  const add = async () => {
    if (!day) return toast.error("Choose a date");
    if (name.length > 80) return toast.error("Name must be at most 80 characters");
    const { error } = await supabase.from("work_calendar_days").insert({
      company_id: companyId, day, kind, name: name.trim() || null, end_time: kind === "short_day" ? end : null,
    });
    if (error) return toast.error(error.code === "23505" ? "That date is already in the calendar" : error.message);
    setDay(""); setName(""); onChange();
  };
  const remove = async (id: string) => {
    const { error } = await supabase.from("work_calendar_days").delete().eq("id", id);
    if (error) toast.error(error.message); else onChange();
  };
  const label: Record<CalendarDay["kind"], string> = { holiday: "Holiday (no work)", workday: "Working day (e.g. a moved weekend)", short_day: "Short day (earlier end)" };
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Company calendar</h2>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setYear(year - 1)} aria-label="Previous year">‹</Button>
          <span className="w-14 text-center text-sm font-medium tabular-nums">{year}</span>
          <Button size="sm" variant="outline" onClick={() => setYear(year + 1)} aria-label="Next year">›</Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Applies to every schedule. A short day ends at the given time; a working day makes a normal day off a workday.</p>
      <div className="grid gap-2 md:grid-cols-5">
        <Input type="date" aria-label="Date" value={day} onChange={(e) => setDay(e.target.value)} />
        <Select value={kind} onValueChange={(v) => setKind(v as CalendarDay["kind"])}>
          <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(label) as CalendarDay["kind"][]).map((k) => <SelectItem key={k} value={k}>{label[k]}</SelectItem>)}</SelectContent>
        </Select>
        <Input placeholder="Name (optional)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Input type="time" aria-label="Short day end" value={end} disabled={kind !== "short_day"} onChange={(e) => setEnd(e.target.value)} />
        <Button onClick={() => void add()}><Plus className="h-4 w-4" /> Add day</Button>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Kind</TableHead><TableHead>Name</TableHead><TableHead>Ends</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No special days in {year}.</TableCell></TableRow>}
          {(q.data ?? []).map((c) => (
            <TableRow key={c.id}>
              <TableCell className="tabular-nums">{c.day}</TableCell>
              <TableCell>{label[c.kind]}</TableCell>
              <TableCell>{c.name ?? "—"}</TableCell>
              <TableCell className="tabular-nums">{hhmm(c.end_time) || "—"}</TableCell>
              <TableCell className="text-right"><Button size="icon" variant="ghost" aria-label={`Remove ${c.day}`} onClick={() => void remove(c.id)}><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function DayStartSection({ companyId, value, timezone, onChange }: { companyId: string; value: number; timezone: string; onChange: () => void }) {
  const [v, setV] = useState<string | null>(null);
  const save = async () => {
    const h = Number(v ?? value);
    if (!Number.isInteger(h) || h < 0 || h > 23) return toast.error("Choose an hour");
    const { error } = await supabase.from("companies").update({ attendance_day_start: h }).eq("id", companyId);
    if (error) return toast.error(error.message);
    toast.success("Saved"); setV(null); onChange();
  };
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Attendance day start</h2>
      <p className="text-sm text-muted-foreground">
        The hour at which an attendance day begins ({timezone} or the employee's own zone). Keep 00:00 unless you have night shifts;
        then pick an hour outside every shift (for day shifts 09:00–17:00 and night shifts 22:00–06:00, 07:00 works).
      </p>
      <div className="flex items-center gap-2">
        <Select value={v ?? String(value)} onValueChange={setV}>
          <SelectTrigger className="w-32" aria-label="Attendance day start"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-72">{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{String(h).padStart(2, "0")}:00</SelectItem>)}</SelectContent>
        </Select>
        <Button onClick={() => void save()} disabled={v === null || Number(v) === value}><Save className="h-4 w-4" /> Save</Button>
      </div>
    </section>
  );
}
