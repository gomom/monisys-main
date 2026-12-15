import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus, Save, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import { browserTimeZone, formatInZone, isValidTimeZone, toLocalInputValue } from "@/lib/time-zone";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";
import { formatBytes } from "@/lib/operations";

type ShotPolicy = Database["public"]["Tables"]["screenshot_policies"]["Row"];
type Pause = Database["public"]["Tables"]["monitoring_pauses"]["Row"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
// Defaults and limits match retention_default_days / retention_bounds in the database. System logs
// live at most 90 days (daily partitions are dropped then) and are purged every hour.
const DATA_TYPES: { key: string; label: string; def: number; min: number; max?: number; logs?: boolean }[] = [
  { key: "events", label: "Activity events", def: 180, min: 1 },
  { key: "screenshots", label: "Screenshots (fallback when no screenshot policy sets one)", def: 30, min: 1 },
  { key: "usb_events", label: "USB events", def: 365, min: 1 },
  { key: "alerts", label: "Alerts", def: 365, min: 1 },
  { key: "sessions", label: "Sessions", def: 365, min: 1 },
  { key: "audit_events", label: "Audit log (minimum 365)", def: 730, min: 365 },
  { key: "activity_rollups", label: "Hourly activity summaries (reports)", def: 400, min: 1 },
  { key: "logs_debug", label: "System logs: debug (max 30)", def: 3, min: 1, max: 30, logs: true },
  { key: "logs_info", label: "System logs: info (max 90)", def: 14, min: 1, max: 90, logs: true },
  { key: "logs_warn", label: "System logs: warnings (max 90)", def: 30, min: 1, max: 90, logs: true },
  { key: "logs_error", label: "System logs: errors and critical (7-90)", def: 90, min: 7, max: 90, logs: true },
];

export default function AdminEvidenceGovernance() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  return (
    <AppLayout title="Evidence & Retention" subtitle="Screenshot policies, pauses and retention">
      <div className="space-y-8">
        <div>
          <p className="text-sm text-muted-foreground">
            Screenshot policies and pauses are enforced by the server when data arrives. Retention is applied by the scheduled retention job,
            which deletes stored image files before their records. All changes here are recorded in the audit log.
            These are settings, not legal advice: confirm what your jurisdiction and employee notices allow.
          </p>
        </div>
        {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
          <>
            <ScreenshotPolicies companyId={companyId} />
            <Retention companyId={companyId} />
            <Pauses companyId={companyId} />
          </>
        )}
      </div>
    </AppLayout>
  );
}

function useDevicesAndDepartments() {
  return useQuery({
    queryKey: ["gov-devices-departments"],
    queryFn: async () => {
      const [d, dep] = await Promise.all([
        supabase.from("devices").select("device_id, username").order("device_id").limit(1000),
        supabase.from("departments").select("id, name").order("name"),
      ]);
      if (d.error) throw d.error;
      if (dep.error) throw dep.error;
      return { devices: d.data ?? [], departments: dep.data ?? [] };
    },
  });
}

