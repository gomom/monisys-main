/**
 * Sections of the home dashboard (WorkforcePage): rankings by share, top events, attendance, AI
 * tools, categories, apps and websites, and "Needs attention". Each section fetches only what the
 * dashboard summary does not already carry, and shows its own error or empty state.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { z } from "zod";
import { Delta, Panel, RATING_COLOR, RatingLabel } from "@/components/analytics/widgets";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import {
  aiBreakdown, barPercent, type Dashboard, type Kpis, pctChange, type PeriodRange, pointChange, rankShares, share, type ShareRow, topUsage,
} from "@/lib/analytics";
import { ruleType } from "@/lib/eventRules";
import { formatDuration } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const ALL = "__all__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");

function Bar({ pct, color }: { pct: number; color: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

// ---- rankings ------------------------------------------------------------------------------

function ShareList({ title, rows, kind }: { title: string; rows: ShareRow[]; kind: "productive" | "unproductive" }) {
  const max = Math.max(...rows.map((r) => r.share), kind === "unproductive" ? 1 : 100);
  return (
    <div className="min-w-0">
      <div className="flex justify-between border-b pb-2 text-xs font-semibold text-muted-foreground">
        <span>{title}</span><span>share of active time</span>
      </div>
      {rows.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          {kind === "unproductive" ? "No unproductive time in this period." : "Not enough activity to rank (at least 15 minutes each)."}
        </p>
      ) : (
        <ol>
          {rows.map((r, i) => (
            <li key={r.key} className="flex items-center gap-3 border-b border-border/50 py-2.5">
              <span className="w-4 text-xs tabular-nums text-muted-foreground">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={r.name}>{r.name}</div>
                {r.sub ? <div className="truncate text-xs text-muted-foreground">{r.sub}</div> : null}
                <div className="mt-1.5"><Bar pct={barPercent(r.share, max)} color={RATING_COLOR[kind]} /></div>
              </div>
              <span className="w-12 text-right text-sm font-semibold tabular-nums">{r.share}%</span>
              <span className="w-16 text-right"><Delta value={r.deltaPt} unit=" pt" goodWhenUp={kind === "productive"} /></span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function RankingsPanel({ d, deptName, className }: { d: Dashboard; deptName: Map<string, string>; className?: string }) {
  const [by, setBy] = useState<"departments" | "employees">("departments");
  const people = (r: Dashboard["employees"][number]) => ({
    key: r.employee_id ?? `u:${r.name}`, name: r.name,
    sub: r.unbound ? "not bound to an employee" : (r.department_id ? deptName.get(r.department_id) ?? "" : "No department"),
  });
  const dept = (r: Dashboard["departments"][number]) => ({ key: r.department_id ?? "none", name: r.name, sub: "" });
  // Nobody belongs on "Most unproductive" with no unproductive time at all.
  const list = (kind: "productive" | "unproductive") =>
    (by === "employees" ? rankShares(d.employees, kind, people) : rankShares(d.departments, kind, dept))
      .filter((r) => kind === "productive" || r.share > 0);
  const toggle = (
    <div role="group" aria-label="Rank by" className="flex rounded-lg bg-muted p-0.5">
      {(["departments", "employees"] as const).map((v) => (
        <button key={v} type="button" aria-pressed={by === v} onClick={() => setBy(v)}
          className={cn("min-h-8 rounded-md px-3 text-xs font-medium transition-colors", by === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {v === "departments" ? "Departments" : "Employees"}
        </button>
      ))}
    </div>
  );
  return (
    <Panel title="Rankings" subtitle="Ratings follow your category rules; review them before drawing conclusions about people." action={toggle} className={className}>
      <div className="grid gap-6 md:grid-cols-2">
        <ShareList title="Most productive" rows={list("productive")} kind="productive" />
        <ShareList title="Most unproductive" rows={list("unproductive")} kind="unproductive" />
      </div>
      <Link to="/productivity-analysis" className="mt-3 inline-block text-xs font-medium text-primary hover:underline">Full rankings in Productivity analysis</Link>
    </Panel>
  );
}

// ---- events --------------------------------------------------------------------------------

const eventsSchema = z.object({
  total: z.coerce.number(),
  previous_total: z.coerce.number(),
  by_rule: z.array(z.object({ rule_id: z.string(), name: z.string(), type: z.string(), severity: z.string(), count: z.coerce.number(), previous_count: z.coerce.number() })),
});

export function TopEventsPanel({ range, dept }: { range: PeriodRange; dept: string }) {
  const q = useQuery({
    queryKey: ["dashboard-events", range.from, range.to, dept],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("events_report", { _from: range.from, _to: range.to, _department_id: dept === ALL ? null : dept, _rule_ids: null });
      if (error) throw error;
      return eventsSchema.parse(data);
    },
  });
  const rows = [...(q.data?.by_rule ?? [])].sort((a, b) => b.count - a.count).slice(0, 8);
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Panel title="Top events" subtitle={q.data ? `${q.data.total} in this period` : undefined}
      action={<Link to="/events" className="text-xs font-medium text-primary hover:underline">View all</Link>}>
      {q.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : q.error ? (
        <p className="text-sm text-muted-foreground">Events unavailable: {errMsg(q.error)}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No events in this period. Events come from <Link to="/admin/event-rules" className="underline">event rules</Link>.</p>
      ) : (
        <ol>
          {rows.map((r) => (
            <li key={r.rule_id} className="flex items-center gap-3 border-b border-border/50 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={r.name}>{r.name}</div>
                <div className="text-xs text-muted-foreground">{ruleType(r.type)?.label ?? r.type}</div>
              </div>
              <div className="w-16"><Bar pct={barPercent(r.count, max)} color="hsl(var(--primary))" /></div>
              <span className="w-8 text-right text-sm font-semibold tabular-nums">{r.count}</span>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

// ---- attendance and AI ---------------------------------------------------------------------

type Counts = { workdays: number; late: number; early: number; absent: number; with_schedule?: number };
const countsSchema = z.object({
  current: z.object({ workdays: z.number(), late: z.number(), early: z.number(), absent: z.number(), with_schedule: z.number().optional() }),
  previous: z.object({ workdays: z.number(), late: z.number(), early: z.number(), absent: z.number(), with_schedule: z.number().optional() }),
});

/** Late starts, early departures and absences (K3), against each person's work schedule. */
export function AttendancePanel({ range, dept, employee }: { range: PeriodRange; dept: string; employee: string }) {
  const q = useQuery({
    queryKey: ["workforce-attendance", range.start, range.end, dept, employee],
    enabled: range.days <= 93,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("attendance_counts", {
        _from: range.start, _to: range.end, _department_id: dept === ALL ? null : dept, _employee_ids: employee === ALL ? null : [employee],
      });
      if (error) throw error;
      const parsed = countsSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected attendance data");
      return parsed.data;
    },
  });
  const tile = (label: string, value: number, prev: number, definition: string) => (
    <div className={cn("rounded-lg p-3", value > 0 ? "bg-warning/10" : "bg-muted/50")} title={definition}>
      <div className="text-xl font-bold tabular-nums">{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5"><Delta value={pctChange(value, prev)} goodWhenUp={false} /></div>
    </div>
  );
  let body: React.ReactNode;
  if (range.days > 93) body = <p className="text-sm text-muted-foreground">Choose at most 93 days to see attendance.</p>;
  else if (q.error) body = <p className="text-sm text-muted-foreground">Attendance unavailable: {errMsg(q.error)}</p>;
  else if (!q.data) body = <p className="text-sm text-muted-foreground">Loading…</p>;
  else if (!q.data.current.with_schedule) {
    body = <p className="text-sm text-muted-foreground">Late starts and early departures appear once a work schedule applies (<Link to="/admin/schedules" className="underline">Work schedules</Link>).</p>;
  } else {
    const c: Counts = q.data.current, p: Counts = q.data.previous;
    body = (
      <div className="grid grid-cols-3 gap-2">
        {tile("Late starts", c.late, p.late, "Workdays where the first activity began after the scheduled start plus the late tolerance.")}
        {tile("Early departures", c.early, p.early, "Finished workdays where the last activity ended before the scheduled end minus the early tolerance.")}
        {tile("Absences", c.absent, p.absent, "Workdays with no activity and no approved offline time (holidays and time off excluded).")}
      </div>
    );
  }
  return <Panel title="Attendance" subtitle={q.data?.current.with_schedule ? `${q.data.current.workdays} workdays` : undefined}>{body}</Panel>;
}

