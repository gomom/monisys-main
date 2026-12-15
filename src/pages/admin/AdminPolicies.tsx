import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FlaskConical, History, Loader2, Plus, Save } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database, Json } from "@/integrations/supabase/types";
import { browserTimeZone, formatInZone, toLocalInputValue } from "@/lib/time-zone";
// Same validation as the server and the database (single source of truth).
import { DESTINATIONS, enforceabilityError, validateConditions, type PolicyConditions } from "../../../supabase/functions/_shared/policy";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";

type Policy = Database["public"]["Tables"]["dlp_policies"]["Row"];
const ACTIONS = ["monitor", "notify", "warn", "block", "quarantine"] as const;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
const SCOPES = ["company", "department", "device", "user"] as const;
const ANY = "__any__";

interface Form {
  id: string | null;
  version: number;
  name: string;
  description: string;
  enabled: boolean;
  scope_type: (typeof SCOPES)[number];
  scope_ids: string;
  priority: string;
  action: (typeof ACTIONS)[number];
  severity: (typeof SEVERITIES)[number];
  effective_from: string;
  effective_to: string;
  apps: string; domains: string; file_types: string; event_types: string; data_classes: string;
  destinations: string[];
  removable: string; // ANY | "true" | "false"
}

const EMPTY: Form = {
  id: null, version: 0, name: "", description: "", enabled: true, scope_type: "company", scope_ids: "", priority: "100",
  action: "monitor", severity: "medium", effective_from: "", effective_to: "",
  apps: "", domains: "", file_types: "", event_types: "", data_classes: "", destinations: [], removable: ANY,
};

const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

function toForm(p: Policy): Form {
  const c = (p.conditions ?? {}) as PolicyConditions;
  const local = (iso: string | null) => (iso ? toLocalInputValue(new Date(iso)) : "");
  return {
    id: p.id, version: p.version, name: p.name, description: p.description ?? "", enabled: p.enabled,
    scope_type: p.scope_type as Form["scope_type"], scope_ids: p.scope_ids.join(", "), priority: String(p.priority),
    action: p.action as Form["action"], severity: p.severity as Form["severity"],
    effective_from: local(p.effective_from), effective_to: local(p.effective_to),
    apps: (c.apps ?? []).join(", "), domains: (c.domains ?? []).join(", "), file_types: (c.file_types ?? []).join(", "),
    event_types: (c.event_types ?? []).join(", "), data_classes: (c.data_classes ?? []).join(", "),
    destinations: c.destinations ?? [], removable: c.removable_media === undefined ? ANY : String(c.removable_media),
  };
}

/** Build and validate the row; returns an error message instead of throwing. */
function buildRow(f: Form): { ok: true; conditions: PolicyConditions; row: Omit<Database["public"]["Tables"]["dlp_policies"]["Insert"], "company_id"> } | { ok: false; error: string } {
  if (!f.name.trim() || f.name.trim().length > 120) return { ok: false, error: "Name must be 1-120 characters" };
  if (f.description.length > 1000) return { ok: false, error: "Description must be at most 1000 characters" };
  const priority = Number(f.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > 10000) return { ok: false, error: "Priority must be 0-10000" };
  const raw: Record<string, unknown> = {};
  for (const k of ["apps", "domains", "file_types", "event_types", "data_classes"] as const) {
    const v = list(f[k]);
    if (v.length) raw[k] = v;
  }
  if (f.destinations.length) raw.destinations = f.destinations;
  if (f.removable !== ANY) raw.removable_media = f.removable === "true";
  const cond = validateConditions(raw);
  if (!cond.ok) return { ok: false, error: cond.error };
  const enf = enforceabilityError(f.action, cond.value);
  if (enf) return { ok: false, error: enf };
  const scopeIds = f.scope_type === "company" ? [] : list(f.scope_ids);
  if (f.scope_type !== "company" && scopeIds.length === 0) return { ok: false, error: "Enter at least one scope id" };
  const from = f.effective_from ? new Date(f.effective_from) : null;
  const to = f.effective_to ? new Date(f.effective_to) : null;
  if ((from && isNaN(from.getTime())) || (to && isNaN(to.getTime()))) return { ok: false, error: "Invalid effective date" };
  if (from && to && to <= from) return { ok: false, error: "Effective end must be after start" };
  return {
    ok: true,
    conditions: cond.value,
    row: {
      name: f.name.trim(), description: f.description.trim() || null, enabled: f.enabled, scope_type: f.scope_type,
      scope_ids: scopeIds, priority, conditions: cond.value as unknown as Json, action: f.action, severity: f.severity,
      effective_from: from ? from.toISOString() : null, effective_to: to ? to.toISOString() : null,
    },
  };
}

