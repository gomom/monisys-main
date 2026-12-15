import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, CheckCircle2, CircleHelp, Database, HardDrive, Loader2, RefreshCw, ScrollText, TriangleAlert, XCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import {
  agentHealth, DATA_TYPE_LABELS, formatAge, formatBytes, formatCount, type Health, jobHealth, queueHealth, rollupHealth,
  storageEstimateSchema, systemStatusSchema, worst,
} from "@/lib/operations";
import { logsSummarySchema } from "@/lib/system-logs";
import { formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

/** System Status → Overview: agents, jobs, queues, storage, and a summary of the logs. Admins only. */
export function OverviewView() {
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const statusQ = useQuery({
    queryKey: ["system-status"], refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("system_status");
      if (error) throw error;
      return systemStatusSchema.parse(data);
    },
  });
  const storageQ = useQuery({
    queryKey: ["storage-estimate"], staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("storage_estimate");
      if (error) throw error;
      return storageEstimateSchema.parse(data);
    },
  });
  const logsQ = useQuery({
    queryKey: ["system-logs-summary"], refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("system_logs_summary", {});
      if (error) throw error;
      return logsSummarySchema.parse(data);
    },
  });
  const s = statusQ.data;
  const l = logsQ.data;
  const when = (iso: string | null | undefined) => (iso ? formatInZone(iso, tz).slice(0, 16) : "never");

  return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>{s ? `Checked ${when(s.generated_at)} (${tz}); refreshes every minute.` : null}</span>
          <Button size="sm" variant="outline" onClick={() => { void statusQ.refetch(); void storageQ.refetch(); void logsQ.refetch(); }} disabled={statusQ.isFetching}>
            <RefreshCw className={cn("h-3 w-3", statusQ.isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
        {statusQ.isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : null}
        {statusQ.error ? <p className="text-sm text-destructive">{errMsg(statusQ.error)}</p> : null}
        {s ? (
          <>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <Card title="Agents" health={agentHealth(s.agents)} icon={<Activity className="h-4 w-4" />}>
                <Line k="Online now (last 3 min)" v={`${s.agents.online} of ${s.agents.total}`} />
                <Line k="Seen today, not online" v={s.agents.offline_today} />
                <Line k="Silent over 7 days" v={s.agents.silent_over_7_days} />
                <Line k="Last check-in" v={when(s.agents.last_check_in)} />
                <Line k="Versions" v={Object.entries(s.agents.versions).map(([v, n]) => `${v}: ${n}`).join(", ") || "—"} />
              </Card>
              <Card title="Activity processing" health={rollupHealth(s.rollups)} icon={<Activity className="h-4 w-4" />}>
                <Line k="Processed up to" v={when(s.rollups?.watermark)} />
                <Line k="Delay" v={formatAge(s.rollups?.lag_seconds)} />
                <Line k="Last run" v={when(s.rollups?.last_run_at)} />
                <Line k="Errors in last run" v={s.rollups?.errors ?? "—"} />
              </Card>
              <Card title="Event rules" health={s.event_rules.with_errors > 0 ? "warn" : s.event_rules.enabled === 0 ? "unknown" : "ok"} icon={<TriangleAlert className="h-4 w-4" />}>
                <Line k="Enabled rules" v={s.event_rules.enabled} />
                <Line k="Rules with errors" v={s.event_rules.with_errors} />
                <Line k="Last evaluated" v={when(s.event_rules.last_run_at)} />
              </Card>
              <Card title="Notifications" health={queueHealth(s.notifications.pending, s.notifications.oldest_pending, s.notifications.failed_24h)} icon={<Activity className="h-4 w-4" />}>
                <Line k="Waiting" v={s.notifications.pending} />
                <Line k="Oldest waiting since" v={s.notifications.oldest_pending ? when(s.notifications.oldest_pending) : "—"} />
                <Line k="Sent / failed (24 h)" v={`${s.notifications.sent_24h} / ${s.notifications.failed_24h}`} />
              </Card>
              <Card title="Scheduled reports" health={s.reports.schedules === 0 ? "unknown" : queueHealth(s.reports.pending, null, s.reports.failed_7d)} icon={<Activity className="h-4 w-4" />}>
                <Line k="Enabled schedules" v={s.reports.schedules} />
                <Line k="Waiting" v={s.reports.pending} />
                <Line k="Sent / failed (7 days)" v={`${s.reports.sent_7d} / ${s.reports.failed_7d}`} />
              </Card>
              <Card title="Retention and storage" health={!s.retention ? "unknown" : s.retention.status === "succeeded" && !s.retention.errors ? "ok" : s.retention.status === "running" ? "ok" : "warn"} icon={<HardDrive className="h-4 w-4" />}>
                <Line k="Last retention run" v={s.retention ? `${s.retention.status}, ${when(s.retention.finished_at ?? s.retention.started_at)}` : "never"} />
                <Line k="Screenshots stored" v={`${formatCount(s.screenshots.objects)} (${formatBytes(s.screenshots.bytes)})`} />
                <Line k="License" v={s.license ? `${s.license.plan ?? "—"}, ${s.license.status ?? "—"}${s.license.valid ? "" : " (not valid)"}` : "none"} />
                {s.database ? <Line k="Database (all companies)" v={`${formatBytes(s.database.size_bytes)}, PostgreSQL ${s.database.version}`} /> : null}
              </Card>
              <Card title="Logs" icon={<ScrollText className="h-4 w-4" />}
                health={!l ? "unknown" : l.newest_critical && Date.now() - Date.parse(l.newest_critical.occurred_at) < 3_600_000 ? "bad" : l.errors_1h > 0 || l.agents_unhealthy > 0 ? "warn" : "ok"}>
                {logsQ.error ? <Line k="Could not load" v={<span className="text-destructive">{errMsg(logsQ.error)}</span>} /> : null}
                {l ? (
                  <>
                    <Line k="Errors (last hour / 24 h)" v={`${formatCount(l.errors_1h)} / ${formatCount(l.errors_24h)}`} />
                    <Line k="Warnings (24 h)" v={formatCount(l.warnings_24h)} />
                    <Line k="Agents needing attention" v={<Link className="underline" to="/admin/system-status?view=agents">{l.agents_unhealthy}</Link>} />
                    <Line k="Newest critical" v={l.newest_critical ? `${when(l.newest_critical.occurred_at)}, ${l.newest_critical.module}` : "none in 24 h"} />
                    {l.top_errors.map((e) => (
                      <Line key={e.fingerprint} k={`×${formatCount(e.n)} ${e.module}`} v={<span className="block max-w-[200px] truncate text-xs" title={e.message}>{e.message}</span>} />
                    ))}
                    <Line k="Details" v={<Link className="underline" to="/admin/system-status?view=logs&sev=40,50">Open errors in Logs</Link>} />
                  </>
                ) : null}
              </Card>
            </div>

            <section className="space-y-2 rounded-lg border bg-card p-4">
              <h2 className="flex items-center gap-2 font-semibold"><HealthIcon h={worst(...s.jobs.map(jobHealth))} /> Background jobs</h2>
              <p className="text-xs text-muted-foreground">Scheduled database jobs (shared by all companies on this server) with their last result.</p>
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Job</TableHead><TableHead>Schedule</TableHead><TableHead>Last run ({tz})</TableHead><TableHead>Result</TableHead><TableHead>Failures (24 h)</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {s.jobs.length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">No scheduled jobs found (pg_cron is not installed).</TableCell></TableRow>}
                  {s.jobs.map((j) => (
                    <TableRow key={j.name}>
                      <TableCell className="font-medium"><HealthIcon h={jobHealth(j)} /> {j.name}{j.active ? "" : " (paused)"}</TableCell>
                      <TableCell className="font-mono text-xs">{j.schedule}</TableCell>
                      <TableCell className="tabular-nums text-xs">{when(j.last_run_at)}</TableCell>
                      <TableCell className="max-w-[320px] truncate text-xs" title={j.message ?? ""}>{j.status ?? "not run yet"}{j.status === "failed" && j.message ? `: ${j.message}` : ""}</TableCell>
                      <TableCell className={cn("tabular-nums", j.failures_24h > 0 && "text-destructive")}>{j.failures_24h}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          </>
        ) : null}

        <section className="space-y-2 rounded-lg border bg-card p-4">
          <h2 className="flex items-center gap-2 font-semibold"><Database className="h-4 w-4" /> Storage estimate</h2>
          <p className="text-xs text-muted-foreground">
            This company's data now, the daily average over the last 7 days, and the expected size once retention is reached (daily average × retention days).
            Sizes of database tables are estimates (this company's share of each table); screenshot sizes are exact.
          </p>
          {storageQ.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {storageQ.error ? <p className="text-sm text-destructive">{errMsg(storageQ.error)}</p> : null}
          {storageQ.data ? (
            <Table>
              <TableHeader><TableRow>
                <TableHead>Data</TableHead><TableHead className="text-right">Now</TableHead><TableHead className="text-right">Per day</TableHead>
                <TableHead className="text-right">Retention</TableHead><TableHead className="text-right">Expected at retention</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {storageQ.data.items.map((i) => (
                  <TableRow key={i.kind}>
                    <TableCell className="font-medium">{DATA_TYPE_LABELS[i.kind] ?? i.kind}</TableCell>
                    <TableCell className="text-right tabular-nums">{i.kind === "screenshots" ? `${formatCount(i.rows)} files` : `${formatCount(i.rows)} rows`}<div className="text-xs text-muted-foreground">{formatBytes(i.bytes)}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{i.per_day === null ? "" : `${formatCount(i.per_day)} rows`}<div className="text-xs text-muted-foreground">{formatBytes(i.bytes_per_day)}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{i.retention_days} days</TableCell>
                    <TableCell className="text-right tabular-nums">{i.projected_rows === null ? "" : `${formatCount(i.projected_rows)} rows`}<div className="text-xs text-muted-foreground">{formatBytes(i.projected_bytes)}</div></TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="font-semibold">Total</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{formatBytes(storageQ.data.items.reduce((a, i) => a + i.bytes, 0))}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">{formatBytes(storageQ.data.items.reduce((a, i) => a + i.bytes_per_day, 0))}</TableCell>
                  <TableCell />
                  <TableCell className="text-right font-semibold tabular-nums">{formatBytes(storageQ.data.items.reduce((a, i) => a + i.projected_bytes, 0))}</TableCell>
                </TableRow>
              </TableBody>
            </Table>
          ) : null}
          <p className="text-xs text-muted-foreground">Retention periods are set in Admin → Evidence &amp; Retention. Screenshot capture can be switched off with screenshot policies.</p>
        </section>
      </div>
  );
}

const HEALTH_TEXT: Record<Health, string> = { ok: "OK", warn: "Needs attention", bad: "Problem", unknown: "No data" };

function HealthIcon({ h }: { h: Health }) {
  const cls = "inline h-4 w-4";
  if (h === "ok") return <CheckCircle2 className={cn(cls, "text-success")} aria-label={HEALTH_TEXT[h]} />;
  if (h === "warn") return <TriangleAlert className={cn(cls, "text-warning")} aria-label={HEALTH_TEXT[h]} />;
  if (h === "bad") return <XCircle className={cn(cls, "text-destructive")} aria-label={HEALTH_TEXT[h]} />;
  return <CircleHelp className={cn(cls, "text-muted-foreground")} aria-label={HEALTH_TEXT[h]} />;
}

function Card({ title, health, icon, children }: { title: string; health: Health; icon: ReactNode; children: ReactNode }) {
  return (
    <section className={cn("space-y-2 rounded-lg border bg-card p-4",
      health === "bad" && "border-destructive/40", health === "warn" && "border-warning/40")}>
      <h2 className="flex items-center justify-between gap-2 font-semibold">
        <span className="flex items-center gap-2">{icon}{title}</span>
        <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground"><HealthIcon h={health} />{HEALTH_TEXT[health]}</span>
      </h2>
      <dl className="space-y-1 text-sm">{children}</dl>
    </section>
  );
}

function Line({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-right tabular-nums">{v}</dd>
    </div>
  );
}
