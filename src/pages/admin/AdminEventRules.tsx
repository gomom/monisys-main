import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Loader2, Mail, Pencil, Plus, Send, Trash2, Webhook } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import { buildParams, parseRecipients, RULE_TYPES, ruleSummary, ruleType } from "@/lib/eventRules";
import { buildDepartmentTree } from "@/lib/org";
import { formatInZone } from "@/lib/time-zone";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/clipboard";

type Rule = Database["public"]["Tables"]["event_rules"]["Row"];
type Channel = Database["public"]["Tables"]["notification_channels"]["Row"];
type Target = Database["public"]["Tables"]["event_rule_targets"]["Row"];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Failed to load");
const GROUPS = ["Work schedule", "Productivity", "Apps & websites", "Behaviour"] as const;
const browserTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export default function AdminEventRules() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();
  const refresh = () => { for (const k of ["er-rules", "er-channels", "er-deliveries"]) void qc.invalidateQueries({ queryKey: [k] }); };
  const channelsQ = useQuery({
    queryKey: ["er-channels", companyId], enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("notification_channels")
        .select("id, company_id, name, kind, email_recipients, notify_managers, webhook_url, enabled, created_by, created_at, updated_at")
        .eq("company_id", companyId as string).order("name");
      if (error) throw error;
      return (data ?? []) as Channel[];
    },
  });
  return (
    <AppLayout title="Event Rules & Notifications" subtitle="Turn behaviour patterns into events, and send them by email or webhook">
      {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
        <Tabs defaultValue="rules" className="space-y-4">
          <TabsList>
            <TabsTrigger value="rules">Rules</TabsTrigger>
            <TabsTrigger value="channels">Notification channels</TabsTrigger>
            <TabsTrigger value="log">Delivery log</TabsTrigger>
          </TabsList>
          <TabsContent value="rules"><RulesSection companyId={companyId} channels={channelsQ.data ?? []} onChange={refresh} /></TabsContent>
          <TabsContent value="channels"><ChannelsSection companyId={companyId} channels={channelsQ.data ?? []} loading={channelsQ.isLoading} error={channelsQ.error} onChange={refresh} /></TabsContent>
          <TabsContent value="log"><DeliveryLog companyId={companyId} channels={channelsQ.data ?? []} /></TabsContent>
        </Tabs>
      )}
    </AppLayout>
  );
}

// ---------------------------------------------------------------------------------------------
type Draft = {
  id: string | null; name: string; type: string; values: Record<string, string>; severity: Rule["severity"];
  channelIds: string[]; departments: string[]; employees: string[]; enabled: boolean;
};

