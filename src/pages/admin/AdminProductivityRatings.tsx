import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import type { Database } from "@/integrations/supabase/types";
import { buildDepartmentTree, RATING_LABEL, RATINGS, type Rating, validateCategoryKey } from "@/lib/org";

type Category = Database["public"]["Tables"]["activity_categories"]["Row"];
type Override = Database["public"]["Tables"]["department_category_ratings"]["Row"];
const UNDEFINED = "undefined";
const DEFAULT = "__default__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Failed to load");

const RATING_STYLE: Record<Rating | typeof UNDEFINED, string> = {
  productive: "bg-success/10 text-success border-success/20",
  neutral: "bg-warning/10 text-warning border-warning/20",
  unproductive: "bg-destructive/10 text-destructive border-destructive/20",
  undefined: "bg-muted text-muted-foreground",
};

export default function AdminProductivityRatings() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  const qc = useQueryClient();
  const catQ = useQuery({
    queryKey: ["ratings-categories", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("activity_categories").select("*").eq("company_id", companyId as string).order("sort_order").order("key");
      if (error) throw error;
      return data ?? [];
    },
  });
  // How many apps/sites currently fall in each category (catalogue built by the rollup job).
  const itemsQ = useQuery({
    queryKey: ["ratings-item-counts", companyId],
    enabled: !!companyId,
    queryFn: async () => {
      const { data, error } = await supabase.from("activity_items").select("category").eq("company_id", companyId as string).limit(20000);
      if (error) throw error;
      const m = new Map<string, number>();
      for (const r of data ?? []) m.set(r.category, (m.get(r.category) ?? 0) + 1);
      return m;
    },
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ratings-categories"] });
    void qc.invalidateQueries({ queryKey: ["ratings-overrides"] });
  };

  return (
    <AppLayout title="Productivity Ratings" subtitle="How each category of apps and websites counts toward productivity">
      {!companyId ? <p className="text-sm text-destructive">Your account is not linked to a company.</p> : (
        <div className="space-y-6">
          <p className="text-sm text-muted-foreground">
            Apps and websites get a category from the <Link className="underline" to="/admin/activity-rules">activity rules</Link>;
            the category's rating decides whether time counts as productive, neutral or unproductive. Changes apply to past
            activity immediately. Uncategorised items count as <b>undefined</b>. Idle time is never rated.
          </p>
          <CategoriesSection companyId={companyId} categories={catQ.data ?? []} counts={itemsQ.data}
            loading={catQ.isLoading} error={catQ.error} onChange={refresh} />
          <OverridesSection companyId={companyId} categories={catQ.data ?? []} />
        </div>
      )}
    </AppLayout>
  );
}

function RatingSelect({ value, onChange, allowDefault, defaultLabel }: {
  value: string; onChange: (v: string) => void; allowDefault?: boolean; defaultLabel?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 w-[170px] text-xs"><SelectValue /></SelectTrigger>
      <SelectContent>
        {allowDefault && <SelectItem value={DEFAULT}>{defaultLabel ?? "Company default"}</SelectItem>}
        {RATINGS.map((r) => <SelectItem key={r} value={r}>{RATING_LABEL[r]}</SelectItem>)}
        {!allowDefault && <SelectItem value={UNDEFINED}>{RATING_LABEL.undefined}</SelectItem>}
      </SelectContent>
    </Select>
  );
}

