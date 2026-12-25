import { useState } from "react";
import { ChevronRight, CircleCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import {
  aiBreakdown, bucketKeys, type Dashboard, fillTimeline, type Kpis, pctChange, type PeriodRange, pointChange, rankShares, share, topUsage, workRelated,
} from "@/lib/analytics";
import { ruleType } from "@/lib/eventRules";
import { formatDuration } from "@/lib/time-zone";
import { ActivityChart } from "../components/ActivityChart";
import { BarList } from "../components/BarList";
import { Segmented } from "../components/controls";
import { Delta, EmptyState, Facts, KpiStrip, Panel, SeverityTag, Skeleton } from "../components/display";
import { ratingLabel } from "../components/ratings";
import { ALERT_LIMIT, useAlertList } from "../data/alerts";
import { MAX_ATTENDANCE_DAYS, type Scope, useAttendance, useTopEvents } from "../data/dashboard";
import { ago, errorMessage, severityRank } from "../format";

type Names = ReadonlyMap<string, string>;
const pct = (part: number, whole: number) => `${share(part, whole) ?? 0}%`;

export function Kpis({ current: c, previous: p, dept }: { current: Kpis; previous: Kpis | null; dept: string }) {
  const online = useOnlineNow(dept);
  const points = (now: number, before: number | undefined) => pointChange(share(now, c.active), p && before !== undefined ? share(before, p.active) : null);
  return (
    <KpiStrip items={[
      {
        label: "Active time", value: formatDuration(c.active), detail: `${c.people} ${c.people === 1 ? "person" : "people"}`, delta: <Delta value={pctChange(c.active, p?.active)} />,
        definition: "Time with keyboard or mouse activity in the foreground app, summed over everyone in view. Idle and locked time are not included.",
      },
      {
        label: "Work-related", value: pct(workRelated(c), c.active), detail: formatDuration(workRelated(c)), delta: <Delta value={points(workRelated(c), p ? workRelated(p) : undefined)} unit=" pt" />,
        definition: "Productive plus neutral time, as a share of active time.",
      },
      {
        label: "Productive", value: pct(c.productive, c.active), detail: formatDuration(c.productive), delta: <Delta value={points(c.productive, p?.productive)} unit=" pt" />,
        definition: "Time in apps and sites whose category is rated productive (department overrides applied), as a share of active time.",
      },
      {
        label: "Unproductive", value: pct(c.unproductive, c.active), detail: formatDuration(c.unproductive), delta: <Delta value={points(c.unproductive, p?.unproductive)} unit=" pt" goodWhenUp={false} />,
        definition: "Time in apps and sites whose category is rated unproductive, as a share of active time.",
      },
      {
        label: "Idle", value: pct(c.idle, c.active + c.idle), detail: formatDuration(c.idle), delta: <Delta value={pctChange(c.idle, p?.idle)} goodWhenUp={false} />,
        definition: "Time unlocked with no input beyond the agent's idle threshold (5 minutes by default), as a share of active plus idle time.",
      },
      {
        label: "Online now", value: online.data ? `${online.data.online} / ${online.data.total}` : online.error ? "—" : "…", detail: online.error ? "unavailable" : "agents, live",
        definition: "Agents that checked in during the last 3 minutes, for the selected department. Live: it does not follow the period.",
      },
    ]} />
  );
}

export function ActivityPanel({ d, range }: { d: Dashboard; range: PeriodRange }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const { bucket, timezone } = d.range;
  return (
    <Panel title="Activity over time" subtitle={`By ${bucket} (${timezone})`}
      action={<Segmented label="View" value={view} onChange={setView} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />}>
      <ActivityChart points={fillTimeline(d.timeline, bucketKeys(range, bucket))} bucket={bucket} view={view} />
    </Panel>
  );
}

/** Open alerts, most severe first. Company-wide and live: they do not follow the filters. */
export function OpenAlertsPanel() {
  const q = useAlertList("open");
  const rows = [...(q.data ?? [])].sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || b.ts - a.ts);
  const count = rows.length === ALERT_LIMIT ? `${ALERT_LIMIT}+` : rows.length;
  return (
    <Panel title="Open alerts" subtitle={q.data ? `${count} open now, most severe first` : undefined} flush action={<Link className="ms-link" to="/alerts">View all</Link>}>
      {q.data ? rows.length === 0 ? <EmptyState icon={CircleCheck} title="No open alerts">New alerts appear here as agents report them.</EmptyState> : (
        <ul className="ms-list">
          {rows.slice(0, 5).map((a) => (
            <li key={a.id}>
              <Link to={`/alerts?alert=${encodeURIComponent(a.id)}`}>
                <SeverityTag severity={a.severity} />
                <span><b>{a.message}</b><small>{a.device_id}, {ago(a.ts * 1000)}</small></span>
                <ChevronRight aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      ) : <div className="ms-panel-body">{q.error ? <p className="ms-note">Alerts unavailable: {errorMessage(q.error)}</p> : <Skeleton />}</div>}
    </Panel>
  );
}

export function ChangesPanel({ d, deptName }: { d: Dashboard; deptName: Names }) {
  const deptOf = new Map(d.employees.map((e) => [e.employee_id, e.department_id]));
  return (
    <Panel title="Needs attention" subtitle="Biggest changes against the previous period; check the context before acting"
      action={<Link className="ms-link" to="/productivity-analysis">Open analysis</Link>}>
      {d.attention.length === 0 ? <p className="ms-note">No notable changes{d.kpis.previous ? "" : " (no previous period to compare with)"}.</p> : (
        <Facts items={d.attention.map((x) => {
          const dept = x.employee_id ? deptOf.get(x.employee_id) : null;
          const productive = x.metric === "productive_share";
          const who = [x.name ?? "Unknown", dept ? deptName.get(dept) : null].filter(Boolean).join(", ");
          return {
            label: `${who}: ${productive ? "productive share" : "unproductive time"}`,
            value: productive
              ? <span className="ms-row">{x.current}% <Delta value={Math.round((x.current - x.previous) * 10) / 10} unit=" pt" /></span>
              : <span className="ms-row">{formatDuration(x.current)} <Delta value={pctChange(x.current, x.previous)} goodWhenUp={false} /></span>,
          };
        })} />
      )}
    </Panel>
  );
}

export function AttendancePanel({ range, scope }: { range: PeriodRange; scope: Scope }) {
  const q = useAttendance(range, scope);
  const body = () => {
    if (range.days > MAX_ATTENDANCE_DAYS) return <p className="ms-note">Choose at most {MAX_ATTENDANCE_DAYS} days to see attendance.</p>;
    if (!q.data) return q.error ? <p className="ms-note">Attendance unavailable: {errorMessage(q.error)}</p> : <Skeleton rows={3} />;
    const { current: c, previous: p } = q.data;
    if (!c.with_schedule) {
      return <p className="ms-note">Late starts and early departures appear once a <Link className="ms-link" to="/admin/schedules">work schedule</Link> applies.</p>;
    }
    const row = (label: string, now: number, before: number) => ({
      label, value: <span className="ms-row">{now} <Delta value={pctChange(now, before)} goodWhenUp={false} /></span>,
    });
    return <Facts items={[row("Late starts", c.late, p.late), row("Early departures", c.early, p.early), row("Absences", c.absent, p.absent)]} />;
  };
  return <Panel title="Attendance" subtitle={q.data?.current.with_schedule ? `${q.data.current.workdays} workdays` : undefined}>{body()}</Panel>;
}

export function AiPanel({ d, current: c, previous: p }: { d: Dashboard; current: Kpis; previous: Kpis | null }) {
  const now = share(c.ai, c.active) ?? 0;
  const tools = aiBreakdown(d, c.ai);
  return (
    <Panel title="AI tools" subtitle="Share of active time">
      <div className="ms-row">
        <span className="ms-kpi-value">{now}%</span>
        <Delta value={pointChange(now, p ? share(p.ai, p.active) : null)} unit=" pt" />
        <span className="ms-note is-small">{formatDuration(c.ai)}</span>
      </div>
      <p className="ms-note is-small">{tools.length ? tools.map((t) => `${t.name} ${t.share}%`).join(", ") : "No AI tools used in this period."}</p>
    </Panel>
  );
}

export function RankingsPanel({ d, deptName }: { d: Dashboard; deptName: Names }) {
  const [by, setBy] = useState<"departments" | "employees">("departments");
  const list = (kind: "productive" | "unproductive") => {
    const rows = by === "employees"
      ? rankShares(d.employees, kind, (r) => ({
        key: r.employee_id ?? `u:${r.name}`, name: r.name,
        sub: r.unbound ? "Not bound to an employee" : r.department_id ? deptName.get(r.department_id) ?? "" : "No department",
      }))
      : rankShares(d.departments, kind, (r) => ({ key: r.department_id ?? "none", name: r.name, sub: "" }));
    // Nobody belongs on "Most unproductive" with no unproductive time at all.
    const shown = rows.filter((r) => kind === "productive" || r.share > 0);
    if (shown.length === 0) {
      return <p className="ms-note">{kind === "unproductive" ? "No unproductive time in this period." : "Not enough activity to rank (at least 15 minutes each)."}</p>;
    }
    return (
      <BarList max={kind === "productive" ? 100 : undefined} items={shown.map((r) => ({
        key: r.key, name: r.name, value: r.share, display: `${r.share}%`, sub: r.sub, rating: kind,
        extra: <Delta value={r.deltaPt} unit=" pt" goodWhenUp={kind === "productive"} />,
      }))} />
    );
  };
  return (
    <Panel title="Rankings" subtitle="Share of active time. Ratings follow your category rules; review them before judging people."
      action={<Segmented label="Rank by" value={by} onChange={setBy} options={[{ value: "departments", label: "Departments" }, { value: "employees", label: "Employees" }]} />}>
      <div className="ms-cols"><div><h3>Most productive</h3>{list("productive")}</div><div><h3>Most unproductive</h3>{list("unproductive")}</div></div>
    </Panel>
  );
}

export function TopEventsPanel({ range, dept }: { range: PeriodRange; dept: string }) {
  const q = useTopEvents(range, dept);
  const rows = [...(q.data?.by_rule ?? [])].sort((a, b) => b.count - a.count).slice(0, 8);
  return (
    <Panel title="Top events" subtitle={q.data ? `${q.data.total} in this period` : undefined} action={<Link className="ms-link" to="/events">View all</Link>}>
      {!q.data ? q.error ? <p className="ms-note">Events unavailable: {errorMessage(q.error)}</p> : <Skeleton />
        : rows.length === 0 ? <p className="ms-note">No events in this period. They come from <Link className="ms-link" to="/admin/event-rules">event rules</Link>.</p>
        : <BarList items={rows.map((r) => ({ key: r.rule_id, name: r.name, value: r.count, display: r.count.toLocaleString(), sub: ruleType(r.type)?.label ?? r.type }))} />}
    </Panel>
  );
}

export function CategoriesPanel({ d, total }: { d: Dashboard; total: number }) {
  const rows = [...d.categories].sort((a, b) => b.active - a.active).slice(0, 8);
  return (
    <Panel title="Categories" subtitle="Time and share of active time">
      {rows.length === 0 ? <p className="ms-note">No categorised activity.</p> : (
        <BarList items={rows.map((r) => ({
          key: r.key, name: r.label, value: r.active, display: `${formatDuration(r.active)}, ${pct(r.active, total)}`, sub: ratingLabel(r.rating), rating: r.rating ?? "undefined",
        }))} />
      )}
    </Panel>
  );
}

export function UsagePanel({ d }: { d: Dashboard }) {
  const label = new Map(d.categories.map((c) => [c.key, c.label]));
  const rows = topUsage(d, 8);
  return (
    <Panel title="Most used apps and websites" subtitle="By active time" action={<Link className="ms-link" to="/apps-websites">Open Apps &amp; Websites</Link>}>
      {rows.length === 0 ? <p className="ms-note">No application or website activity.</p> : (
        <BarList items={rows.map((r) => ({
          key: r.key, name: r.name, value: r.active, display: formatDuration(r.active), rating: r.rating ?? "undefined",
          sub: `${r.kind}, ${r.category ? label.get(r.category) ?? r.category : "Uncategorized"}, ${ratingLabel(r.rating)}`, extra: <Delta value={r.change} goodWhenUp={r.rating !== "unproductive"} />,
        }))} />
      )}
    </Panel>
  );
}