function RulesSection({ companyId, channels, onChange }: { companyId: string; channels: Channel[]; onChange: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const q = useQuery({
    queryKey: ["er-rules", companyId],
    queryFn: async () => {
      const [r, t, c, d, e] = await Promise.all([
        supabase.from("event_rules").select("*").eq("company_id", companyId).order("name"),
        supabase.from("event_rule_targets").select("*").eq("company_id", companyId),
        supabase.from("activity_categories").select("key, label").eq("company_id", companyId).order("sort_order"),
        supabase.from("departments").select("id, name, parent_id").eq("company_id", companyId).order("name"),
        supabase.from("employees").select("id, full_name, status").eq("company_id", companyId).order("full_name").limit(5000),
      ]);
      for (const x of [r, t, c, d, e]) if (x.error) throw x.error;
      return { rules: (r.data ?? []) as Rule[], targets: (t.data ?? []) as Target[], categories: c.data ?? [], departments: d.data ?? [], employees: e.data ?? [] };
    },
  });
  const tree = useMemo(() => buildDepartmentTree(q.data?.departments ?? []), [q.data]);
  const targetsOf = (id: string) => (q.data?.targets ?? []).filter((t) => t.rule_id === id);

  const open = (r?: Rule) => {
    if (!r) return setDraft({ id: null, name: "", type: "late_start", values: { min_minutes: "0" }, severity: "warning", channelIds: [], departments: [], employees: [], enabled: true });
    const t = targetsOf(r.id);
    const p = (r.params && typeof r.params === "object" ? r.params : {}) as Record<string, unknown>;
    setDraft({
      id: r.id, name: r.name, type: r.type, values: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, String(v)])),
      severity: r.severity, channelIds: r.channel_ids, enabled: r.enabled,
      departments: t.filter((x) => x.target_type === "department").map((x) => x.target_id),
      employees: t.filter((x) => x.target_type === "employee").map((x) => x.target_id),
    });
  };
  const setType = (type: string) => {
    if (!draft) return;
    const rt = ruleType(type);
    setDraft({ ...draft, type, values: Object.fromEntries(Object.entries(rt?.defaults ?? {}).map(([k, v]) => [k, String(v)])) });
  };
  const save = async () => {
    if (!draft) return;
    const name = draft.name.trim();
    if (name.length < 1 || name.length > 100) return toast.error("Name must be 1-100 characters");
    const built = buildParams(draft.type, draft.values);
    if ("error" in built) return toast.error(built.error);
    setSaving(true);
    try {
      const row = { name, type: draft.type, params: built.params, severity: draft.severity, channel_ids: draft.channelIds, enabled: draft.enabled };
      let id = draft.id;
      if (id) {
        const { error } = await supabase.from("event_rules").update(row).eq("id", id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from("event_rules").insert({ ...row, company_id: companyId }).select("id").single();
        if (error) throw error;
        id = data.id;
      }
      // Replace targets (none = the whole company).
      const del = await supabase.from("event_rule_targets").delete().eq("rule_id", id);
      if (del.error) throw del.error;
      const targets = [
        ...draft.departments.map((t) => ({ company_id: companyId, rule_id: id as string, target_type: "department" as const, target_id: t })),
        ...draft.employees.map((t) => ({ company_id: companyId, rule_id: id as string, target_type: "employee" as const, target_id: t })),
      ];
      if (targets.length) {
        const ins = await supabase.from("event_rule_targets").insert(targets);
        if (ins.error) throw ins.error;
      }
      toast.success(draft.id ? "Rule saved; changed conditions apply from now on" : "Rule created; it is evaluated from now on");
      setDraft(null);
      onChange();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSaving(false);
    }
  };
  const toggle = async (r: Rule, enabled: boolean) => {
    const { error } = await supabase.from("event_rules").update({ enabled }).eq("id", r.id);
    if (error) toast.error(error.message); else onChange();
  };
  const remove = async (r: Rule) => {
    if (!window.confirm(`Delete "${r.name}"? Its events are deleted too.`)) return;
    const { error } = await supabase.from("event_rules").delete().eq("id", r.id);
    if (error) toast.error(error.message); else onChange();
  };
  const rt = draft ? ruleType(draft.type) : undefined;
  const toggleIn = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="font-semibold">Event rules</h2>
          <p className="text-xs text-muted-foreground">Evaluated every 5 minutes for bound employees. Hour rules use finished hours; day rules run 2 hours after the attendance day ends. A new or changed rule applies from now on.</p>
        </div>
        <Button onClick={() => open()}><Plus className="h-4 w-4" /> New rule</Button>
      </div>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Rule</TableHead><TableHead>Condition</TableHead><TableHead>Applies to</TableHead><TableHead>Notify</TableHead><TableHead>Status</TableHead><TableHead>On</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {q.isLoading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!q.isLoading && (q.data?.rules ?? []).length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">No rules yet.</TableCell></TableRow>}
          {(q.data?.rules ?? []).map((r) => {
            const t = targetsOf(r.id);
            return (
              <TableRow key={r.id}>
                <TableCell><div className="font-medium">{r.name}</div><div className="text-xs text-muted-foreground">{ruleType(r.type)?.label ?? r.type} · {r.severity}</div></TableCell>
                <TableCell className="text-sm">{ruleSummary(r.type, r.params)}</TableCell>
                <TableCell className="text-xs">{t.length === 0 ? "Everyone" : `${t.filter((x) => x.target_type === "department").length} dept · ${t.filter((x) => x.target_type === "employee").length} people`}</TableCell>
                <TableCell className="text-xs">{r.channel_ids.map((id) => channels.find((c) => c.id === id)?.name ?? "?").join(", ") || "—"}</TableCell>
                <TableCell className="text-xs">
                  {r.last_error ? <span className="text-destructive" title={r.last_error}>error: {r.last_error.slice(0, 60)}</span>
                    : r.last_run_at ? `checked ${formatInZone(r.last_run_at, browserTz()).slice(11, 16)}` : "not run yet"}
                </TableCell>
                <TableCell><Switch aria-label={`Enable ${r.name}`} checked={r.enabled} onCheckedChange={(v) => void toggle(r, v)} /></TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <Button size="icon" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => open(r)}><Pencil className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => void remove(r)}><Trash2 className="h-4 w-4" /></Button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Dialog open={!!draft} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Edit rule" : "New rule"}</DialogTitle>
            <DialogDescription>{rt?.help}</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div className="space-y-1"><Label htmlFor="er-name">Name</Label><Input id="er-name" value={draft.name} maxLength={100} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label>Type</Label>
                  <Select value={draft.type} onValueChange={setType}>
                    <SelectTrigger aria-label="Rule type"><SelectValue /></SelectTrigger>
                    <SelectContent className="max-h-80">
                      {GROUPS.map((g) => (
                        <SelectGroup key={g}><SelectLabel>{g}</SelectLabel>
                          {RULE_TYPES.filter((t) => t.group === g).map((t) => <SelectItem key={t.type} value={t.type}>{t.label}</SelectItem>)}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Severity</Label>
                  <Select value={draft.severity} onValueChange={(v) => setDraft({ ...draft, severity: v as Rule["severity"] })}>
                    <SelectTrigger aria-label="Severity"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="info">Info</SelectItem><SelectItem value="warning">Warning</SelectItem><SelectItem value="critical">Critical</SelectItem></SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {rt?.fields.map((f) => f === "category" ? (
                  <div key={f} className="space-y-1">
                    <Label>Category</Label>
                    <Select value={draft.values.category ?? ""} onValueChange={(v) => setDraft({ ...draft, values: { ...draft.values, category: v } })}>
                      <SelectTrigger aria-label="Category"><SelectValue placeholder="Choose" /></SelectTrigger>
                      <SelectContent className="max-h-72">{(q.data?.categories ?? []).map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                ) : (
                  <div key={f} className="space-y-1">
                    <Label htmlFor={`er-${f}`}>{f === "min_minutes" ? "Minutes (at least)" : f === "max_minutes" ? "Minutes (below)" : f === "app" ? "App name contains" : f === "domain" ? "Domain" : "Keyword"}</Label>
                    <Input id={`er-${f}`} value={draft.values[f] ?? ""} inputMode={f.endsWith("minutes") ? "numeric" : undefined}
                      placeholder={f === "domain" ? "example.com" : f === "app" ? "e.g. excel" : undefined}
                      onChange={(e) => setDraft({ ...draft, values: { ...draft.values, [f]: e.target.value } })} />
                  </div>
                ))}
              </div>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Applies to <span className="font-normal text-muted-foreground">(nothing selected = everyone)</span></legend>
                <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto rounded border p-2">
                  {tree.map((d) => (
                    <label key={d.id} className="flex items-center gap-2 text-xs">
                      <Checkbox aria-label={`Department ${d.name}`} checked={draft.departments.includes(d.id)} onCheckedChange={(v) => setDraft({ ...draft, departments: toggleIn(draft.departments, d.id, v === true) })} />
                      {" ".repeat(d.depth * 2)}{d.name} <span className="text-muted-foreground">(dept)</span>
                    </label>
                  ))}
                  {(q.data?.employees ?? []).filter((e) => e.status === "active").map((e) => (
                    <label key={e.id} className="flex items-center gap-2 text-xs">
                      <Checkbox aria-label={`Employee ${e.full_name}`} checked={draft.employees.includes(e.id)} onCheckedChange={(v) => setDraft({ ...draft, employees: toggleIn(draft.employees, e.id, v === true) })} />
                      {e.full_name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Notify</legend>
                {channels.length === 0 ? <p className="text-xs text-muted-foreground">No channels yet (Notification channels tab). Events are still recorded.</p> : (
                  <div className="flex flex-wrap gap-3">
                    {channels.map((c) => (
                      <label key={c.id} className="flex items-center gap-2 text-sm">
                        <Checkbox aria-label={`Channel ${c.name}`} checked={draft.channelIds.includes(c.id)} onCheckedChange={(v) => setDraft({ ...draft, channelIds: toggleIn(draft.channelIds, c.id, v === true) })} />
                        {c.name}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
            <Button onClick={() => void save()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
function ChannelsSection({ companyId, channels, loading, error, onChange }: {
  companyId: string; channels: Channel[]; loading: boolean; error: unknown; onChange: () => void;
}) {
  const [kind, setKind] = useState<"email" | "webhook">("email");
  const [name, setName] = useState("");
  const [recipients, setRecipients] = useState("");
  const [managers, setManagers] = useState(true);
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const statusQ = useQuery({
    queryKey: ["er-notify-status"],
    queryFn: async () => {
      const { data, error: e } = await supabase.functions.invoke("notify-status", { method: "GET" });
      if (e) throw e;
      return data as { smtp: { configured: boolean; from: string | null; problem: string | null }; webhook_allow_private: boolean };
    },
  });
  const add = async () => {
    const n = name.trim();
    if (n.length < 1 || n.length > 80) return toast.error("Name must be 1-80 characters");
    if (kind === "email") {
      const p = parseRecipients(recipients);
      if ("error" in p) return toast.error(p.error);
      if (p.emails.length === 0 && !managers) return toast.error("Add addresses or notify managers");
      const { error: e } = await supabase.from("notification_channels").insert({ company_id: companyId, name: n, kind, email_recipients: p.emails, notify_managers: managers });
      if (e) return toast.error(e.message);
    } else {
      const u = url.trim();
      if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/\S*)?$/.test(u) || u.length > 500) return toast.error("Enter an http(s) URL without credentials");
      const { data, error: e } = await supabase.from("notification_channels").insert({ company_id: companyId, name: n, kind, webhook_url: u }).select("id").single();
      if (e) return toast.error(e.message);
      const r = await supabase.rpc("rotate_webhook_secret", { _channel_id: data.id });
      if (r.error) return toast.error(r.error.message);
      setSecret({ name: n, value: r.data as string });
    }
    setName(""); setRecipients(""); setUrl("");
    onChange();
  };
  const rotate = async (c: Channel) => {
    if (!window.confirm(`Create a new signing secret for "${c.name}"? The receiver must be updated; the old secret stops working.`)) return;
    const r = await supabase.rpc("rotate_webhook_secret", { _channel_id: c.id });
    if (r.error) return toast.error(r.error.message);
    setSecret({ name: c.name, value: r.data as string });
  };
  const test = async (c: Channel) => {
    const r = await supabase.rpc("send_test_notification", { _channel_id: c.id });
    if (r.error) return toast.error(r.error.message);
    toast.success("Test queued; it is sent within a minute (see Delivery log)");
  };
  const toggle = async (c: Channel, enabled: boolean) => {
    const { error: e } = await supabase.from("notification_channels").update({ enabled }).eq("id", c.id);
    if (e) toast.error(e.message); else onChange();
  };
  const remove = async (c: Channel) => {
    if (!window.confirm(`Delete "${c.name}"? Rules stop notifying it and its delivery history is removed.`)) return;
    const { error: e } = await supabase.from("notification_channels").delete().eq("id", c.id);
    if (e) toast.error(e.message); else onChange();
  };
  const smtp = statusQ.data?.smtp;
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Notification channels</h2>
      <div className={cn("rounded border p-2 text-xs", smtp?.configured ? "border-success/30 bg-success/5" : "border-warning/30 bg-warning/5")}>
        {statusQ.isLoading ? "Checking email settings…" : statusQ.error ? `Email status unavailable: ${errMsg(statusQ.error)}`
          : smtp?.configured ? <>Email is configured; messages are sent from <b>{smtp.from}</b>.</>
          : <>Email is not configured on the server ({smtp?.problem}). Set SMTP_HOST, SMTP_PORT, SMTP_SECURITY, SMTP_USER, SMTP_PASS and SMTP_ADMIN_EMAIL in the deployment's .env; email deliveries wait and fail after retries until then.</>}
        {statusQ.data ? <> Webhooks to private/LAN addresses are {statusQ.data.webhook_allow_private ? "allowed" : "blocked (https to public hosts only)"}.</> : null}
      </div>
      <div className="grid gap-2 md:grid-cols-6">
        <Select value={kind} onValueChange={(v) => setKind(v as "email" | "webhook")}>
          <SelectTrigger aria-label="Channel kind"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="email">Email</SelectItem><SelectItem value="webhook">Webhook</SelectItem></SelectContent>
        </Select>
        <Input placeholder="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        {kind === "email" ? (
          <>
            <Textarea className="min-h-9 md:col-span-2" placeholder="Addresses (comma separated)" value={recipients} onChange={(e) => setRecipients(e.target.value)} />
            <label className="flex items-center gap-2 text-xs"><Checkbox aria-label="Also notify managers" checked={managers} onCheckedChange={(v) => setManagers(v === true)} />Also the employee's managers</label>
          </>
        ) : (
          <Input className="md:col-span-3" placeholder="https://hooks.example.com/monisys" value={url} maxLength={500} onChange={(e) => setUrl(e.target.value)} />
        )}
        <Button onClick={() => void add()}><Plus className="h-4 w-4" /> Add</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{errMsg(error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Sends to</TableHead><TableHead>On</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={4}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && channels.length === 0 && <TableRow><TableCell colSpan={4} className="text-sm text-muted-foreground">No channels yet.</TableCell></TableRow>}
          {channels.map((c) => (
            <TableRow key={c.id}>
              <TableCell className="font-medium">{c.kind === "email" ? <Mail className="mr-1 inline h-4 w-4" /> : <Webhook className="mr-1 inline h-4 w-4" />}{c.name}</TableCell>
              <TableCell className="text-xs">{c.kind === "email" ? [...c.email_recipients, c.notify_managers ? "+ managers" : ""].filter(Boolean).join(", ") : <span className="font-mono">{c.webhook_url}</span>}</TableCell>
              <TableCell><Switch aria-label={`Enable ${c.name}`} checked={c.enabled} onCheckedChange={(v) => void toggle(c, v)} /></TableCell>
              <TableCell className="whitespace-nowrap text-right">
                <Button size="sm" variant="outline" className="h-7" onClick={() => void test(c)}><Send className="h-3 w-3" /> Test</Button>
                {c.kind === "webhook" ? <Button size="icon" variant="ghost" aria-label={`New secret for ${c.name}`} onClick={() => void rotate(c)}><KeyRound className="h-4 w-4" /></Button> : null}
                <Button size="icon" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => void remove(c)}><Trash2 className="h-4 w-4" /></Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Signing secret for "{secret?.name}"</DialogTitle>
            <DialogDescription>Shown once. Store it in the receiving system; you can only create a new one later.</DialogDescription>
          </DialogHeader>
          <div className="flex gap-2"><Input readOnly value={secret?.value ?? ""} className="font-mono text-xs" aria-label="Signing secret" />
            <Button variant="outline" aria-label="Copy secret" onClick={() => { copyText(secret?.value ?? "").then(() => toast.success("Copied"), () => toast.error("Copy failed")); }}><Copy className="h-4 w-4" /></Button></div>
          <p className="text-xs text-muted-foreground">
            Each request has <code>X-Monisys-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</code>. Verify that v1 equals HMAC-SHA256(secret, "&lt;t&gt;.&lt;raw body&gt;") and reject old timestamps.
          </p>
          <DialogFooter><Button onClick={() => setSecret(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function DeliveryLog({ companyId, channels }: { companyId: string; channels: Channel[] }) {
  const q = useQuery({
    queryKey: ["er-deliveries", companyId],
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("notification_deliveries").select("*").eq("company_id", companyId).order("id", { ascending: false }).limit(100);
      if (error) throw error;
      return data ?? [];
    },
  });
  const tz = browserTz();
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Delivery log</h2>
      <p className="text-xs text-muted-foreground">Latest 100 deliveries. Failures are retried after 1, 2, 4, 8 and 16 minutes, then marked failed. At most 20 emails per channel per hour; the rest wait.</p>
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow><TableHead>Queued ({tz})</TableHead><TableHead>Channel</TableHead><TableHead>Kind</TableHead><TableHead>Status</TableHead><TableHead>Attempts</TableHead><TableHead>Last error</TableHead></TableRow></TableHeader>
        <TableBody>
          {(q.data ?? []).length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">Nothing sent yet.</TableCell></TableRow>}
          {(q.data ?? []).map((d) => (
            <TableRow key={d.id}>
              <TableCell className="tabular-nums">{formatInZone(d.created_at, tz).slice(0, 16)}</TableCell>
              <TableCell>{channels.find((c) => c.id === d.channel_id)?.name ?? "—"}</TableCell>
              <TableCell>{d.kind}</TableCell>
              <TableCell><Badge variant="outline" className={cn("text-[10px]", d.status === "sent" && "text-success", d.status === "failed" && "text-destructive")}>{d.status}</Badge></TableCell>
              <TableCell className="tabular-nums">{d.attempts}</TableCell>
              <TableCell className="max-w-[320px] truncate text-xs text-muted-foreground" title={d.last_error ?? ""}>{d.last_error ?? "—"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
