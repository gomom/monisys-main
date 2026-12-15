import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bug, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import { formatBytes, formatCount } from "@/lib/operations";
import { agentFlagLabel, type AgentHealthRow, agentHealthSchema, AGENT_SORTS, type AgentSort } from "@/lib/system-logs";
import { formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

const SORT_LABELS: Record<AgentSort, string> = {
  last_seen: "Latest report", rss: "Memory", cpu: "CPU", loop: "Slowest loop", backlog: "Events waiting", fails: "Failed sends",
};
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const n = (v: number | null, unit = "") => (v === null ? "—" : `${formatCount(v)}${unit}`);

/**
 * System Status → Agents: each device's latest self-report (agents 4.6.1 and later), worst first by
 * the chosen measure, with the reasons it needs attention. A row opens that device's logs.
 * Admins only (agent_health refuses everyone else).
 */
export function AgentsHealthView() {
  const tz = useCompanyPrefs().data?.timezone ?? "UTC";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [sort, setSort] = useState<AgentSort>("last_seen");
  const [busyDevice, setBusyDevice] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["agent-health", sort], refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("agent_health", { _sort: sort, _limit: 500 });
      if (error) throw error;
      return agentHealthSchema.parse(data);
    },
  });

  const openLogs = (r: AgentHealthRow) =>
    navigate(`/admin/system-status?view=logs&range=24h&sev=all&device=${encodeURIComponent(r.device_id)}`);

  const setLevel = async (r: AgentHealthRow, level: "debug" | null) => {
    setBusyDevice(r.device_id);
    try {
      const { error } = await supabase.rpc("set_device_log_level", { _device_id: r.device_id, _level: level, _minutes: 60 });
      if (error) return void toast.error(error.message);
      toast.success(level ? `Debug logging on for ${r.device_id} for 1 hour (applies at its next check-in, within about a minute)` : `Logging back to normal for ${r.device_id}`);
      await qc.invalidateQueries({ queryKey: ["agent-health"] });
    } finally {
      setBusyDevice(null);
    }
  };

  const rows = q.data?.rows ?? [];
  const flagged = rows.filter((r) => r.flags.length > 0).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <Label htmlFor="agent-sort" className="text-xs">Sort by</Label>
          <Select value={sort} onValueChange={(v) => setSort(v as AgentSort)}>
            <SelectTrigger id="agent-sort" className="w-48"><SelectValue /></SelectTrigger>
            <SelectContent>{AGENT_SORTS.map((s) => <SelectItem key={s} value={s}>{SORT_LABELS[s]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          {q.data ? (
            <span>
              {rows.length} reporting, {flagged} need attention
              {q.data.devices_without_metrics > 0 ? `, ${q.data.devices_without_metrics} without health reports (agent older than 4.6.1 or not seen since)` : ""}
              {q.data.latest_version ? `. Newest agent here: ${q.data.latest_version}` : ""}
            </span>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => void q.refetch()} disabled={q.isFetching}>
            <RefreshCw className={cn("h-3 w-3", q.isFetching && "animate-spin")} /> Refresh
          </Button>
        </div>
      </div>

      {q.isLoading ? <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading" /> : null}
      {q.error ? (
        <div className="flex items-center gap-2 text-sm text-destructive">
          {errMsg(q.error)} <Button size="sm" variant="outline" onClick={() => void q.refetch()}>Retry</Button>
        </div>
      ) : null}

      {q.data ? (
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Device</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Latest report ({tz})</TableHead>
                <TableHead className="text-right">Memory</TableHead>
                <TableHead className="text-right">CPU</TableHead>
                <TableHead className="text-right">Slowest loop</TableHead>
                <TableHead className="text-right">Waiting</TableHead>
                <TableHead className="text-right">Failed sends</TableHead>
                <TableHead>Needs attention</TableHead>
                <TableHead><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow><TableCell colSpan={10} className="text-sm text-muted-foreground">No agent has sent a health report yet. Agents 4.6.1 and later send one with every heartbeat.</TableCell></TableRow>
              ) : null}
              {rows.map((r) => (
                <TableRow key={`${r.company_id}:${r.device_id}`} className="cursor-pointer" onClick={() => openLogs(r)}
                  tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") openLogs(r); }} aria-label={`Open logs for ${r.device_id}`}>
                  <TableCell>
                    <div className="font-medium">{r.device_id}</div>
                    <div className="text-xs text-muted-foreground">{[r.username, r.os].filter(Boolean).join(" · ") || "—"}</div>
                  </TableCell>
                  <TableCell className="text-xs">{r.agent_version ?? "—"}{r.log_level && r.log_level !== "default" ? <Badge variant="outline" className="ml-1">{r.log_level}</Badge> : null}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs tabular-nums">{formatInZone(r.reported_at, tz).slice(0, 16)}</TableCell>
                  <TableCell className="text-right tabular-nums">{n(r.rss_mb, " MB")}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.cpu_pct === null ? "—" : `${r.cpu_pct.toFixed(1)} %`}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.loop_max_ms === null ? "—" : `${(r.loop_max_ms / 1000).toFixed(1)} s`}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {n(r.queue_events)}
                    {r.spool_bytes ? <div className="text-xs text-muted-foreground">{formatBytes(r.spool_bytes)} on disk</div> : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {n(r.send_fail_streak)}
                    {r.last_http_status && r.last_http_status !== 200 ? <div className="text-xs text-muted-foreground">last HTTP {r.last_http_status}</div> : null}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {r.flags.length === 0 ? <span className="text-xs text-muted-foreground">—</span> : null}
                      {r.flags.map((f) => (
                        <Badge key={f} variant="outline" className="gap-1 border-warning/50 text-xs font-normal">
                          <TriangleAlert className="h-3 w-3 text-warning" aria-hidden />{agentFlagLabel(f)}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    {r.log_level === "debug" ? (
                      <Button size="sm" variant="ghost" disabled={busyDevice === r.device_id} onClick={() => void setLevel(r, null)}>Normal logging</Button>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busyDevice === r.device_id} onClick={() => void setLevel(r, "debug")}
                        title="Debug logging for 1 hour, then back to normal automatically">
                        <Bug className="h-3 w-3" /> Debug 1 h
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}
