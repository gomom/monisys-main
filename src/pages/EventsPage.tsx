import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { z } from "zod";
import { AppLayout } from "@/components/layout/AppLayout";
import { Delta, KpiCard, Panel, PeriodPicker } from "@/components/analytics/widgets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { supabase } from "@/integrations/supabase/client";
import { addDays, bucketKeys, type DateStr, pctChange, periodRange, type PeriodKind, type PeriodRange, shiftAnchor, todayInZone } from "@/lib/analytics";
import { describeEvent, ruleType } from "@/lib/eventRules";
import { downloadText, toCsv } from "@/lib/export-csv";
import { buildDepartmentTree } from "@/lib/org";
import { formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const n = z.coerce.number();
const reportSchema = z.object({
  timezone: z.string(),
  total: n,
  previous_total: n,
  by_day: z.array(z.object({ day: z.string(), count: n })),
  by_rule: z.array(z.object({ rule_id: z.string(), name: z.string(), type: z.string(), severity: z.string(), count: n, previous_count: n })),
  by_employee: z.array(z.object({ employee_id: z.string(), name: z.string(), department_id: z.string().nullable(), count: n, previous_count: n })),
  events: z.array(z.object({
    id: z.string(), occurred_at: z.string(), employee_id: z.string(), employee_name: z.string(), rule_id: z.string(),
    rule_name: z.string(), rule_type: z.string(), severity: z.string(), details: z.record(z.unknown()).nullable(),
  })),
});
type Report = z.infer<typeof reportSchema>;
const SEVERITY_CLASS: Record<string, string> = { info: "text-muted-foreground", warning: "text-warning border-warning/40", critical: "text-destructive border-destructive/40" };

export default function EventsPage() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const today = todayInZone(tz);
  const [kind, setKind] = useState<PeriodKind>("week");
  const [anchor, setAnchor] = useState<DateStr | null>(null);
  const [customEnd, setCustomEnd] = useState<DateStr | null>(null);
  const [dept, setDept] = useState(ALL);
  const [rule, setRule] = useState(ALL);
  const a = anchor ?? today;
  const e = customEnd ?? a;
  const range = useMemo(() => {
    try { return { r: periodRange(kind, a, tz, prefs.data?.weekStart ?? 1, e), error: null }; }
    catch (err) { return { r: null, error: errMsg(err) }; }
  }, [kind, a, e, tz, prefs.data?.weekStart]);

  const metaQ = useQuery({
    queryKey: ["events-meta"],
    queryFn: async () => {
      const [d, r] = await Promise.all([
        supabase.from("departments").select("id, name, parent_id").order("name"),
        supabase.from("event_rules").select("id, name, type").order("name"),
      ]);
      if (d.error) throw d.error;
      if (r.error) throw r.error;
      return { departments: d.data ?? [], rules: r.data ?? [] };
    },
  });
  const tree = useMemo(() => buildDepartmentTree(metaQ.data?.departments ?? []), [metaQ.data]);
  const deptName = useMemo(() => new Map((metaQ.data?.departments ?? []).map((d) => [d.id, d.name])), [metaQ.data]);

  const q = useQuery({
    queryKey: ["events-report", range.r?.from, range.r?.to, dept, rule],
    enabled: !!range.r && !prefs.isLoading,
    staleTime: 60_000,
    queryFn: async (): Promise<Report> => {
      const r = range.r as PeriodRange;
      const { data, error } = await supabase.rpc("events_report", {
        _from: r.from, _to: r.to, _department_id: dept === ALL ? null : dept, _rule_ids: rule === ALL ? null : [rule],
      });
      if (error) throw error;
      const parsed = reportSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected events data");
      return parsed.data;
    },
  });
  const d = q.data;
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
  const exportCsv = async () => {
    if (!d || !range.r) return;
    try {
      const { error } = await supabase.rpc("log_audit_event", { _action: "activity.export", _target_type: "events", _details: { rows: d.events.length, from: range.r.from, to: range.r.to } });
      if (error) throw new Error(`Export not recorded in the audit log: ${error.message}`);
      downloadText(`events-${range.r.start}-to-${range.r.end}.csv`, toCsv(
        [`time (${d.timezone})`, "employee", "rule", "type", "severity", "detail"],
        d.events.map((x) => [formatInZone(x.occurred_at, d.timezone).slice(0, 16), x.employee_name, x.rule_name, x.rule_type, x.severity, describeEvent(x.rule_type, x.details)]),
      ));
    } catch (err) { toast.error(errMsg(err)); }
  };

  const chart = range.r && d ? (() => {
    const counts = new Map(d.by_day.map((x) => [x.day, x.count]));
    return bucketKeys(range.r, "day").map((k) => ({ day: k.slice(5), count: counts.get(k) ?? 0 }));
  })() : [];

  return (
    <AppLayout title="Events" subtitle="Rule-based events: late starts, inactivity, restricted sites, keywords and more">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PeriodPicker kind={kind} onKind={onKind} range={range.r} onShift={onShift} anchor={a} customEnd={e}
            onAnchor={setAnchor} onCustomEnd={setCustomEnd} canGoForward={!!range.r && range.r.end <= today} />
          <div className="flex flex-wrap items-center gap-2">
            <Select value={dept} onValueChange={setDept}>
              <SelectTrigger className="h-8 w-[180px]" aria-label="Department"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72"><SelectItem value={ALL}>All departments</SelectItem>
                {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={rule} onValueChange={setRule}>
              <SelectTrigger className="h-8 w-[180px]" aria-label="Rule"><SelectValue /></SelectTrigger>
              <SelectContent className="max-h-72"><SelectItem value={ALL}>All rules</SelectItem>
                {(metaQ.data?.rules ?? []).map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}</SelectContent>
            </Select>
            <Button size="sm" variant="outline" onClick={() => void exportCsv()} disabled={!d || d.events.length === 0}><Download className="h-4 w-4" /> Export</Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Times in {tz}. Events come from <Link to="/admin/event-rules" className="underline">event rules</Link>, evaluated every 5 minutes for employees bound to agents; details never include window titles or URLs.
        </p>
        {range.error ? <p className="text-sm text-destructive">{range.error}</p> : null}
        {q.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{errMsg(q.error)}</div> : null}
        {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {d ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <KpiCard label="Events" value={String(d.total)} delta={<Delta value={pctChange(d.total, d.previous_total)} goodWhenUp={false} />} definition="Events recorded by all rules in view during the period, compared with the previous period of the same length." />
              <KpiCard label="Rules with events" value={String(d.by_rule.length)} definition="Rules that produced at least one event in the period." />
              <KpiCard label="People with events" value={String(d.by_employee.length)} detail={d.by_employee.length === 50 ? "top 50 shown" : undefined} definition="Employees with at least one event in the period (the ranking lists at most 50)." />
            </div>
            <Panel title="Events per day" subtitle={`(${d.timezone})`}>
              <div className="h-[200px]" aria-hidden>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chart}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                    <XAxis dataKey="day" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={30} />
                    <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }} />
                    <Bar dataKey="count" name="Events" fill="hsl(var(--primary))" isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <table className="sr-only"><caption>Events per day</caption><tbody>{d.by_day.map((x) => <tr key={x.day}><td>{x.day}</td><td>{x.count}</td></tr>)}</tbody></table>
            </Panel>
            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="By rule">
                <RankTable rows={d.by_rule.map((r) => ({ key: r.rule_id, name: r.name, sub: `${ruleType(r.type)?.label ?? r.type} · ${r.severity}`, count: r.count, prev: r.previous_count }))} />
              </Panel>
              <Panel title="By employee">
                <RankTable rows={d.by_employee.map((r) => ({ key: r.employee_id, name: r.name, sub: r.department_id ? deptName.get(r.department_id) ?? "" : "No department", count: r.count, prev: r.previous_count }))} />
              </Panel>
            </div>
            <Panel title="Event log" subtitle={d.events.length === 500 ? "Latest 500 events" : `${d.events.length} events`}>
              {d.events.length === 0 ? <p className="text-sm text-muted-foreground">No events in this period.</p> : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader><TableRow><TableHead>Time</TableHead><TableHead>Employee</TableHead><TableHead>Rule</TableHead><TableHead>What happened</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {d.events.map((x) => (
                        <TableRow key={x.id}>
                          <TableCell className="whitespace-nowrap tabular-nums">{formatInZone(x.occurred_at, d.timezone).slice(0, 16)}</TableCell>
                          <TableCell>{x.employee_name}</TableCell>
                          <TableCell><span className="mr-1">{x.rule_name}</span><Badge variant="outline" className={cn("text-[10px]", SEVERITY_CLASS[x.severity])}>{x.severity}</Badge></TableCell>
                          <TableCell className="text-sm">{describeEvent(x.rule_type, x.details)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </Panel>
          </>
        ) : null}
      </div>
    </AppLayout>
  );
}

function RankTable({ rows }: { rows: { key: string; name: string; sub: string; count: number; prev: number }[] }) {
  if (rows.length === 0) return <p className="text-sm text-muted-foreground">No events.</p>;
  return (
    <Table>
      <TableHeader><TableRow><TableHead>Name</TableHead><TableHead className="text-right">Events</TableHead><TableHead className="text-right">Change</TableHead></TableRow></TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell><div className="font-medium">{r.name}</div><div className="text-xs text-muted-foreground">{r.sub}</div></TableCell>
            <TableCell className="text-right tabular-nums">{r.count}</TableCell>
            <TableCell className="text-right"><Delta value={pctChange(r.count, r.prev)} goodWhenUp={false} /></TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
