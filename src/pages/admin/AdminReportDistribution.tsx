import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, Loader2, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useCompanyPrefs } from "@/hooks/useCompanyPrefs";
import type { Database } from "@/integrations/supabase/types";
import { parseRecipients } from "@/lib/eventRules";
import { FREQUENCIES, type Frequency, hourLabel, REPORT_TYPES, type ReportType, reportTypeLabel, scheduleShort, scheduleSummary } from "@/lib/operations";
import { buildDepartmentTree } from "@/lib/org";
import { formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";

type Schedule = Database["public"]["Tables"]["report_schedules"]["Row"];
type Run = Database["public"]["Tables"]["report_runs"]["Row"];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");
const ALL = "__all__";

type Draft = {
  id: string | null; name: string; reportType: ReportType; frequency: Frequency; sendHour: number;
  departmentId: string | null; recipients: string; enabled: boolean;
};

export default function AdminReportDistribution() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const prefs = useCompanyPrefs();
  const tz = prefs.data?.timezone ?? "UTC";
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const q = useQuery({
    queryKey: ["rd-schedules", companyId], enabled: !!companyId,
    queryFn: async () => {
      const [s, d] = await Promise.all([
        supabase.from("report_schedules").select("*").eq("company_id", companyId as string).order("name"),
        supabase.from("departments").select("id, name, parent_id").eq("company_id", companyId as string).order("name"),
      ]);
      if (s.error) throw s.error;
      if (d.error) throw d.error;
      return { schedules: (s.data ?? []) as Schedule[], departments: d.data ?? [] };
    },
  });
  const runsQ = useQuery({
    queryKey: ["rd-runs", companyId], enabled: !!companyId, refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("report_runs").select("*").eq("company_id", companyId as string)
        .order("id", { ascending: false }).limit(100);
      if (error) throw error;
      return (data ?? []) as Run[];
    },
  });
  const statusQ = useQuery({
    queryKey: ["er-notify-status"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("notify-status", { method: "GET" });
      if (error) throw error;
      return data as { smtp: { configured: boolean; from: string | null; problem: string | null } };
    },
  });
  const refresh = () => { for (const k of ["rd-schedules", "rd-runs"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const tree = useMemo(() => buildDepartmentTree(q.data?.departments ?? []), [q.data]);
  const deptName = (id: string | null) => (id ? q.data?.departments.find((d) => d.id === id)?.name ?? "—" : "All departments");
  const scheduleName = (id: string) => q.data?.schedules.find((s) => s.id === id)?.name ?? "—";
  const lastRun = (id: string) => (runsQ.data ?? []).find((r) => r.schedule_id === id);

  const open = (s?: Schedule) => setDraft(s
    ? { id: s.id, name: s.name, reportType: s.report_type, frequency: s.frequency, sendHour: s.send_hour, departmentId: s.department_id, recipients: s.recipients.join(", "), enabled: s.enabled }
    : { id: null, name: "", reportType: "workforce", frequency: "weekly", sendHour: 7, departmentId: null, recipients: "", enabled: true });

  const save = async () => {
    if (!draft || !companyId || saving) return;
    const name = draft.name.trim();
    if (name.length < 1 || name.length > 100) return toast.error("Name must be 1-100 characters");
    const parsed = parseRecipients(draft.recipients);
    if ("error" in parsed) return toast.error(parsed.error);
    if (parsed.emails.length === 0) return toast.error("Add at least one recipient");
    const row = {
      name, report_type: draft.reportType, frequency: draft.frequency, send_hour: draft.sendHour,
      department_id: draft.departmentId, recipients: parsed.emails, enabled: draft.enabled,
    };
    setSaving(true);
    try {
      const { error } = draft.id
        ? await supabase.from("report_schedules").update(row).eq("id", draft.id)
        : await supabase.from("report_schedules").insert({ ...row, company_id: companyId });
      if (error) throw error;
      toast.success(draft.id ? "Schedule saved" : "Schedule created");
      setDraft(null);
      refresh();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (s: Schedule, enabled: boolean) => {
    const { error } = await supabase.from("report_schedules").update({ enabled }).eq("id", s.id);
    if (error) toast.error(error.message); else refresh();
  };
  const remove = async (s: Schedule) => {
    if (!window.confirm(`Delete "${s.name}"? Its send history is removed too.`)) return;
    const { error } = await supabase.from("report_schedules").delete().eq("id", s.id);
    if (error) toast.error(error.message); else refresh();
  };
  const sendNow = async (s: Schedule) => {
    const { error } = await supabase.rpc("send_report_now", { _schedule_id: s.id });
    if (error) return toast.error(error.message);
    toast.success("Queued; it is sent within a minute (see Send history)");
    refresh();
  };

  const smtp = statusQ.data?.smtp;
  return (
    <AppLayout title="Report Distribution" subtitle="Send workforce, attendance and events reports by email on a schedule">
      {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
        <div className="space-y-4">
          <div className={cn("rounded border p-2 text-xs", smtp?.configured ? "border-success/30 bg-success/5" : "border-warning/30 bg-warning/5")}>
            {statusQ.isLoading ? "Checking email settings…" : statusQ.error ? `Email status unavailable: ${errMsg(statusQ.error)}`
              : smtp?.configured ? <>Email is configured; reports are sent from <b>{smtp.from}</b>.</>
              : <>Email is not configured on the server ({smtp?.problem}). Reports are queued but fail after retries until SMTP is set in the deployment's .env.</>}
          </div>

          <section className="space-y-3 rounded-lg border bg-card p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-semibold">Schedules</h2>
                <p className="text-xs text-muted-foreground">
                  Each report is a CSV attachment (UTF-8, opens in Excel) covering the last complete day, week or month in {tz}; at most 5,000 rows.
                  Reports are company-wide or limited to one department and its sub-departments.
                </p>
              </div>
              <Button onClick={() => open()}><Plus className="h-4 w-4" /> New schedule</Button>
            </div>
            {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
            <Table>
              <TableHeader><TableRow>
                <TableHead>Name</TableHead><TableHead>Report</TableHead><TableHead>When ({tz})</TableHead><TableHead>Scope</TableHead>
                <TableHead>Recipients</TableHead><TableHead>Last send</TableHead><TableHead>On</TableHead><TableHead />
              </TableRow></TableHeader>
              <TableBody>
                {q.isLoading && <TableRow><TableCell colSpan={8}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
                {!q.isLoading && (q.data?.schedules ?? []).length === 0 && (
                  <TableRow><TableCell colSpan={8} className="text-sm text-muted-foreground">No schedules yet.</TableCell></TableRow>
                )}
                {(q.data?.schedules ?? []).map((s) => {
                  const r = lastRun(s.id);
                  return (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium"><FileSpreadsheet className="mr-1 inline h-4 w-4" />{s.name}</TableCell>
                      <TableCell>{reportTypeLabel(s.report_type)}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs" title={scheduleSummary(s.frequency, s.send_hour, tz)}>{scheduleShort(s.frequency, s.send_hour)}</TableCell>
                      <TableCell className="text-xs">{deptName(s.department_id)}</TableCell>
                      <TableCell className="max-w-[220px] truncate text-xs" title={s.recipients.join(", ")}>{s.recipients.join(", ")}</TableCell>
                      <TableCell className="text-xs">{r ? <RunStatus run={r} tz={tz} /> : "—"}</TableCell>
                      <TableCell><Switch aria-label={`Enable ${s.name}`} checked={s.enabled} onCheckedChange={(v) => void toggle(s, v)} /></TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <Button size="sm" variant="outline" className="h-7" onClick={() => void sendNow(s)}><Send className="h-3 w-3" /> Send now</Button>
                        <Button size="icon" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => open(s)}><Pencil className="h-4 w-4" /></Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => void remove(s)}><Trash2 className="h-4 w-4" /></Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </section>

          <section className="space-y-3 rounded-lg border bg-card p-4">
            <h2 className="font-semibold">Send history</h2>
            <p className="text-xs text-muted-foreground">Latest 100 sends. Failures are retried after 1, 2, 4, 8 and 16 minutes, then marked failed.</p>
            {runsQ.error ? <p className="text-sm text-destructive">{errMsg(runsQ.error)}</p> : null}
            <Table>
              <TableHeader><TableRow>
                <TableHead>Queued ({tz})</TableHead><TableHead>Schedule</TableHead><TableHead>Period</TableHead><TableHead>Status</TableHead>
                <TableHead>Rows</TableHead><TableHead>Attempts</TableHead><TableHead>Last error</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {(runsQ.data ?? []).length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">Nothing sent yet.</TableCell></TableRow>}
                {(runsQ.data ?? []).map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatInZone(r.created_at, tz).slice(0, 16)}</TableCell>
                    <TableCell>{scheduleName(r.schedule_id)}{r.manual ? <span className="ml-1 text-xs text-muted-foreground">(manual)</span> : null}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-xs">{periodLabel(r)}</TableCell>
                    <TableCell><StatusBadge status={r.status} /></TableCell>
                    <TableCell className="tabular-nums">{r.row_count ?? "—"}{r.truncated ? " (cut)" : ""}</TableCell>
                    <TableCell className="tabular-nums">{r.attempts}</TableCell>
                    <TableCell className="max-w-[320px] truncate text-xs text-muted-foreground" title={r.last_error ?? ""}>{r.last_error ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </div>
      )}

      <Dialog open={!!draft} onOpenChange={(o) => !o && !saving && setDraft(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit schedule" : "New schedule"}</DialogTitle>
            <DialogDescription>{REPORT_TYPES.find((t) => t.value === draft?.reportType)?.description}</DialogDescription>
          </DialogHeader>
          {draft ? (
            <div className="grid gap-3">
              <div className="grid gap-1"><Label htmlFor="rd-name">Name</Label>
                <Input id="rd-name" value={draft.name} maxLength={100} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Weekly attendance for HR" /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1"><Label>Report</Label>
                  <Select value={draft.reportType} onValueChange={(v) => setDraft({ ...draft, reportType: v as ReportType })}>
                    <SelectTrigger aria-label="Report"><SelectValue /></SelectTrigger>
                    <SelectContent>{REPORT_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                  </Select></div>
                <div className="grid gap-1"><Label>Scope</Label>
                  <Select value={draft.departmentId ?? ALL} onValueChange={(v) => setDraft({ ...draft, departmentId: v === ALL ? null : v })}>
                    <SelectTrigger aria-label="Scope"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>All departments</SelectItem>
                      {tree.map((d) => <SelectItem key={d.id} value={d.id}>{" ".repeat(d.depth * 2)}{d.name}</SelectItem>)}
                    </SelectContent>
                  </Select></div>
                <div className="grid gap-1"><Label>Frequency</Label>
                  <Select value={draft.frequency} onValueChange={(v) => setDraft({ ...draft, frequency: v as Frequency })}>
                    <SelectTrigger aria-label="Frequency"><SelectValue /></SelectTrigger>
                    <SelectContent>{FREQUENCIES.map((f) => <SelectItem key={f.value} value={f.value}>{f.label} ({f.period})</SelectItem>)}</SelectContent>
                  </Select></div>
                <div className="grid gap-1"><Label>Send after ({tz})</Label>
                  <Select value={String(draft.sendHour)} onValueChange={(v) => setDraft({ ...draft, sendHour: Number(v) })}>
                    <SelectTrigger aria-label="Send hour"><SelectValue /></SelectTrigger>
                    <SelectContent>{Array.from({ length: 24 }, (_, h) => <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>)}</SelectContent>
                  </Select></div>
              </div>
              <div className="grid gap-1"><Label htmlFor="rd-to">Recipients (up to 20, comma separated)</Label>
                <Textarea id="rd-to" value={draft.recipients} onChange={(e) => setDraft({ ...draft, recipients: e.target.value })} placeholder="hr@example.com, ceo@example.com" /></div>
              <label className="flex items-center gap-2 text-sm"><Switch aria-label="Enabled" checked={draft.enabled} onCheckedChange={(v) => setDraft({ ...draft, enabled: v })} />Enabled</label>
              <p className="text-xs text-muted-foreground">
                Reports contain employee names and work-time figures; send them only to people allowed to see that data. Recipients do not see each other.
              </p>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)} disabled={saving}>Cancel</Button>
            <Button onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}

function periodLabel(r: Run): string {
  const end = new Date(`${r.period_to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  const last = isNaN(end.getTime()) ? r.period_to : end.toISOString().slice(0, 10);
  return last === r.period_from ? r.period_from : `${r.period_from} – ${last}`;
}

function StatusBadge({ status }: { status: Run["status"] }) {
  return <Badge variant="outline" className={cn("text-[10px]", status === "sent" && "text-success", status === "failed" && "text-destructive")}>{status}</Badge>;
}

function RunStatus({ run, tz }: { run: Run; tz: string }) {
  return (
    <span className="whitespace-nowrap">
      <StatusBadge status={run.status} />{" "}
      <span className="text-muted-foreground">{run.sent_at ? formatInZone(run.sent_at, tz).slice(0, 16) : periodLabel(run)}</span>
    </span>
  );
}