export function AiPanel({ d, c, p }: { d: Dashboard; c: Kpis; p: Kpis | null }) {
  const now = share(c.ai, c.active) ?? 0;
  const tools = aiBreakdown(d, c.ai);
  return (
    <Panel title="AI tools" subtitle="share of active time">
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-bold tabular-nums">{now}%</span>
        <Delta value={pointChange(now, p ? share(p.ai, p.active) : null)} unit=" pt" />
        <span className="text-xs text-muted-foreground">{formatDuration(c.ai)}</span>
      </div>
      <div className="mt-2"><Bar pct={Math.min(100, now)} color="hsl(var(--primary))" /></div>
      <p className="mt-2 text-xs text-muted-foreground">
        {tools.length ? tools.map((t) => `${t.name} ${t.share}%`).join(" · ") : "No AI tools used in this period."}
      </p>
    </Panel>
  );
}

// ---- categories, apps and websites --------------------------------------------------------

export function CategoriesPanel({ d, total }: { d: Dashboard; total: number }) {
  const rows = [...d.categories].sort((a, b) => b.active - a.active).slice(0, 7);
  const max = Math.max(1, ...rows.map((r) => r.active));
  return (
    <Panel title="Categories" subtitle="time · share of active time">
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No categorised activity.</p> : (
        <ul>
          {rows.map((r) => (
            <li key={r.key} className="border-b border-border/50 py-2.5">
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="flex min-w-0 items-center gap-2 font-medium">
                  <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: RATING_COLOR[r.rating ?? "undefined"] }} />
                  <span className="truncate">{r.label}</span>
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{formatDuration(r.active)} · <strong className="text-foreground">{share(r.active, total) ?? 0}%</strong></span>
              </div>
              <div className="mt-1.5"><Bar pct={barPercent(r.active, max)} color={RATING_COLOR[r.rating ?? "undefined"]} /></div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function UsagePanel({ d, className }: { d: Dashboard; className?: string }) {
  const rows = topUsage(d, 8);
  const label = new Map(d.categories.map((c) => [c.key, c.label]));
  return (
    <Panel title="Most used apps and websites" subtitle="by active time"
      action={<Link to="/apps-websites" className="text-xs font-medium text-primary hover:underline">Open Apps &amp; websites</Link>} className={className}>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No application or website activity.</p> : (
        <div className="overflow-x-auto">
          <Table className="min-w-[520px]">
            <TableHeader><TableRow>
              <TableHead>App or website</TableHead><TableHead>Category</TableHead><TableHead>Rating</TableHead>
              <TableHead className="text-right">Time</TableHead><TableHead className="text-right">Change</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.key}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-muted text-[11px] font-bold text-muted-foreground">{r.name.charAt(0).toUpperCase()}</span>
                      <div className="min-w-0"><div className="truncate font-medium" title={r.name}>{r.name}</div><div className="text-xs text-muted-foreground">{r.kind}</div></div>
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{r.category ? label.get(r.category) ?? r.category : "Uncategorized"}</TableCell>
                  <TableCell><RatingLabel rating={r.rating} /></TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{formatDuration(r.active)}</TableCell>
                  <TableCell className="text-right"><Delta value={r.change} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}

// ---- needs attention ----------------------------------------------------------------------

export function NeedsAttention({ d, deptName }: { d: Dashboard; deptName: Map<string, string> }) {
  const deptOf = new Map(d.employees.filter((e) => e.employee_id).map((e) => [e.employee_id as string, e.department_id]));
  return (
    <section aria-label="Needs attention">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">Needs attention</h2>
        <span className="text-xs text-muted-foreground">The biggest changes against the previous period (at least 30 minutes active in both). Check the context before acting on them.</span>
      </div>
      {d.attention.length === 0 ? (
        <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">No notable changes{d.kpis.previous ? "" : " (no data for the previous period to compare with)"}.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {d.attention.map((x, i) => {
            const dept = x.employee_id ? deptOf.get(x.employee_id) : null;
            const who = [x.name ?? "Unknown", dept ? deptName.get(dept) : null].filter(Boolean).join(" · ");
            const productive = x.metric === "productive_share";
            return (
              <Link key={`${x.metric}-${x.employee_id ?? i}`} to="/productivity-analysis"
                className="rounded-xl border bg-card p-4 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <div className="text-xs font-semibold text-muted-foreground">{productive ? "Productive share" : "Unproductive time"}</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-xl font-bold tabular-nums">{productive ? `${x.current}%` : formatDuration(x.current)}</span>
                  {productive
                    ? <Delta value={Math.round((x.current - x.previous) * 10) / 10} unit=" pt" />
                    : <Delta value={pctChange(x.current, x.previous)} goodWhenUp={false} />}
                </div>
                <div className="mt-1 truncate text-xs text-muted-foreground" title={who}>{who}</div>
              </Link>
            );
          })}
        </div>
      )}
    </section>
  );
}