function CategoriesSection({ companyId, categories, counts, loading, error, onChange }: {
  companyId: string; categories: Category[]; counts: Map<string, number> | undefined;
  loading: boolean; error: unknown; onChange: () => void;
}) {
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [rating, setRating] = useState<string>(UNDEFINED);
  const [saving, setSaving] = useState(false);

  const add = async () => {
    const k = key.trim().toLowerCase();
    const problem = validateCategoryKey(k);
    if (problem) return toast.error(problem);
    const l = label.trim() || k;
    if (l.length > 64) return toast.error("Label must be at most 64 characters");
    setSaving(true);
    const { error: e } = await supabase.from("activity_categories").insert({
      company_id: companyId, key: k, label: l, rating: rating === UNDEFINED ? null : (rating as Rating),
    });
    setSaving(false);
    if (e) return toast.error(e.code === "23505" ? `Category "${k}" already exists` : e.message);
    setKey(""); setLabel("");
    onChange();
  };
  const update = async (c: Category, patch: Database["public"]["Tables"]["activity_categories"]["Update"]) => {
    const { error: e } = await supabase.from("activity_categories").update(patch).eq("id", c.id);
    if (e) toast.error(e.message); else onChange();
  };
  const remove = async (c: Category) => {
    const n = counts?.get(c.key) ?? 0;
    if (!window.confirm(`Delete category "${c.label}"?${n ? ` ${n} app(s)/site(s) in it will count as undefined until its rules are changed.` : ""}`)) return;
    const { error: e } = await supabase.from("activity_categories").delete().eq("id", c.id);
    if (e) toast.error(e.message); else onChange();
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Category ratings</h2>
      <div className="grid gap-2 md:grid-cols-4">
        <Input placeholder="Key, e.g. internal_tools" value={key} maxLength={64} onChange={(e) => setKey(e.target.value)} />
        <Input placeholder="Label" value={label} maxLength={64} onChange={(e) => setLabel(e.target.value)} />
        <RatingSelect value={rating} onChange={setRating} />
        <Button onClick={() => void add()} disabled={saving}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add category</Button>
      </div>
      {error ? <p className="text-sm text-destructive">{errMsg(error)}</p> : null}
      <Table>
        <TableHeader><TableRow>
          <TableHead>Label</TableHead><TableHead>Key</TableHead><TableHead>Rating</TableHead>
          <TableHead className="text-right">Apps & sites</TableHead><TableHead />
        </TableRow></TableHeader>
        <TableBody>
          {loading && <TableRow><TableCell colSpan={5}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {categories.map((c) => (
            <TableRow key={c.id}>
              <TableCell className="min-w-[200px]">
                <Input className="h-8" defaultValue={c.label} maxLength={64} aria-label={`Label for ${c.key}`}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== c.label) void update(c, { label: v });
                    else e.target.value = c.label;
                  }} />
              </TableCell>
              <TableCell className="font-mono text-xs">{c.key} {c.builtin && <Badge variant="outline" className="ml-1 text-[10px]">default</Badge>}</TableCell>
              <TableCell>
                <div className="flex items-center gap-2">
                  <RatingSelect value={c.rating ?? UNDEFINED} onChange={(v) => void update(c, { rating: v === UNDEFINED ? null : (v as Rating) })} />
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] ${RATING_STYLE[c.rating ?? UNDEFINED]}`}>{RATING_LABEL[c.rating ?? UNDEFINED]}</span>
                </div>
              </TableCell>
              <TableCell className="text-right tabular-nums">{counts ? (counts.get(c.key) ?? 0) : "…"}</TableCell>
              <TableCell className="text-right">
                <Button size="icon" variant="ghost" aria-label={`Delete ${c.label}`} onClick={() => void remove(c)}><Trash2 className="h-4 w-4" /></Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  );
}

function OverridesSection({ companyId, categories }: { companyId: string; categories: Category[] }) {
  const qc = useQueryClient();
  const [dept, setDept] = useState<string>("");
  const deptQ = useQuery({
    queryKey: ["ratings-departments", companyId],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("id, name, parent_id").eq("company_id", companyId).order("name");
      if (error) throw error;
      return data ?? [];
    },
  });
  const tree = useMemo(() => buildDepartmentTree(deptQ.data ?? []), [deptQ.data]);
  const ovQ = useQuery({
    queryKey: ["ratings-overrides", companyId, dept],
    enabled: !!dept,
    queryFn: async () => {
      const { data, error } = await supabase.from("department_category_ratings").select("*").eq("department_id", dept);
      if (error) throw error;
      return new Map((data ?? []).map((o: Override) => [o.category_key, o]));
    },
  });
  const set = async (c: Category, v: string) => {
    const existing = ovQ.data?.get(c.key);
    let error: { message: string } | null = null;
    if (v === DEFAULT) {
      if (existing) ({ error } = await supabase.from("department_category_ratings").delete().eq("id", existing.id));
    } else if (existing) {
      ({ error } = await supabase.from("department_category_ratings").update({ rating: v as Rating }).eq("id", existing.id));
    } else {
      ({ error } = await supabase.from("department_category_ratings").insert({ company_id: companyId, department_id: dept, category_key: c.key, rating: v as Rating }));
    }
    if (error) toast.error(error.message);
    void qc.invalidateQueries({ queryKey: ["ratings-overrides", companyId, dept] });
  };

  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="font-semibold">Department overrides</h2>
      <p className="text-xs text-muted-foreground">
        Rate a category differently for one department (for example, social media is productive for Marketing).
        An override applies to employees directly in that department, not to its sub-departments.
      </p>
      {deptQ.error ? <p className="text-sm text-destructive">{errMsg(deptQ.error)}</p> : null}
      <Select value={dept} onValueChange={setDept}>
        <SelectTrigger className="max-w-sm"><SelectValue placeholder={tree.length ? "Choose a department" : "No departments yet"} /></SelectTrigger>
        <SelectContent className="max-h-72">{tree.map((d) => <SelectItem key={d.id} value={d.id}>{"  ".repeat(d.depth)}{d.name}</SelectItem>)}</SelectContent>
      </Select>
      {dept && (
        <Table>
          <TableHeader><TableRow><TableHead>Category</TableHead><TableHead>Company rating</TableHead><TableHead>This department</TableHead></TableRow></TableHeader>
          <TableBody>
            {ovQ.isLoading && <TableRow><TableCell colSpan={3}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
            {ovQ.error ? <TableRow><TableCell colSpan={3} className="text-sm text-destructive">{errMsg(ovQ.error)}</TableCell></TableRow> : null}
            {!ovQ.isLoading && categories.map((c) => {
              const o = ovQ.data?.get(c.key);
              return (
                <TableRow key={c.id}>
                  <TableCell>{c.label}</TableCell>
                  <TableCell className="text-xs">{RATING_LABEL[c.rating ?? UNDEFINED]}</TableCell>
                  <TableCell>
                    <RatingSelect value={o?.rating ?? DEFAULT} allowDefault defaultLabel={`Company default (${RATING_LABEL[c.rating ?? UNDEFINED]})`}
                      onChange={(v) => void set(c, v)} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
