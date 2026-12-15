import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { toCsv, downloadText } from "@/lib/export-csv";
import { browserTimeZone, formatInZone } from "@/lib/time-zone";

const PAGE = 100;
const ALL = "__all__";
const OUTCOMES = ["success", "denied", "error"];

export default function AdminAuditLog() {
  const tz = browserTimeZone();
  const [action, setAction] = useState("");
  const [outcome, setOutcome] = useState(ALL);
  const [beforeId, setBeforeId] = useState<number | null>(null);
  const [pages, setPages] = useState<number[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [exporting, setExporting] = useState(false);

  const actionFilter = action.trim().toLowerCase();
  const validAction = actionFilter === "" || /^[a-z0-9_.]{1,64}$/.test(actionFilter);

  const { data, isLoading, error } = useQuery({
    queryKey: ["audit-events", actionFilter, outcome, beforeId],
    enabled: validAction,
    queryFn: async () => {
      let q = supabase.from("audit_events")
        .select("id, occurred_at, actor_id, actor_kind, action, target_type, target_id, outcome, purpose, details")
        .order("id", { ascending: false }).limit(PAGE);
      // "_" is a LIKE wildcard: escape it so "evidence.screenshot_" matches literally.
      if (actionFilter) q = q.like("action", `${actionFilter.replace(/_/g, "\\_")}%`);
      if (outcome !== ALL) q = q.eq("outcome", outcome);
      if (beforeId !== null) q = q.lt("id", beforeId);
      const { data: rows, error: err } = await q;
      if (err) throw err;
      return rows ?? [];
    },
  });

  // Resolve actor ids to e-mail addresses already visible to this admin (profiles RLS).
  const actorIds = [...new Set((data ?? []).map((r) => r.actor_id).filter((x): x is string => !!x))];
  const { data: actors } = useQuery({
    queryKey: ["audit-actors", actorIds.join(",")],
    enabled: actorIds.length > 0,
    queryFn: async () => {
      const { data: rows, error: err } = await supabase.from("profiles").select("user_id, email").in("user_id", actorIds);
      if (err) throw err;
      return new Map((rows ?? []).map((r) => [r.user_id, r.email ?? r.user_id]));
    },
  });

  const verify = async () => {
    setVerifying(true);
    const { data: res, error: err } = await supabase.rpc("verify_audit_chain", {});
    setVerifying(false);
    if (err) return toast.error(err.message);
    if (!res || res.length === 0) toast.success("Audit chain intact for the stored rows");
    else toast.error(`Chain broken at id ${res[0].broken_id}: ${res[0].reason}`);
  };

  const exportCsv = async () => {
    const rows = data ?? [];
    if (rows.length === 0) return toast.info("Nothing to export");
    setExporting(true);
    try {
      const { error: auditErr } = await supabase.rpc("log_audit_event", {
        _action: "audit.export", _target_type: "audit_events",
        _details: { rows: rows.length, action_prefix: actionFilter || null, outcome: outcome === ALL ? null : outcome },
      });
      if (auditErr) throw new Error(`Export not recorded: ${auditErr.message}`);
      downloadText(`audit-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(
        ["id", "occurred_at_utc", "actor", "actor_kind", "action", "target_type", "target_id", "outcome", "purpose", "details"],
        rows.map((r) => [
          r.id, r.occurred_at, r.actor_id ? actors?.get(r.actor_id) ?? r.actor_id : r.actor_kind, r.actor_kind, r.action,
          r.target_type ?? "", r.target_id ?? "", r.outcome, r.purpose ?? "", JSON.stringify(r.details),
        ]),
      ));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(false);
    }
  };

  const rows = data ?? [];
  return (
    <AppLayout title="Audit Log" subtitle="Append-only record of sensitive actions">
      <div className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">Append-only, hash-chained record of sensitive actions. Times in {tz}.</p>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void verify()} disabled={verifying}>
              {verifying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />} Verify chain
            </Button>
            <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting || rows.length === 0}>
              <Download className="mr-2 h-4 w-4" /> Export page (audited)
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input className="w-64" placeholder="Action prefix, e.g. evidence." value={action}
            onChange={(e) => { setAction(e.target.value); setBeforeId(null); setPages([]); }} />
          <Select value={outcome} onValueChange={(v) => { setOutcome(v); setBeforeId(null); setPages([]); }}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All outcomes</SelectItem>
              {OUTCOMES.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {!validAction && <p className="text-sm text-destructive">Action filter: lowercase letters, digits, "_" and "." only.</p>}
        {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Time</TableHead><TableHead>Actor</TableHead><TableHead>Action</TableHead>
              <TableHead>Target</TableHead><TableHead>Outcome</TableHead><TableHead>Purpose</TableHead><TableHead>Details</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {isLoading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
              {!isLoading && rows.length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">No audit events.</TableCell></TableRow>}
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{formatInZone(r.occurred_at, tz)}</TableCell>
                  <TableCell className="text-xs">{r.actor_id ? actors?.get(r.actor_id) ?? r.actor_id.slice(0, 8) : r.actor_kind}</TableCell>
                  <TableCell className="font-mono text-xs">{r.action}</TableCell>
                  <TableCell className="text-xs">{r.target_type ?? "—"}{r.target_id ? ` · ${r.target_id.slice(0, 36)}` : ""}</TableCell>
                  <TableCell><Badge variant={r.outcome === "success" ? "outline" : "destructive"}>{r.outcome}</Badge></TableCell>
                  <TableCell className="max-w-[220px] truncate text-xs" title={r.purpose ?? ""}>{r.purpose ?? "—"}</TableCell>
                  <TableCell className="max-w-[260px] truncate font-mono text-[10px]" title={JSON.stringify(r.details)}>{JSON.stringify(r.details)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <div className="flex justify-between border-t p-3">
            <Button variant="ghost" disabled={pages.length === 0} onClick={() => {
              const prev = [...pages];
              const last = prev.pop();
              setPages(prev);
              setBeforeId(last === undefined || last === -1 ? null : last);
            }}>Newer</Button>
            <Button variant="ghost" disabled={rows.length < PAGE} onClick={() => {
              setPages((p) => [...p, beforeId ?? -1]);
              setBeforeId(rows[rows.length - 1].id);
            }}>Older</Button>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}