function ScreenshotPolicies({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const { data: refs } = useDevicesAndDepartments();
  const { data: policies, isLoading, error } = useQuery({
    queryKey: ["screenshot-policies"],
    queryFn: async () => {
      const { data, error: err } = await supabase.from("screenshot_policies").select("*").order("scope_type").order("created_at");
      if (err) throw err;
      return data ?? [];
    },
  });
  const [scopeType, setScopeType] = useState<"company" | "department" | "device">("company");
  const [scopeId, setScopeId] = useState("");
  const [saving, setSaving] = useState(false);

  const add = async () => {
    if (scopeType !== "company" && !scopeId) return toast.error("Choose a department or device");
    setSaving(true);
    const { error: err } = await supabase.from("screenshot_policies").insert({
      company_id: companyId, scope_type: scopeType, scope_id: scopeType === "company" ? null : scopeId, timezone: browserTimeZone(),
    });
    setSaving(false);
    if (err) return toast.error(err.message);
    toast.success("Policy created (enabled, weekdays 08:00-18:00, every 5 min, 30-day retention): adjust below");
    void qc.invalidateQueries({ queryKey: ["screenshot-policies"] });
  };

  const scopeLabel = (p: ShotPolicy) =>
    p.scope_type === "company" ? "Whole company"
      : p.scope_type === "department" ? `Department: ${refs?.departments.find((d) => d.id === p.scope_id)?.name ?? p.scope_id}`
      : `Device: ${p.scope_id}`;

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Screenshot policies</h2>
      <p className="text-xs text-muted-foreground">
        Most specific scope wins (device, then department, then company). Without any policy, screenshots behave as before (allowed, 30-day retention).
        <b> Blur</b> requires the agent to blur before upload; until agents support it, unblurred screenshots are refused under a blur policy.
      </p>
      <div className="flex flex-wrap gap-2">
        <Select value={scopeType} onValueChange={(v) => { setScopeType(v as typeof scopeType); setScopeId(""); }}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="company">Whole company</SelectItem>
            <SelectItem value="department">Department</SelectItem>
            <SelectItem value="device">Device</SelectItem>
          </SelectContent>
        </Select>
        {scopeType !== "company" && (
          <Select value={scopeId} onValueChange={setScopeId}>
            <SelectTrigger className="w-64"><SelectValue placeholder="Choose…" /></SelectTrigger>
            <SelectContent className="max-h-72">
              {scopeType === "department"
                ? (refs?.departments ?? []).map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)
                : (refs?.devices ?? []).map((d) => <SelectItem key={d.device_id} value={d.device_id}>{d.device_id}{d.username ? ` (${d.username})` : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add policy</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
      {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
      <div className="space-y-3">
        {(policies ?? []).map((p) => <PolicyEditor key={`${p.id}-${p.updated_at}`} policy={p} label={scopeLabel(p)}
          onSaved={() => void qc.invalidateQueries({ queryKey: ["screenshot-policies"] })} />)}
      </div>
    </section>
  );
}

function PolicyEditor({ policy, label, onSaved }: { policy: ShotPolicy; label: string; onSaved: () => void }) {
  const [p, setP] = useState(policy);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof ShotPolicy>(k: K, v: ShotPolicy[K]) => setP((x) => ({ ...x, [k]: v }));
  const toggleDay = (d: number) => set("schedule_days", p.schedule_days.includes(d) ? p.schedule_days.filter((x) => x !== d) : [...p.schedule_days, d].sort());

  const save = async () => {
    if (p.schedule_days.length === 0) return toast.error("Choose at least one day");
    if (!(p.schedule_end > p.schedule_start)) return toast.error("Schedule end must be after start");
    if (!isValidTimeZone(p.timezone)) return toast.error("Unknown time zone");
    if (!Number.isInteger(p.interval_seconds) || p.interval_seconds < 60 || p.interval_seconds > 86400) return toast.error("Interval must be 60-86400 seconds");
    if (!Number.isInteger(p.retention_days) || p.retention_days < 1 || p.retention_days > 365) return toast.error("Retention must be 1-365 days");
    setSaving(true);
    const { error } = await supabase.from("screenshot_policies").update({
      enabled: p.enabled, interval_seconds: p.interval_seconds, schedule_days: p.schedule_days,
      schedule_start: p.schedule_start, schedule_end: p.schedule_end, timezone: p.timezone,
      blur_mode: p.blur_mode, retention_days: p.retention_days,
    }).eq("id", p.id);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Policy saved");
    onSaved();
  };
  const remove = async () => {
    const { error } = await supabase.from("screenshot_policies").delete().eq("id", p.id);
    if (error) return toast.error(error.message);
    onSaved();
  };

  return (
    <div className="grid gap-3 rounded-md border p-3 md:grid-cols-12">
      <div className="md:col-span-3">
        <div className="text-sm font-medium">{label}</div>
        <label className="mt-2 flex items-center gap-2 text-xs"><Switch checked={p.enabled} onCheckedChange={(v) => set("enabled", v)} /> Screenshots enabled</label>
      </div>
      <div className="flex flex-wrap items-center gap-1 md:col-span-4">
        {DAYS.map((d, i) => (
          <Button key={d} size="sm" variant={p.schedule_days.includes(i + 1) ? "default" : "outline"} className="h-7 px-2 text-xs" onClick={() => toggleDay(i + 1)}>{d}</Button>
        ))}
        <Input type="time" className="h-8 w-28" value={p.schedule_start.slice(0, 5)} onChange={(e) => set("schedule_start", e.target.value)} />
        <span className="text-xs">to</span>
        <Input type="time" className="h-8 w-28" value={p.schedule_end.slice(0, 5)} onChange={(e) => set("schedule_end", e.target.value)} />
        <Input className="h-8 w-40" value={p.timezone} onChange={(e) => set("timezone", e.target.value)} aria-label="Time zone" />
      </div>
      <label className="text-xs md:col-span-1">Every (s)
        <Input className="h-8" inputMode="numeric" value={p.interval_seconds} onChange={(e) => set("interval_seconds", Number(e.target.value))} />
      </label>
      <label className="text-xs md:col-span-1">Keep (days)
        <Input className="h-8" inputMode="numeric" value={p.retention_days} onChange={(e) => set("retention_days", Number(e.target.value))} />
      </label>
      <div className="text-xs md:col-span-1">Blur
        <Select value={p.blur_mode} onValueChange={(v) => set("blur_mode", v)}>
          <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="none">None</SelectItem><SelectItem value="blur">Blur</SelectItem></SelectContent>
        </Select>
      </div>
      <div className="flex items-end gap-1 md:col-span-2">
        <Button size="sm" onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save</Button>
        <Button size="sm" variant="ghost" onClick={() => void remove()} aria-label="Delete policy"><Trash2 className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}

function Retention({ companyId }: { companyId: string }) {
  const { confirm, dialog } = useConfirmChange();
  const qc = useQueryClient();
  const { data: rows, error } = useQuery({
    queryKey: ["retention-policies"],
    queryFn: async () => {
      const { data, error: err } = await supabase.from("retention_policies").select("data_type, retention_days");
      if (err) throw err;
      return data ?? [];
    },
  });
  const current = useMemo(() => new Map((rows ?? []).map((r) => [r.data_type, r.retention_days])), [rows]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const upserts: Database["public"]["Tables"]["retention_policies"]["Insert"][] = [];
    for (const t of DATA_TYPES) {
      const raw = edits[t.key];
      if (raw === undefined || raw === "") continue;
      const n = Number(raw);
      const max = t.max ?? 3650;
      if (!Number.isInteger(n) || n < t.min || n > max) return toast.error(`${t.label}: ${t.min}-${max} days`);
      upserts.push({ company_id: companyId, data_type: t.key, retention_days: n });
    }
    if (upserts.length === 0) return toast.info("Nothing to save");
    setSaving(true);
    // A shorter period deletes data at the next retention run: show how much, and ask why.
    const shorter: string[] = [];
    for (const u of upserts) {
      const { data: pv, error: pvErr } = await supabase.rpc("retention_change_preview", { _data_type: u.data_type, _days: u.retention_days });
      if (pvErr) { setSaving(false); return toast.error(pvErr.message); }
      const v = pv as { shorter: boolean; current_days: number; rows: number; bytes: number | null };
      if (v.shorter) {
        const type = DATA_TYPES.find((t) => t.key === u.data_type);
        const label = type?.label ?? u.data_type;
        const when = type?.logs ? "within the hour" : "at the next nightly run";
        shorter.push(`${label}: ${v.current_days} → ${u.retention_days} days. ${v.rows.toLocaleString("en-US")} ${u.data_type === "screenshots" ? "screenshots" : type?.logs ? "log entries" : "records"}${v.bytes ? ` (${formatBytes(v.bytes)})` : ""} older than that are deleted ${when}.`);
      }
    }
    let q = supabase.from("retention_policies").upsert(upserts, { onConflict: "company_id,data_type" });
    if (shorter.length) {
      const reason = await confirm({
        title: "Shorten retention?", actionLabel: "Shorten and delete", destructive: true,
        consequences: [...shorter, "Deleted data cannot be recovered, except from a database backup."],
      });
      if (reason === null) { setSaving(false); return; }
      q = withReason(q, reason);
    }
    const { error: err } = await q;
    setSaving(false);
    if (err) return toast.error(err.message);
    setEdits({});
    toast.success("Retention saved; the next retention run applies it");
    void qc.invalidateQueries({ queryKey: ["retention-policies"] });
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      {dialog}
      <h2 className="font-semibold">Retention</h2>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
      {[false, true].map((logs) => (
        <div key={String(logs)} className="space-y-2">
          {logs ? (
            <p className="pt-1 text-xs text-muted-foreground">
              System logs (System Status → Logs) for this company. Entries without a company use the defaults.
            </p>
          ) : null}
          <div className="grid gap-2 md:grid-cols-3">
            {DATA_TYPES.filter((t) => !!t.logs === logs).map((t) => (
              <label key={t.key} className="text-xs text-muted-foreground">{t.label}
                <Input inputMode="numeric" aria-label={t.label} placeholder={`${current.get(t.key) ?? t.def} days${current.has(t.key) ? "" : " (default)"}`}
                  value={edits[t.key] ?? ""} onChange={(e) => setEdits((x) => ({ ...x, [t.key]: e.target.value }))} />
              </label>
            ))}
          </div>
        </div>
      ))}
      <Button onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} Save retention</Button>
    </section>
  );
}

function Pauses({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const { roles, user } = useAuth();
  const isAdmin = roles.includes("admin");
  const { data: refs } = useDevicesAndDepartments();
  const tz = browserTimeZone();
  const { data: pauses, error } = useQuery({
    queryKey: ["monitoring-pauses"],
    queryFn: async () => {
      const { data, error: err } = await supabase.from("monitoring_pauses").select("*").order("created_at", { ascending: false }).limit(200);
      if (err) throw err;
      return data ?? [];
    },
  });
  const [deviceId, setDeviceId] = useState("");
  const [reason, setReason] = useState("");
  const [start, setStart] = useState(toLocalInputValue(new Date()));
  const [end, setEnd] = useState(toLocalInputValue(new Date(Date.now() + 3600 * 1000)));
  const [saving, setSaving] = useState(false);

  const request = async () => {
    const s = new Date(start), e = new Date(end);
    if (!deviceId) return toast.error("Choose a device");
    if (reason.trim().length < 3 || reason.length > 500) return toast.error("Reason must be 3-500 characters");
    if (isNaN(s.getTime()) || isNaN(e.getTime()) || e <= s) return toast.error("End must be after start");
    if (e.getTime() - s.getTime() > 7 * 86400 * 1000) return toast.error("A pause can last at most 7 days");
    setSaving(true);
    const { error: err } = await supabase.from("monitoring_pauses").insert({
      company_id: companyId, device_id: deviceId, reason: reason.trim(), starts_at: s.toISOString(), ends_at: e.toISOString(),
    });
    setSaving(false);
    if (err) return toast.error(err.message);
    setReason("");
    toast.success("Pause requested; another admin must approve it");
    void qc.invalidateQueries({ queryKey: ["monitoring-pauses"] });
  };
  const decide = async (p: Pause, status: "approved" | "denied" | "cancelled") => {
    const { error: err } = await supabase.from("monitoring_pauses").update({ status }).eq("id", p.id);
    if (err) return toast.error(err.message);
    void qc.invalidateQueries({ queryKey: ["monitoring-pauses"] });
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Monitoring pauses</h2>
      <p className="text-xs text-muted-foreground">
        During an approved pause the server discards screenshots and app, web, search and file activity for that device.
        Security events (USB, installs, heartbeats, sessions) are still recorded. A requester cannot approve their own request.
        Times in {tz}.
      </p>
      <div className="grid gap-2 md:grid-cols-6">
        <Select value={deviceId} onValueChange={setDeviceId}>
          <SelectTrigger><SelectValue placeholder="Device" /></SelectTrigger>
          <SelectContent className="max-h-72">{(refs?.devices ?? []).map((d) => <SelectItem key={d.device_id} value={d.device_id}>{d.device_id}</SelectItem>)}</SelectContent>
        </Select>
        <Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
        <Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        <Input className="md:col-span-2" placeholder="Reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button onClick={() => void request()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Request</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Device</TableHead><TableHead>From</TableHead><TableHead>To</TableHead><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {(pauses ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">No pauses.</TableCell></TableRow>}
          {(pauses ?? []).map((p) => (
            <TableRow key={p.id}>
              <TableCell className="font-mono text-xs">{p.device_id}</TableCell>
              <TableCell className="text-xs">{formatInZone(p.starts_at, tz)}</TableCell>
              <TableCell className="text-xs">{formatInZone(p.ends_at, tz)}</TableCell>
              <TableCell className="max-w-[260px] truncate text-xs" title={p.reason}>{p.reason}</TableCell>
              <TableCell><Badge variant="outline">{p.status}</Badge></TableCell>
              <TableCell className="space-x-1 whitespace-nowrap">
                {isAdmin && p.status === "requested" && p.requested_by !== user?.id && (
                  <>
                    <Button size="sm" variant="outline" onClick={() => void decide(p, "approved")}><Check className="h-3 w-3" /> Approve</Button>
                    <Button size="sm" variant="ghost" onClick={() => void decide(p, "denied")}><X className="h-3 w-3" /> Deny</Button>
                  </>
                )}
                {isAdmin && p.status === "approved" && new Date(p.ends_at) > new Date() && (
                  <Button size="sm" variant="ghost" onClick={() => void decide(p, "cancelled")}>Cancel</Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
