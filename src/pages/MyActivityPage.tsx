import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { KpiCard, Panel, PeriodPicker } from "@/components/analytics/widgets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/hooks/useAuth";
import { useMyProfile } from "@/hooks/useMyProfile";
import { usePeriodState } from "@/hooks/usePeriodState";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { addDays, type DateStr, todayInZone } from "@/lib/analytics";
import { formatClock, zonedDateTime } from "@/lib/attendance";
import {
  activityMap, myDaySchema, myPeriodSchema, type MyProfile, periodTotals, productivePercent, SLOT_SECONDS, type SlotClass, topItems,
} from "@/lib/selfMonitoring";
import { formatDuration, formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

type Offline = Database["public"]["Tables"]["offline_activities"]["Row"];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const OFFLINE_KINDS: Offline["kind"][] = ["meeting", "call", "field_work", "training", "other"];

const SLOT_STYLE: Record<SlotClass, string> = {
  productive: "bg-success",
  neutral: "bg-info/70",
  unproductive: "bg-destructive/80",
  undefined: "bg-muted-foreground/50",
  idle: "bg-warning/60",
  none: "bg-muted",
};
const SLOT_LABEL: Record<SlotClass, string> = {
  productive: "Productive", neutral: "Neutral", unproductive: "Unproductive", undefined: "Not rated", idle: "Idle", none: "No activity",
};

export default function MyActivityPage() {
  const me = useMyProfile();
  return (
    <AppLayout title="My activity" subtitle="Your own working time and activity, as your organisation sees it">
      {me.isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : me.error ? (
        <p className="text-sm text-destructive">{errMsg(me.error)}</p>
      ) : !me.data ? (
        <div className="max-w-xl space-y-2 rounded-lg border bg-card p-4 text-sm">
          <p className="font-medium">Your account is not linked to an employee yet.</p>
          <p className="text-muted-foreground">Ask an administrator to link your console account to your employee record (Admin → Organization → Employees).</p>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground">
            {me.data.name}{me.data.department ? ` · ${me.data.department}` : ""} · times in {me.data.timezone}.
            You see applications, websites and their categories, never window titles or page addresses. Your manager sees the same figures.
          </p>
          <Tabs defaultValue="day" className="space-y-4">
            <TabsList>
              <TabsTrigger value="day">Day</TabsTrigger>
              <TabsTrigger value="period">Period</TabsTrigger>
              <TabsTrigger value="offline">Offline time</TabsTrigger>
              <TabsTrigger value="timeoff">Time off</TabsTrigger>
            </TabsList>
            <TabsContent value="day"><DayView me={me.data} /></TabsContent>
            <TabsContent value="period"><PeriodView /></TabsContent>
            <TabsContent value="offline"><OfflineView me={me.data} /></TabsContent>
            <TabsContent value="timeoff"><TimeOffView me={me.data} /></TabsContent>
          </Tabs>
        </div>
      )}
    </AppLayout>
  );
}

// ---------------------------------------------------------------------------------------------
function DayView({ me }: { me: NonNullable<MyProfile> }) {
  const tz = me.timezone;
  const today = todayInZone(tz);
  const [day, setDay] = useState<DateStr>(today);
  const q = useQuery({
    queryKey: ["my-day", day],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_day", { _day: day });
      if (error) throw error;
      return myDaySchema.parse(data);
    },
  });
  const d = q.data;
  const slots = useMemo(() => (d && d.day_start !== null ? activityMap(d.segments, d.day_start, d.day_end) : []), [d]);
  const items = useMemo(() => (d ? topItems(d.segments, 10) : []), [d]);
  const a = d?.attendance;
  const share = productivePercent(a?.productive_seconds, a?.active_seconds);
  const hours = Array.from({ length: Math.ceil(slots.length / 12) }, (_, h) => slots.slice(h * 12, h * 12 + 12));

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="outline" aria-label="Previous day" onClick={() => setDay(addDays(day, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <Input type="date" aria-label="Show day" className="w-[160px]" value={day} max={today} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <Button size="icon" variant="outline" aria-label="Next day" disabled={day >= today} onClick={() => setDay(addDays(day, 1))}><ChevronRight className="h-4 w-4" /></Button>
        {q.isFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      {d ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="At work" value={formatDuration(a?.at_work_seconds ?? 0)}
              detail={a?.first_activity ? `${formatClock(a.first_activity, tz)} – ${formatClock(a.last_activity, tz)}` : "No activity"}
              definition="From the first to the last activity of your working day, with gaps over the company's limit left out." />
            <KpiCard label="Active" value={formatDuration(a?.active_seconds ?? d.active)} detail={`Idle ${formatDuration(a?.idle_seconds ?? d.idle)}`}
              definition="Time with keyboard or mouse use. Idle starts after the idle threshold set by your organisation." />
            <KpiCard label="Productive" value={share === null ? "—" : `${share}%`} detail={formatDuration(a?.productive_seconds ?? 0)}
              definition="Share of active time in applications and sites your organisation rates as productive for your department." />
            <KpiCard label="Schedule" value={a?.day_type ? a.day_type.replace("_", " ") : "—"}
              detail={[a?.schedule_name, a?.late_seconds ? `late ${Math.round(a.late_seconds / 60)} min` : null, a?.early_seconds ? `left ${Math.round(a.early_seconds / 60)} min early` : null,
                a?.offline_seconds ? `offline ${formatDuration(a.offline_seconds)}` : null].filter(Boolean).join(" · ") || "No schedule"}
              definition="Your work schedule for this day, with late starts and early departures beyond the tolerance, and approved offline time." />
          </div>

          <Panel title="Activity map" subtitle={`Each square is ${SLOT_SECONDS / 60} minutes; one row per hour (${tz}).`}>
            <div className="space-y-1 overflow-x-auto p-4" role="img" aria-label={`Activity map for ${day}`}>
              {hours.map((row, h) => (
                <div key={h} className="flex items-center gap-1">
                  <span className="w-12 shrink-0 text-right text-[10px] tabular-nums text-muted-foreground">{formatInZone(new Date(row[0].start * 1000).toISOString(), tz).slice(11, 16)}</span>
                  {row.map((s) => (
                    <span key={s.start} className={cn("h-3 w-5 rounded-sm", SLOT_STYLE[s.cls])}
                      title={`${formatInZone(new Date(s.start * 1000).toISOString(), tz).slice(11, 16)} ${SLOT_LABEL[s.cls]}`} />
                  ))}
                </div>
              ))}
              <div className="flex flex-wrap gap-3 pt-2 text-[11px] text-muted-foreground">
                {(Object.keys(SLOT_LABEL) as SlotClass[]).map((c) => (
                  <span key={c} className="flex items-center gap-1"><span className={cn("h-3 w-3 rounded-sm", SLOT_STYLE[c])} />{SLOT_LABEL[c]}</span>
                ))}
              </div>
            </div>
          </Panel>

          <Panel title="Applications and websites" subtitle="Active time per application or site this day">
            <Table>
              <TableHeader><TableRow><TableHead>Application</TableHead><TableHead>Website</TableHead><TableHead>Category</TableHead><TableHead>Rating</TableHead><TableHead className="text-right">Active</TableHead></TableRow></TableHeader>
              <TableBody>
                {items.length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No activity recorded.</TableCell></TableRow>}
                {items.map((i) => (
                  <TableRow key={`${i.app}|${i.domain}`}>
                    <TableCell>{i.app}</TableCell>
                    <TableCell>{i.domain || "—"}</TableCell>
                    <TableCell>{i.category ?? "uncategorized"}</TableCell>
                    <TableCell>{i.rating ?? "not rated"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatDuration(i.seconds)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Panel>
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function PeriodView() {
  const p = usePeriodState("week", 93);
  const q = useQuery({
    queryKey: ["my-period", p.range?.start, p.range?.end],
    enabled: !!p.range,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_period", { _from: p.range!.start, _to: p.range!.end });
      if (error) throw error;
      return myPeriodSchema.parse(data);
    },
  });
  const days = q.data?.days ?? [];
  const t = periodTotals(days);
  const share = productivePercent(t.productive, t.active);
  return (
    <div className="space-y-4">
      <PeriodPicker {...p.picker} />
      {p.error ? <p className="text-sm text-destructive">{p.error}</p> : null}
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Days present" value={`${t.present}`} detail={`${t.workdays} workdays · ${t.absences} absences`} definition="Days with activity or approved offline time; absences are workdays without either." />
        <KpiCard label="At work" value={formatDuration(t.atWork)} detail={`Offline ${formatDuration(t.offline)}`} definition="Sum of daily time at work, plus approved offline time shown separately." />
        <KpiCard label="Active" value={formatDuration(t.active)} detail={`Idle ${formatDuration(t.idle)}`} definition="Time with keyboard or mouse use." />
        <KpiCard label="Productive" value={share === null ? "—" : `${share}%`} detail={`${t.late} late starts · ${t.early} early departures`} definition="Share of active time rated productive for your department." />
      </div>
      <Panel title="Days">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Day</TableHead><TableHead>Type</TableHead><TableHead>First – last</TableHead><TableHead className="text-right">At work</TableHead>
            <TableHead className="text-right">Active</TableHead><TableHead className="text-right">Productive</TableHead><TableHead>Notes</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {q.isLoading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
            {days.map((d) => {
              const pct = productivePercent(d.productive_seconds, d.active_seconds);
              return (
                <TableRow key={d.day}>
                  <TableCell className="whitespace-nowrap tabular-nums">{d.day}</TableCell>
                  <TableCell>{d.time_off_kind ? `time off (${d.time_off_kind})` : (d.day_type ?? "—").replace("_", " ")}</TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">{d.first_activity ? `${formatClock(d.first_activity, p.tz)} – ${formatClock(d.last_activity, p.tz)}` : "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(d.at_work_seconds ?? 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatDuration(d.active_seconds ?? 0)}</TableCell>
                  <TableCell className="text-right tabular-nums">{pct === null ? "—" : `${pct}%`}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {[d.absent ? "absent" : null, d.late_seconds ? `late ${Math.round(d.late_seconds / 60)} min` : null,
                      d.early_seconds ? `early ${Math.round(d.early_seconds / 60)} min` : null, d.offline_seconds ? `offline ${formatDuration(d.offline_seconds)}` : null]
                      .filter(Boolean).join(" · ")}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function OfflineView({ me }: { me: NonNullable<MyProfile> }) {
  const { profile } = useAuth();
  const qc = useQueryClient();
  const tz = me.timezone;
  const today = todayInZone(tz);
  const [day, setDay] = useState<DateStr>(today);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("10:00");
  const [kind, setKind] = useState<Offline["kind"]>("meeting");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const q = useQuery({
    queryKey: ["my-offline"],
    queryFn: async () => {
      const { data, error } = await supabase.from("offline_activities").select("*")
        .eq("employee_id", me.employee_id).order("start_at", { ascending: false }).limit(200);
      if (error) throw error;
      return (data ?? []) as Offline[];
    },
  });
  const refresh = () => { for (const k of ["my-offline", "my-day", "my-period"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const add = async () => {
    if (saving || !profile?.company_id) return;
    if (note.trim().length < 3) return toast.error("Describe the work (at least 3 characters)");
    let start: Date, end: Date;
    try {
      start = zonedDateTime(day, from, tz);
      end = zonedDateTime(to > from ? day : addDays(day, 1), to, tz);
    } catch (e) { return toast.error(errMsg(e)); }
    if (end.getTime() <= start.getTime()) return toast.error("The end must be after the start");
    if (end.getTime() - start.getTime() > 16 * 3600_000) return toast.error("At most 16 hours per entry");
    if (start.getTime() > Date.now()) return toast.error("Offline time cannot start in the future");
    setSaving(true);
    const { error } = await supabase.from("offline_activities").insert({
      company_id: profile.company_id, employee_id: me.employee_id, start_at: start.toISOString(), end_at: end.toISOString(), kind, note: note.trim(),
    });
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Sent; your manager or an administrator will approve or reject it");
    setNote("");
    refresh();
  };
  const withdraw = async (o: Offline) => {
    if (!window.confirm("Withdraw this request?")) return;
    const { error } = await supabase.from("offline_activities").delete().eq("id", o.id).eq("status", "pending");
    if (error) toast.error(error.message); else refresh();
  };
  return (
    <Panel title="Offline time" subtitle="Work done away from the computer (meetings, calls, field work). Approved time counts as time at work.">
      <div className="grid gap-2 p-4 md:grid-cols-7">
        <Input type="date" aria-label="Date" value={day} max={today} onChange={(e) => setDay(e.target.value)} />
        <Input type="time" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="time" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} />
        <Select value={kind} onValueChange={(v) => setKind(v as Offline["kind"])}>
          <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
          <SelectContent>{OFFLINE_KINDS.map((k) => <SelectItem key={k} value={k}>{k.replace("_", " ")}</SelectItem>)}</SelectContent>
        </Select>
        <Input className="md:col-span-2" placeholder="What was done" aria-label="What was done" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Request</Button>
      </div>
      {q.error ? <p className="px-4 text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>When ({tz})</TableHead><TableHead>Kind</TableHead><TableHead>Note</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No requests yet.</TableCell></TableRow>}
          {(q.data ?? []).map((o) => (
            <TableRow key={o.id}>
              <TableCell className="whitespace-nowrap tabular-nums">{formatInZone(o.start_at, tz).slice(0, 16)} – {formatInZone(o.end_at, tz).slice(11, 16)}</TableCell>
              <TableCell>{o.kind.replace("_", " ")}</TableCell>
              <TableCell className="max-w-[280px] truncate" title={o.note}>{o.note}</TableCell>
              <TableCell>
                <Badge variant="outline" className={cn("text-[10px]", o.status === "approved" && "text-success", o.status === "rejected" && "text-destructive")}>
                  {o.status === "pending" ? "waiting for approval" : o.status}
                </Badge>
                {o.decision_note ? <div className="text-[10px] text-muted-foreground" title={o.decision_note}>{o.decision_note}</div> : null}
              </TableCell>
              <TableCell className="text-right">
                {o.status === "pending" ? <Button size="icon" variant="ghost" aria-label="Withdraw request" onClick={() => void withdraw(o)}><Trash2 className="h-4 w-4" /></Button> : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------
function TimeOffView({ me }: { me: NonNullable<MyProfile> }) {
  const q = useQuery({
    queryKey: ["my-time-off", me.employee_id],
    queryFn: async () => {
      const { data, error } = await supabase.from("employee_time_off").select("id, start_date, end_date, kind, note").eq("employee_id", me.employee_id).order("start_date", { ascending: false }).limit(200);
      if (error) throw error;
      return data ?? [];
    },
  });
  return (
    <Panel title="Time off" subtitle="Recorded by your manager or an administrator. Days off are not counted as absences.">
      {q.error ? <p className="px-4 text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>From</TableHead><TableHead>To</TableHead><TableHead>Kind</TableHead><TableHead>Note</TableHead></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">No time off recorded.</TableCell></TableRow>}
          {(q.data ?? []).map((t) => (
            <TableRow key={t.id}>
              <TableCell className="tabular-nums">{t.start_date}</TableCell>
              <TableCell className="tabular-nums">{t.end_date}</TableCell>
              <TableCell>{t.kind.replace("_", " ")}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{t.note ?? "—"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
