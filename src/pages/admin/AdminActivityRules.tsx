import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { withReason } from "@/lib/changeReason";

type ClassRule = Database["public"]["Tables"]["classification_rules"]["Row"];
type PrivRule = Database["public"]["Tables"]["privacy_rules"]["Row"];

const MATCH_TYPES = ["exact", "contains", "prefix", "domain_suffix"] as const;
const PRIVACY_FIELDS = ["window_title", "url", "domain", "search_query", "file_path"] as const;
const CATEGORY_RE = /^[a-z0-9][a-z0-9 _-]{0,63}$/;

export default function AdminActivityRules() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();

  const classQ = useQuery({
    queryKey: ["classification-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("classification_rules").select("*").order("priority").order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });
  const privQ = useQuery({
    queryKey: ["privacy-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("privacy_rules").select("*").order("created_at");
      if (error) throw error;
      return data ?? [];
    },
  });

  return (
    <AppLayout title="Activity & Privacy Rules" subtitle="Categories and privacy rules applied before storage">
      <div className="space-y-8">
        <div>
          <p className="text-sm text-muted-foreground">
            Categories for apps and websites, and privacy rules applied by the server <b>before</b> activity is stored.
            Matching is case-insensitive: exact, contains, prefix, or domain suffix (e.g. <code>bank.com</code> matches <code>www.bank.com</code>). No regular expressions.
          </p>
        </div>
        {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
          <>
            <ClassificationSection companyId={companyId} rules={classQ.data ?? []} loading={classQ.isLoading}
              error={classQ.error} onChange={() => qc.invalidateQueries({ queryKey: ["classification-rules"] })} />
            <PrivacySection companyId={companyId} rules={privQ.data ?? []} loading={privQ.isLoading}
              error={privQ.error} onChange={() => qc.invalidateQueries({ queryKey: ["privacy-rules"] })} />
          </>
        )}
      </div>
    </AppLayout>
  );
}

function ClassificationSection({ companyId, rules, loading, error, onChange }: {
  companyId: string; rules: ClassRule[]; loading: boolean; error: unknown; onChange: () => void;
}) {
  const [kind, setKind] = useState<"app" | "domain">("app");
  const [matchType, setMatchType] = useState<(typeof MATCH_TYPES)[number]>("exact");
  const [pattern, setPattern] = useState("");
  const [category, setCategory] = useState("");
  const [priority, setPriority] = useState("100");
  const [saving, setSaving] = useState(false);

  const add = async () => {
    const p = pattern.trim();
    const c = category.trim().toLowerCase();
    const prio = Number(priority);
    if (!p || p.length > 256) return toast.error("Pattern must be 1-256 characters");
    if (!CATEGORY_RE.test(c)) return toast.error("Category: lowercase letters, digits, space, _ or -, max 64");
    if (!Number.isInteger(prio) || prio < 0 || prio > 10000) return toast.error("Priority must be 0-10000");
    if (kind === "app" && matchType === "domain_suffix") return toast.error("Domain suffix only applies to website rules");
    setSaving(true);
    const { error: err } = await supabase.from("classification_rules").insert({
      company_id: companyId, kind, match_type: matchType, pattern: p, category: c, priority: prio,
    });
    setSaving(false);
    if (err) return toast.error(err.message);
    setPattern("");
    toast.success("Rule added");
    onChange();
  };

  const update = async (id: string, patch: Database["public"]["Tables"]["classification_rules"]["Update"]) => {
    const { error: err } = await supabase.from("classification_rules").update(patch).eq("id", id);
    if (err) toast.error(err.message); else onChange();
  };
  const remove = async (id: string) => {
    const { error: err } = await supabase.from("classification_rules").delete().eq("id", id);
    if (err) toast.error(err.message); else onChange();
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">App & website categories</h2>
      <p className="text-xs text-muted-foreground">Lowest priority number wins. Existing exact app rules from "App & Website Categories" still apply as a fallback.</p>
      <div className="grid gap-2 md:grid-cols-6">
        <Select value={kind} onValueChange={(v) => setKind(v as "app" | "domain")}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="app">App</SelectItem><SelectItem value="domain">Website</SelectItem></SelectContent>
        </Select>
        <Select value={matchType} onValueChange={(v) => setMatchType(v as (typeof MATCH_TYPES)[number])}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{MATCH_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
        </Select>
        <Input placeholder="Pattern" value={pattern} maxLength={256} onChange={(e) => setPattern(e.target.value)} />
        <Input placeholder="Category" value={category} maxLength={64} onChange={(e) => setCategory(e.target.value)} />
        <Input placeholder="Priority" value={priority} inputMode="numeric" onChange={(e) => setPriority(e.target.value)} />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Kind</TableHead><TableHead>Match</TableHead><TableHead>Pattern</TableHead>
          <TableHead>Category</TableHead><TableHead>Priority</TableHead><TableHead>Enabled</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && rules.length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">No rules yet.</TableCell></TableRow>}
          {rules.map((r) => (
            <TableRow key={r.id}>
              <TableCell>{r.kind}</TableCell><TableCell>{r.match_type}</TableCell>
              <TableCell className="font-mono text-xs">{r.pattern}</TableCell><TableCell>{r.category}</TableCell>
              <TableCell>{r.priority}</TableCell>
              <TableCell><Switch checked={r.enabled} onCheckedChange={(v) => void update(r.id, { enabled: v })} /></TableCell>
              <TableCell><Button size="icon" variant="ghost" onClick={() => void remove(r.id)} aria-label="Delete rule"><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function PrivacySection({ companyId, rules, loading, error, onChange }: {
  companyId: string; rules: PrivRule[]; loading: boolean; error: unknown; onChange: () => void;
}) {
  const [field, setField] = useState<(typeof PRIVACY_FIELDS)[number]>("domain");
  const [matchType, setMatchType] = useState<(typeof MATCH_TYPES)[number]>("domain_suffix");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<"redact" | "exclude">("redact");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  const add = async () => {
    const p = pattern.trim();
    if (!p || p.length > 256) return toast.error("Pattern must be 1-256 characters");
    if (description.length > 256) return toast.error("Description must be at most 256 characters");
    setSaving(true);
    const { error: err } = await supabase.from("privacy_rules").insert({
      company_id: companyId, field, match_type: matchType, pattern: p, action, description: description.trim() || null,
    });
    setSaving(false);
    if (err) return toast.error(err.message);
    setPattern(""); setDescription("");
    toast.success("Privacy rule added; it applies to new activity only");
    onChange();
  };
  const { confirm, dialog } = useConfirmChange();
  const describe = (id: string) => {
    const r = rules.find((x) => x.id === id);
    return r ? `${r.action} ${r.field} ${r.match_type} "${r.pattern}"` : "this rule";
  };
  const toggle = async (id: string, enabled: boolean) => {
    // Turning a rule on only protects more; turning it off stores more personal data: reason required.
    let q = supabase.from("privacy_rules").update({ enabled }).eq("id", id);
    if (!enabled) {
      const reason = await confirm({
        title: "Turn off this privacy rule?", actionLabel: "Turn off", destructive: true,
        consequences: [`From now on, activity matching ${describe(id)} is stored unredacted.`, "Activity already stored stays as it was."],
      });
      if (reason === null) return;
      q = withReason(q, reason);
    }
    const { error: err } = await q;
    if (err) toast.error(err.message); else onChange();
  };
  const remove = async (id: string) => {
    const reason = await confirm({
      title: "Delete this privacy rule?", actionLabel: "Delete rule", destructive: true,
      consequences: [`From now on, activity matching ${describe(id)} is stored unredacted.`, "Activity already stored stays as it was."],
    });
    if (reason === null) return;
    const { error: err } = await withReason(supabase.from("privacy_rules").delete().eq("id", id), reason);
    if (err) toast.error(err.message); else onChange();
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      {dialog}
      <h2 className="font-semibold">Privacy rules</h2>
      <p className="text-xs text-muted-foreground">
        <b>Redact</b> replaces the matching field (and the event summary) with "[redacted]" before storage; <b>exclude</b> drops the whole event.
        Rules affect new data only. Agents also receive these rules in their signed policy bundle.
      </p>
      <div className="grid gap-2 md:grid-cols-6">
        <Select value={field} onValueChange={(v) => setField(v as (typeof PRIVACY_FIELDS)[number])}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{PRIVACY_FIELDS.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}</SelectContent>
        </Select>
        <Select value={matchType} onValueChange={(v) => setMatchType(v as (typeof MATCH_TYPES)[number])}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{MATCH_TYPES.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}</SelectContent>
        </Select>
        <Input placeholder="Pattern" value={pattern} maxLength={256} onChange={(e) => setPattern(e.target.value)} />
        <Select value={action} onValueChange={(v) => setAction(v as "redact" | "exclude")}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="redact">Redact field</SelectItem><SelectItem value="exclude">Exclude event</SelectItem></SelectContent>
        </Select>
        <Input placeholder="Description (optional)" value={description} maxLength={256} onChange={(e) => setDescription(e.target.value)} />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{error instanceof Error ? error.message : "Failed to load"}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Field</TableHead><TableHead>Match</TableHead><TableHead>Pattern</TableHead>
          <TableHead>Action</TableHead><TableHead>Description</TableHead><TableHead>Enabled</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={7}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!loading && rules.length === 0 && <TableRow><TableCell colSpan={7} className="text-sm text-muted-foreground">No privacy rules yet.</TableCell></TableRow>}
          {rules.map((r) => (
            <TableRow key={r.id}>
              <TableCell>{r.field}</TableCell><TableCell>{r.match_type}</TableCell>
              <TableCell className="font-mono text-xs">{r.pattern}</TableCell><TableCell>{r.action}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{r.description ?? "—"}</TableCell>
              <TableCell><Switch checked={r.enabled} onCheckedChange={(v) => void toggle(r.id, v)} /></TableCell>
              <TableCell><Button size="icon" variant="ghost" onClick={() => void remove(r.id)} aria-label="Delete rule"><Trash2 className="h-4 w-4" /></Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}
