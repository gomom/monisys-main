import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Panel } from "@/components/analytics/widgets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { supabase } from "@/integrations/supabase/client";
import { addDays, type DateStr, isDateStr, laneBox, type LaneSegment, type Lanes, lanesSchema, todayInZone } from "@/lib/analytics";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration, formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const PAGE = 25;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const SEG_CLASS: Record<string, string> = { productive: "bg-success", neutral: "bg-warning", unproductive: "bg-destructive", undefined: "bg-muted-foreground/60", idle: "bg-border" };
const RANGES: { label: string; from: number; to: number }[] = [
  { label: "Whole day", from: 0, to: 24 }, { label: "06:00–20:00", from: 6, to: 20 }, { label: "08:00–18:00", from: 8, to: 18 },
  { label: "Morning (06–12)", from: 6, to: 12 }, { label: "Afternoon (12–18)", from: 12, to: 18 }, { label: "Night (18–24)", from: 18, to: 24 },
];

export default function ActivityHistoryPage() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const today = todayInZone(tz);
  const [day, setDay] = useState<DateStr | null>(null);
  const [dept, setDept] = useState(ALL);
  const [app, setApp] = useState("");
  const [appQ, setAppQ] = useState("");
  const [range, setRange] = useState(0);
  const [offset, setOffset] = useState(0);
  const d = day ?? today;
  const deptQ = useQuery({
    queryKey: ["ah-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const deptName = useMemo(() => new Map((deptQ.data ?? []).map((x) => [x.id, x.name])), [deptQ.data]);
  const q = useQuery({
    queryKey: ["lanes", d, dept, appQ, offset],
    enabled: !prefs.isLoading && isDateStr(d),
    staleTime: 60_000,
    queryFn: async (): Promise<Lanes> => {
      const { data, error } = await supabase.rpc("activity_lanes", { _day: d, _department_id: dept === ALL ? null : dept, _app: appQ || null, _offset: offset, _limit: PAGE });
      if (error) throw error;
      const parsed = lanesSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected activity data");
      return parsed.data;
    },
  });
  const win = RANGES[range];
  const setDayAndReset = (v: DateStr) => { setDay(v); setOffset(0); };

  return (
    <AppLayout title="Activity History" subtitle="A day of work, per employee, as a timeline">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous day" onClick={() => setDayAndReset(addDays(d, -1))}><ChevronLeft className="h-4 w-4" /></Button>
          <Input type="date" className="h-8 w-[150px]" aria-label="Day" value={d} max={today} onChange={(e) => isDateStr(e.target.value) && setDayAndReset(e.target.value)} />
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next day" disabled={d >= today} onClick={() => setDayAndReset(addDays(d, 1))}><ChevronRight className="h-4 w-4" /></Button>
          <Select value={dept} onValueChange={(v) => { setDept(v); setOffset(0); }}>
            <SelectTrigger className="h-8 w-[190px]" aria-label="Department"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72"><SelectItem value={ALL}>All departments</SelectItem>
              {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}</SelectContent>
          </Select>
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); setAppQ(app.trim().slice(0, 100)); setOffset(0); }}>
            <Input className="h-8 w-[180px]" placeholder="Only app or site…" value={app} maxLength={100} onChange={(e) => setApp(e.target.value)} aria-label="Filter by app or website" />
            <Button size="sm" variant="outline" type="submit">Filter</Button>
          </form>
          <Select value={String(range)} onValueChange={(v) => setRange(Number(v))}>
            <SelectTrigger className="h-8 w-[170px]" aria-label="Visible hours"><SelectValue /></SelectTrigger>
            <SelectContent>{RANGES.map((x, i) => <SelectItem key={x.label} value={String(i)}>{x.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Each lane is one employee's day in their time zone (company: {tz}); colours follow the rating of the app or site, grey is idle, gaps are locked, logged out or offline.
          Only the app and website are shown, never window titles.
        </p>
        {q.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{errMsg(q.error)}</div> : null}
        <Panel title={`Activity on ${d}`} subtitle={q.data ? `${q.data.total} employee${q.data.total === 1 ? "" : "s"}${appQ ? ` · only "${appQ}"` : ""}` : undefined}
          action={q.data && q.data.total > PAGE ? (
            <div className="flex items-center gap-1 text-xs">
              <Button size="sm" variant="outline" className="h-7" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
              <span className="tabular-nums">{offset + 1}–{Math.min(offset + PAGE, q.data.total)} of {q.data.total}</span>
              <Button size="sm" variant="outline" className="h-7" disabled={offset + PAGE >= q.data.total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
            </div>
          ) : null}>
          {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {q.data && q.data.employees.length === 0 ? <p className="text-sm text-muted-foreground">No employees in view.</p> : null}
          {q.data && q.data.employees.length > 0 ? (
            <div className="space-y-1.5">
              <div className="ml-[180px] flex justify-between text-[10px] text-muted-foreground" aria-hidden>
                {Array.from({ length: win.to - win.from + 1 }, (_, i) => win.from + i).filter((h, i, a) => a.length <= 13 || (h - win.from) % 2 === 0).map((h) => <span key={h}>{String(h % 24).padStart(2, "0")}</span>)}
              </div>
              {q.data.employees.map((e) => (
                <div key={e.employee_id} className="flex items-center gap-2">
                  <div className="w-[172px] shrink-0">
                    <div className="truncate text-sm font-medium" title={e.name}>{e.name}</div>
                    <div className="truncate text-[10px] text-muted-foreground">{e.department_id ? deptName.get(e.department_id) ?? "" : "No department"} · {formatDuration(e.active)} active</div>
                  </div>
                  <div className="relative h-7 flex-1 overflow-hidden rounded bg-muted/40" role="img" aria-label={`${e.name}: ${formatDuration(e.active)} active, ${formatDuration(e.idle)} idle, ${e.segments.length} segments`}>
                    {e.segments.map((s, i) => <SegmentBar key={i} seg={s} dayStart={e.day_start} from={win.from} to={win.to} tz={e.timezone} />)}
                  </div>
                </div>
              ))}
              <div className="ml-[180px] flex flex-wrap gap-3 pt-2 text-[10px] text-muted-foreground">
                {(["productive", "neutral", "unproductive", "undefined", "idle"] as const).map((k) => <span key={k} className="flex items-center gap-1"><span className={cn("inline-block h-2.5 w-2.5 rounded-sm", SEG_CLASS[k])} />{k}</span>)}
              </div>
            </div>
          ) : null}
        </Panel>
      </div>
    </AppLayout>
  );
}

function SegmentBar({ seg, dayStart, from, to, tz }: { seg: LaneSegment; dayStart: number; from: number; to: number; tz: string }) {
  const box = laneBox(seg, dayStart, from, to);
  if (!box) return null;
  const cls = seg.state === "idle" ? SEG_CLASS.idle : SEG_CLASS[seg.rating ?? "undefined"];
  const t = (x: number) => formatInZone(new Date(x * 1000).toISOString(), tz).slice(11, 16);
  const title = `${t(seg.s)}–${t(seg.e)} · ${seg.state === "idle" ? "idle in " : ""}${seg.app || "unknown app"}${seg.domain ? ` · ${seg.domain}` : ""} · ${formatDuration(seg.e - seg.s)}`;
  return <div className={cn("absolute top-0 h-full", cls)} style={{ left: `${box.left}%`, width: `${box.width}%` }} title={title} />;
}