export default function AdminPolicies() {
  const { profile, roles, user } = useAuth();
  const isAdmin = roles.includes("admin");
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();
  const tz = browserTimeZone();
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [sim, setSim] = useState<{ scanned: number; matched: number; truncated: boolean; by_event_type: Record<string, number> } | null>(null);
  const [simulating, setSimulating] = useState(false);
  const [historyFor, setHistoryFor] = useState<string | null>(null);

  const { data: policies, isLoading, error } = useQuery({
    queryKey: ["dlp-policies"],
    queryFn: async () => {
      const { data, error: err } = await supabase.from("dlp_policies").select("*").order("priority").order("created_at");
      if (err) throw err;
      return data ?? [];
    },
  });
  const { data: history } = useQuery({
    queryKey: ["dlp-policy-history", historyFor],
    enabled: !!historyFor,
    queryFn: async () => {
      const { data, error: err } = await supabase.from("dlp_policy_history")
        .select("id, version, change_type, changed_by, changed_at").eq("policy_id", historyFor!).order("id", { ascending: false }).limit(100);
      if (err) throw err;
      return data ?? [];
    },
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["dlp-policies"] });

  const save = async () => {
    if (!form || !companyId) return;
    const built = buildRow(form);
    if (!built.ok) return toast.error(built.error);
    setSaving(true);
    const res = form.id
      ? await supabase.from("dlp_policies").update(built.row).eq("id", form.id).select("*").single()
      : await supabase.from("dlp_policies").insert({ ...built.row, company_id: companyId, status: "draft" }).select("*").single();
    setSaving(false);
    if (res.error) return toast.error(res.error.message);
    toast.success(res.data.status === "pending_approval" ? "Saved; high-impact changes need approval by another admin" : "Saved");
    setForm(toForm(res.data));
    refresh();
  };

  const { confirm, dialog } = useConfirmChange();
  const approve = async (p: Policy) => {
    const reason = await confirm({
      title: `Approve and publish "${p.name}"?`, actionLabel: "Approve and publish", destructive: p.action === "block" || p.action === "quarantine",
      consequences: [
        `Agents start to ${p.action} matching activity with their next signed policy bundle.`,
        p.action === "block" || p.action === "quarantine" ? "People may be stopped mid-task; make sure they know about this policy." : "No one is blocked; matches are recorded.",
      ],
    });
    if (reason === null) return;
    const { error: err } = await withReason(supabase.rpc("approve_dlp_policy", { _policy_id: p.id, _expected_version: p.version }), reason);
    if (err) return toast.error(err.message);
    toast.success("Policy active; agents receive it with their next signed bundle");
    refresh();
  };
  const retire = async (p: Policy) => {
    const reason = await confirm({
      title: `Retire "${p.name}"?`, actionLabel: "Retire policy", destructive: true,
      consequences: ["Agents stop enforcing it with their next signed policy bundle.", "Its versions and approvals stay in the audit log."],
    });
    if (reason === null) return;
    const { error: err } = await withReason(supabase.from("dlp_policies").update({ status: "retired" }).eq("id", p.id), reason);
    if (err) return toast.error(err.message);
    refresh();
  };

  const simulate = async () => {
    if (!form) return;
    const built = buildRow(form);
    if (!built.ok) return toast.error(built.error);
    setSimulating(true);
    setSim(null);
    const to = new Date();
    const from = new Date(to.getTime() - 7 * 86400 * 1000);
    const { data, error: err } = await supabase.functions.invoke("policy-simulate", {
      body: {
        policy: { conditions: built.conditions, action: form.action, scope_type: form.scope_type, scope_ids: built.row.scope_ids, severity: form.severity },
        from: from.toISOString(), to: to.toISOString(), max_events: 10000,
      },
    });
    setSimulating(false);
    if (err) return toast.error(err.message || "Simulation failed");
    const d = data as { scanned?: number; matched?: number; truncated?: boolean; by_event_type?: Record<string, number> } | null;
    setSim({ scanned: d?.scanned ?? 0, matched: d?.matched ?? 0, truncated: !!d?.truncated, by_event_type: d?.by_event_type ?? {} });
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <AppLayout title="DLP Policies" subtitle="Versioned, signed policies with approval and simulation">
      {dialog}
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="max-w-3xl text-sm text-muted-foreground">
              Active policies are compiled into a signed bundle per device. <b>Block</b> is offered only for removable media and <b>quarantine</b> only for
              files written to removable media, because that is what agents can enforce; other rules monitor, notify or warn.
              Block/quarantine policies need approval by a second admin. Simulate before enabling.
            </p>
          </div>
          {isAdmin && <Button onClick={() => { setForm({ ...EMPTY }); setSim(null); }}><Plus className="mr-2 h-4 w-4" /> New policy</Button>}
        </div>

        {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
        <div className="rounded-lg border bg-card">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Priority</TableHead><TableHead>Name</TableHead><TableHead>Action</TableHead><TableHead>Severity</TableHead>
              <TableHead>Scope</TableHead><TableHead>Status</TableHead><TableHead>Version</TableHead><TableHead />
            </TableRow></TableHeader>
            <TableBody>
              {isLoading && <TableRow><TableCell colSpan={8}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
              {!isLoading && (policies ?? []).length === 0 && <TableRow><TableCell colSpan={8} className="text-sm text-muted-foreground">No policies yet.</TableCell></TableRow>}
              {(policies ?? []).map((p) => (
                <TableRow key={p.id}>
                  <TableCell>{p.priority}</TableCell>
                  <TableCell><button className="text-left font-medium hover:underline" onClick={() => { setForm(toForm(p)); setSim(null); }}>{p.name}</button></TableCell>
                  <TableCell><Badge variant={p.action === "block" || p.action === "quarantine" ? "destructive" : "outline"}>{p.action}</Badge></TableCell>
                  <TableCell>{p.severity}</TableCell>
                  <TableCell className="text-xs">{p.scope_type}{p.scope_ids.length ? ` (${p.scope_ids.length})` : ""}</TableCell>
                  <TableCell><Badge variant="outline">{p.enabled ? p.status : `${p.status} · disabled`}</Badge></TableCell>
                  <TableCell>v{p.version}</TableCell>
                  <TableCell className="space-x-1 whitespace-nowrap">
                    {isAdmin && (p.status === "draft" || p.status === "pending_approval") && (
                      <Button size="sm" variant="outline" disabled={(p.action === "block" || p.action === "quarantine") && p.updated_by === user?.id}
                        title={(p.action === "block" || p.action === "quarantine") && p.updated_by === user?.id ? "Another admin must approve your change" : undefined}
                        onClick={() => void approve(p)}>
                        <CheckCircle2 className="mr-1 h-3 w-3" /> {p.status === "pending_approval" ? "Approve" : "Activate"}
                      </Button>
                    )}
                    {isAdmin && p.status === "active" && <Button size="sm" variant="ghost" onClick={() => void retire(p)}>Retire</Button>}
                    <Button size="sm" variant="ghost" onClick={() => setHistoryFor(historyFor === p.id ? null : p.id)}><History className="h-3 w-3" /></Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {historyFor && (
          <div className="rounded-lg border bg-card p-4">
            <h2 className="mb-2 font-semibold">Change history</h2>
            <Table>
              <TableHeader><TableRow><TableHead>When ({tz})</TableHead><TableHead>Change</TableHead><TableHead>Version</TableHead></TableRow></TableHeader>
              <TableBody>
                {(history ?? []).map((h) => (
                  <TableRow key={h.id}><TableCell className="font-mono text-xs">{formatInZone(h.changed_at, tz)}</TableCell><TableCell>{h.change_type}</TableCell><TableCell>v{h.version}</TableCell></TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {form && (
          <div className="space-y-4 rounded-lg border bg-card p-4">
            <h2 className="font-semibold">{form.id ? `Edit policy (v${form.version})` : "New policy"}</h2>
            <div className="grid gap-3 md:grid-cols-4">
              <label className="text-xs text-muted-foreground md:col-span-2">Name<Input value={form.name} maxLength={120} onChange={(e) => set("name", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">Priority (lower wins)<Input value={form.priority} inputMode="numeric" onChange={(e) => set("priority", e.target.value)} disabled={!isAdmin} /></label>
              <label className="flex items-end gap-2 text-xs text-muted-foreground"><Switch checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} disabled={!isAdmin} /> Enabled</label>
              <label className="text-xs text-muted-foreground md:col-span-4">Description<Textarea value={form.description} maxLength={1000} onChange={(e) => set("description", e.target.value)} disabled={!isAdmin} /></label>
              <Pick label="Action" value={form.action} options={ACTIONS} onChange={(v) => set("action", v as Form["action"])} disabled={!isAdmin} />
              <Pick label="Severity" value={form.severity} options={SEVERITIES} onChange={(v) => set("severity", v as Form["severity"])} disabled={!isAdmin} />
              <Pick label="Scope" value={form.scope_type} options={SCOPES} onChange={(v) => set("scope_type", v as Form["scope_type"])} disabled={!isAdmin} />
              <label className="text-xs text-muted-foreground">Scope ids (comma separated: department ids, device ids or usernames)
                <Input value={form.scope_ids} disabled={!isAdmin || form.scope_type === "company"} onChange={(e) => set("scope_ids", e.target.value)} /></label>
              <label className="text-xs text-muted-foreground">Effective from (optional, {tz})<Input type="datetime-local" value={form.effective_from} onChange={(e) => set("effective_from", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">Effective to (optional)<Input type="datetime-local" value={form.effective_to} onChange={(e) => set("effective_to", e.target.value)} disabled={!isAdmin} /></label>
            </div>
            <h3 className="text-sm font-semibold">Conditions (all filled-in conditions must match; each list matches any value)</h3>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="text-xs text-muted-foreground">Apps (name or part of it)<Input value={form.apps} onChange={(e) => set("apps", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">Domains (matches subdomains)<Input value={form.domains} onChange={(e) => set("domains", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">File types (extensions until content inspection exists)<Input value={form.file_types} onChange={(e) => set("file_types", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">Event types (e.g. file, usb, web_activity)<Input value={form.event_types} onChange={(e) => set("event_types", e.target.value)} disabled={!isAdmin} /></label>
              <label className="text-xs text-muted-foreground">Data classes (from classifiers, e.g. pci_card)<Input value={form.data_classes} onChange={(e) => set("data_classes", e.target.value)} disabled={!isAdmin} /></label>
              <Pick label="Removable media" value={form.removable} options={[ANY, "true", "false"]} labels={{ [ANY]: "Any", true: "Yes", false: "No" }}
                onChange={(v) => set("removable", v)} disabled={!isAdmin} />
              <div className="text-xs text-muted-foreground md:col-span-3">Destinations
                <div className="mt-1 flex flex-wrap gap-1">
                  {DESTINATIONS.map((d) => (
                    <Button key={d} size="sm" type="button" disabled={!isAdmin} variant={form.destinations.includes(d) ? "default" : "outline"} className="h-7 text-xs"
                      onClick={() => set("destinations", form.destinations.includes(d) ? form.destinations.filter((x) => x !== d) : [...form.destinations, d])}>{d}</Button>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {isAdmin && <Button onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />} Save as {form.id ? "new version" : "draft"}</Button>}
              <Button variant="outline" onClick={() => void simulate()} disabled={simulating}>
                {simulating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-2 h-4 w-4" />} Simulate on last 7 days (audited)
              </Button>
              <Button variant="ghost" onClick={() => { setForm(null); setSim(null); }}>Close</Button>
            </div>
            {sim && (
              <div className="rounded-md border bg-muted/30 p-3 text-sm">
                Would match <b>{sim.matched}</b> of {sim.scanned} stored events{sim.truncated ? " (scan limit reached)" : ""}.
                {Object.keys(sim.by_event_type).length > 0 && (
                  <span className="ml-2 text-muted-foreground">{Object.entries(sim.by_event_type).map(([k, v]) => `${k}: ${v}`).join(", ")}</span>
                )}
                <p className="mt-1 text-xs text-muted-foreground">Simulation uses what agents already reported; it does not show what agents would block.</p>
              </div>
            )}
          </div>
        )}
      </div>
    </AppLayout>
  );
}

function Pick({ label, value, options, onChange, disabled, labels }: {
  label: string; value: string; options: readonly string[]; onChange: (v: string) => void; disabled?: boolean; labels?: Record<string, string>;
}) {
  return (
    <div className="text-xs text-muted-foreground">{label}
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>{options.map((o) => <SelectItem key={o} value={o}>{labels?.[o] ?? o}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}
