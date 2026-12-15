import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { z } from "zod";
import { Delta, KpiCard, Panel, PeriodPicker, RatingTimeline } from "@/components/analytics/widgets";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { usePeriodState } from "@/hooks/usePeriodState";
import { supabase } from "@/integrations/supabase/client";
import {
  bucketKeys, type Dashboard, fillTimeline, heatGrid, heatLevel, type Heatmap, heatmapSchema, parseDashboard, pctChange, type PeriodRange, pointChange, share,
} from "@/lib/analytics";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
type Metric = "productive" | "unproductive" | "neutral" | "idle" | "share";
const METRIC_LABEL: Record<Metric, string> = { productive: "Productive time", unproductive: "Unproductive time", neutral: "Neutral time", idle: "Idle time", share: "Productive share" };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LEVEL_CLASS = ["bg-muted/40", "bg-destructive/50", "bg-warning/50", "bg-warning/25", "bg-success/40", "bg-success/80"];
const LEVEL_TEXT = ["not enough data", "under 20 %", "20-40 %", "40-60 %", "60-80 %", "80 % or more"];

/** Body of the former ProductivityAnalysisPage (route moved into a consolidated page). */
export function TrendsView() {
  const p = usePeriodState("week", 93);
  const [dept, setDept] = useState(ALL);
  const deptQ = useQuery({
    queryKey: ["pa-departments"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const deptName = useMemo(() => new Map((deptQ.data ?? []).map((d) => [d.id, d.name])), [deptQ.data]);
  const r = p.range;
  const deptArg = dept === ALL ? null : dept;

  const dashQ = useQuery({
    queryKey: ["pa-dashboard", r?.from, r?.to, dept],
    enabled: !!r && p.ready, staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("dashboard_summary", { _from: (r as PeriodRange).from, _to: (r as PeriodRange).to, _department_id: deptArg });
      if (error) throw error;
      return parseDashboard(data);
    },
  });
  const heatQ = useQuery({
    queryKey: ["pa-heatmap", r?.start, r?.end, dept],
    enabled: !!r && p.ready, staleTime: 60_000,
    queryFn: async (): Promise<Heatmap> => {
      const { data, error } = await supabase.rpc("productivity_heatmap", { _from: (r as PeriodRange).start, _to: (r as PeriodRange).end, _department_id: deptArg });
      if (error) throw error;
      const parsed = heatmapSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected heatmap data");
      return parsed.data;
    },
  });
  const d = dashQ.data;
  const c = d?.kpis.current;
  const pr = d?.kpis.previous;

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PeriodPicker {...p.picker} />
          <Select value={dept} onValueChange={setDept}>
            <SelectTrigger className="h-8 w-[200px]" aria-label="Department"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72"><SelectItem value={ALL}>All departments</SelectItem>
              {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">Times in {p.tz}. Ratings come from <Link to="/admin/productivity-ratings" className="underline">Productivity Ratings</Link>; review them before drawing conclusions about people.</p>
        {p.error ? <p className="text-sm text-destructive">{p.error}</p> : null}
        {dashQ.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{errMsg(dashQ.error)}</div> : null}
        {dashQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {d && r ? (
          !c ? <p className="rounded-xl border bg-card p-6 text-center text-sm text-muted-foreground">No activity recorded in this period.</p> : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
                <KpiCard label="Productive" value={formatDuration(c.productive)} detail={`${share(c.productive, c.active) ?? 0}% of active`} delta={<Delta value={pctChange(c.productive, pr?.productive)} />} definition="Active time in apps and sites rated productive." />
                <KpiCard label="Neutral" value={formatDuration(c.neutral)} detail={`${share(c.neutral, c.active) ?? 0}% of active`} delta={<Delta value={pctChange(c.neutral, pr?.neutral)} />} definition="Active time in apps and sites rated neutral." />
                <KpiCard label="Unproductive" value={formatDuration(c.unproductive)} detail={`${share(c.unproductive, c.active) ?? 0}% of active`} delta={<Delta value={pctChange(c.unproductive, pr?.unproductive)} goodWhenUp={false} />} definition="Active time in apps and sites rated unproductive." />
                <KpiCard label="Not rated" value={formatDuration(c.undefined)} detail={`${share(c.undefined, c.active) ?? 0}% of active`} definition="Active time in uncategorised apps and sites, or categories without a rating. Categorise them in Apps & Websites." />
                <KpiCard label="Idle" value={formatDuration(c.idle)} detail={`${share(c.idle, c.active + c.idle) ?? 0}% of active + idle`} delta={<Delta value={pctChange(c.idle, pr?.idle)} goodWhenUp={false} />} definition="Time without keyboard or mouse input beyond the idle threshold." />
              </div>
              <Panel title="Activity over time" subtitle={d.range.bucket === "hour" ? "By hour" : "By day"}>
                <RatingTimeline points={fillTimeline(d.timeline, bucketKeys(r, d.range.bucket))} bucket={d.range.bucket} />
              </Panel>
              <HeatmapPanel q={heatQ} />
              <Rankings d={d} deptName={deptName} />
              <Compare range={r} employees={d.employees.filter((x) => x.employee_id).map((x) => ({ id: x.employee_id as string, name: x.name }))} departments={tree} />
            </>
          )
        ) : null}
      </div>
    </>
  );
}

function HeatmapPanel({ q }: { q: { data?: Heatmap; error: unknown; isLoading: boolean } }) {
  const grid = q.data ? heatGrid(q.data.cells) : null;
  const best = q.data?.best_hour;
  return (
    <Panel title="Productivity heatmap" subtitle={`Productive share of active time by weekday and hour (${q.data?.timezone ?? ""})`}
      action={best ? <span className="text-xs text-muted-foreground">Most productive hour: <b className="text-foreground">{String(best.hour).padStart(2, "0")}:00</b> ({best.share}%)</span> : null}>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : q.isLoading || !grid ? <Loader2 className="h-4 w-4 animate-spin" /> : (
        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0.5 text-[10px]">
            <thead><tr><th scope="col" className="w-10" />{Array.from({ length: 24 }, (_, h) => <th key={h} scope="col" className="font-normal text-muted-foreground">{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</th>)}</tr></thead>
            <tbody>
              {grid.map((row, i) => (
                <tr key={DAYS[i]}>
                  <th scope="row" className="pr-1 text-left font-normal text-muted-foreground">{DAYS[i]}</th>
                  {row.map((cell, h) => {
                    const lvl = heatLevel(cell.active, cell.productive);
                    const label = `${DAYS[i]} ${String(h).padStart(2, "0")}:00 — ${lvl === 0 ? `${LEVEL_TEXT[0]} (${formatDuration(cell.active)})` : `${share(cell.productive, cell.active)}% productive of ${formatDuration(cell.active)}`}`;
                    return <td key={h} title={label} aria-label={label} className={cn("h-6 min-w-[1.25rem] rounded-sm", LEVEL_CLASS[lvl])} />;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex flex-wrap items-center gap-3 text-[10px] text-muted-foreground">
            {LEVEL_TEXT.map((t, i) => <span key={t} className="flex items-center gap-1"><span className={cn("inline-block h-3 w-3 rounded-sm", LEVEL_CLASS[i])} />{t}</span>)}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Rankings({ d, deptName }: { d: Dashboard; deptName: Map<string, string> }) {
  const [metric, setMetric] = useState<Metric>("productive");
  type Row = Dashboard["employees"][number] | Dashboard["departments"][number];
  const value = (x: Row) => metric === "share" ? (share(x.productive, x.active) ?? -1) : x[metric];
  const prev = (x: Row) => metric === "share" ? share(x.previous_productive, x.previous_active)
    : ({ productive: x.previous_productive, unproductive: x.previous_unproductive, neutral: x.previous_neutral, idle: x.previous_idle } as const)[metric];
  const fmt = (x: Row) => metric === "share" ? `${share(x.productive, x.active) ?? "—"}%` : formatDuration(x[metric]);
  const delta = (x: Row) => metric === "share"
    ? <Delta value={pointChange(share(x.productive, x.active), share(x.previous_productive, x.previous_active))} unit=" pt" />
    : <Delta value={pctChange(x[metric], prev(x) as number)} goodWhenUp={metric === "productive" || metric === "neutral"} />;
  const table = (rows: Row[], sub: (x: Row) => string) => (
    <Table>
      <TableHeader><TableRow><TableHead className="w-8">#</TableHead><TableHead>Name</TableHead><TableHead className="text-right">Active</TableHead><TableHead className="text-right">{METRIC_LABEL[metric]}</TableHead><TableHead className="text-right">Change</TableHead></TableRow></TableHeader>
      <TableBody>
        {rows.length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No activity.</TableCell></TableRow>}
        {rows.map((x, i) => (
          <TableRow key={i}>
            <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
            <TableCell><div className="font-medium">{x.name}</div><div className="text-xs text-muted-foreground">{sub(x)}</div></TableCell>
            <TableCell className="text-right tabular-nums">{formatDuration(x.active)}</TableCell>
            <TableCell className="text-right tabular-nums">{fmt(x)}</TableCell>
            <TableCell className="text-right">{delta(x)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  const sorted = <T extends Row>(xs: T[]) => [...xs].filter((x) => x.active > 0).sort((a, b) => value(b) - value(a));
  return (
    <Panel title="Rankings" subtitle="Ranked by the chosen metric; ratings follow your category rules"
      action={
        <Select value={metric} onValueChange={(v) => setMetric(v as Metric)}>
          <SelectTrigger className="h-8 w-[170px] text-xs" aria-label="Ranking metric"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(METRIC_LABEL) as Metric[]).map((m) => <SelectItem key={m} value={m}>{METRIC_LABEL[m]}</SelectItem>)}</SelectContent>
        </Select>
      }>
      <Tabs defaultValue="people">
        <TabsList><TabsTrigger value="people">Employees</TabsTrigger><TabsTrigger value="departments">Departments</TabsTrigger></TabsList>
        <TabsContent value="people">{table(sorted(d.employees).slice(0, 50), (x) => {
          const e = x as Dashboard["employees"][number];
          return e.unbound ? "not bound to an employee" : e.department_id ? deptName.get(e.department_id) ?? "" : "No department";
        })}</TabsContent>
        <TabsContent value="departments">{table(sorted(d.departments), () => "direct members")}</TabsContent>
      </Tabs>
    </Panel>
  );
}

const compareSchema = z.object({
  kind: z.enum(["employee", "department"]),
  items: z.array(z.object({ id: z.string(), name: z.string(), series: z.array(z.object({ day: z.string(), active: z.coerce.number(), productive: z.coerce.number(), unproductive: z.coerce.number() })) })),
});
const COLORS = ["hsl(var(--primary))", "hsl(var(--success))", "hsl(var(--warning))", "hsl(var(--destructive))", "#8b5cf6", "#0ea5e9", "#f97316", "#14b8a6"];

function Compare({ range, employees, departments }: { range: PeriodRange; employees: { id: string; name: string }[]; departments: { id: string; name: string; depth: number }[] }) {
  const [kind, setKind] = useState<"employee" | "department">("employee");
  const [ids, setIds] = useState<string[]>([]);
  const options = kind === "employee" ? employees : departments;
  const q = useQuery({
    queryKey: ["pa-compare", range.start, range.end, kind, ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("productivity_compare", { _from: range.start, _to: range.end, _kind: kind, _ids: ids });
      if (error) throw error;
      const parsed = compareSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected comparison data");
      return parsed.data;
    },
  });
  const chart = useMemo(() => {
    if (!q.data) return [];
    const days = bucketKeys(range, "day");
    return days.map((day) => {
      const row: Record<string, string | number | null> = { day: day.slice(5) };
      for (const it of q.data.items) {
        const s = it.series.find((x) => x.day === day);
        row[it.id] = s ? share(s.productive, s.active) : null;
      }
      return row;
    });
  }, [q.data, range]);
  const toggle = (id: string, on: boolean) => setIds((x) => (on ? (x.length >= 8 ? x : [...x, id]) : x.filter((y) => y !== id)));
  return (
    <Panel title="Compare" subtitle="Daily productive share of up to 8 employees or departments"
      action={
        <Select value={kind} onValueChange={(v) => { setKind(v as "employee" | "department"); setIds([]); }}>
          <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="Compare"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="employee">Employees</SelectItem><SelectItem value="department">Departments</SelectItem></SelectContent>
        </Select>
      }>
      <div className="mb-3 flex max-h-28 flex-wrap gap-x-4 gap-y-1 overflow-y-auto">
        {options.length === 0 && <span className="text-sm text-muted-foreground">Nothing to compare in this period.</span>}
        {options.map((o) => (
          <label key={o.id} className="flex items-center gap-1.5 text-xs">
            <Checkbox aria-label={`Compare ${o.name}`} checked={ids.includes(o.id)} disabled={!ids.includes(o.id) && ids.length >= 8} onCheckedChange={(v) => toggle(o.id, v === true)} />{o.name}
          </label>
        ))}
      </div>
      {ids.length > 0 ? <Button size="sm" variant="ghost" className="mb-2 h-7 text-xs" onClick={() => setIds([])}>Clear ({ids.length}/8)</Button> : null}
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      {q.data && q.data.items.length > 0 ? (
        <div className="h-[260px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart}>
              <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
              <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={40} />
              <Tooltip formatter={(v) => (v === null || v === undefined ? "no activity" : `${v}%`)} contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }} />
              <Legend formatter={(id: string) => <span className="text-xs">{q.data?.items.find((x) => x.id === id)?.name ?? id}</span>} />
              {q.data.items.map((it, i) => <Line key={it.id} dataKey={it.id} stroke={COLORS[i % COLORS.length]} dot={false} strokeWidth={2} connectNulls={false} isAnimationActive={false} />)}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : ids.length === 0 ? <p className="text-xs text-muted-foreground">Select up to 8 to compare.</p> : <Loader2 className="h-4 w-4 animate-spin" />}
    </Panel>
  );
}
