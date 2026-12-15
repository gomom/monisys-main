import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Tags } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { z } from "zod";
import { Delta, KpiCard, Panel, PeriodPicker, RatingLabel, TopList } from "@/components/analytics/widgets";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAuth } from "@/hooks/useAuth";
import { usePeriodState } from "@/hooks/usePeriodState";
import { supabase } from "@/integrations/supabase/client";
import { pctChange, type PeriodRange, share } from "@/lib/analytics";
import { buildDepartmentTree } from "@/lib/org";
import { formatDuration, formatInZone } from "@/lib/time-zone";

const ALL = "__all__";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const n = z.coerce.number();
const rating = z.enum(["productive", "neutral", "unproductive", "undefined"]);
const awSchema = z.object({
  totals: z.object({ active: n, previous_active: n, ai: n, previous_ai: n, uncategorized: n }),
  categories: z.array(z.object({ key: z.string(), label: z.string(), rating: rating.nullable(), active: n, previous_active: n })),
  items: z.array(z.object({ name: z.string(), domain: z.string().nullable(), category: z.string(), rating, active: n, previous_active: n, people: n })),
});
type AW = z.infer<typeof awSchema>;
const asRating = (r: string | null) => (r === "productive" || r === "neutral" || r === "unproductive" ? r : null);

/** Body of the former AppsWebsitesPage (route moved into a consolidated page). */
export function UsageAnalysisView() {
  const p = usePeriodState("week", 366);
  const { roles } = useAuth();
  const isAdmin = roles.includes("admin");
  const canQueue = isAdmin || roles.includes("analyst");
  const [dept, setDept] = useState(ALL);
  const [kind, setKind] = useState<"app" | "domain" | "all">("app");
  const [category, setCategory] = useState(ALL);
  const [ratingF, setRatingF] = useState(ALL);
  const [search, setSearch] = useState("");
  const metaQ = useQuery({
    queryKey: ["aw-meta"],
    queryFn: async () => {
      const [d, c] = await Promise.all([
        supabase.from("departments").select("id, name, parent_id").order("name"),
        supabase.from("activity_categories").select("key, label, rating").order("sort_order"),
      ]);
      if (d.error) throw d.error;
      if (c.error) throw c.error;
      return { departments: d.data ?? [], categories: c.data ?? [] };
    },
  });
  const tree = useMemo(() => buildDepartmentTree(metaQ.data?.departments ?? []), [metaQ.data]);
  const catLabel = useMemo(() => new Map((metaQ.data?.categories ?? []).map((c) => [c.key, c.label])), [metaQ.data]);
  const r = p.range;
  const q = useQuery({
    queryKey: ["aw", r?.start, r?.end, dept, kind, category, ratingF],
    enabled: !!r && p.ready, staleTime: 60_000,
    queryFn: async (): Promise<AW> => {
      const { data, error } = await supabase.rpc("apps_websites", {
        _from: (r as PeriodRange).start, _to: (r as PeriodRange).end, _department_id: dept === ALL ? null : dept, _kind: kind,
        _category: category === ALL ? null : category, _rating: ratingF === ALL ? null : ratingF,
      });
      if (error) throw error;
      const parsed = awSchema.safeParse(data);
      if (!parsed.success) throw new Error("Unexpected apps data");
      return parsed.data;
    },
  });
  const d = q.data;
  const items = (d?.items ?? []).filter((x) => !search.trim() || `${x.name} ${x.domain ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const topApp = d?.items[0];

  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <PeriodPicker {...p.picker} />
          <Select value={dept} onValueChange={setDept}>
            <SelectTrigger className="h-8 w-[200px]" aria-label="Department"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72"><SelectItem value={ALL}>All departments</SelectItem>
              {tree.map((t) => <SelectItem key={t.id} value={t.id}>{"  ".repeat(t.depth)}{t.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">Whole days in {p.tz}. Categories come from <Link to="/admin/activity-rules" className="underline">activity rules</Link>; ratings from <Link to="/admin/productivity-ratings" className="underline">Productivity Ratings</Link>.</p>
        {p.error ? <p className="text-sm text-destructive">{p.error}</p> : null}
        {q.error ? <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{errMsg(q.error)}</div> : null}
        {q.isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        {d ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <KpiCard label="AI tools" value={`${share(d.totals.ai, d.totals.active) ?? 0}%`} detail={formatDuration(d.totals.ai)} delta={<Delta value={pctChange(d.totals.ai, d.totals.previous_ai)} />} definition="Share of active time in the AI platforms category (all apps and sites, regardless of the filters below)." />
              <KpiCard label={kind === "domain" ? "Most used website" : "Most used app"} value={topApp ? (topApp.domain && kind === "all" ? topApp.domain : topApp.name) : "—"} detail={topApp ? formatDuration(topApp.active) : undefined} definition="The item with the most active time in the period, with the filters applied." />
              <KpiCard label="Uncategorised" value={`${share(d.totals.uncategorized, d.totals.active) ?? 0}%`} detail={formatDuration(d.totals.uncategorized)} definition="Share of active time in apps and sites without a category (rated undefined). Categorise them below." />
            </div>
            <div className="grid gap-4 lg:grid-cols-3">
              <Panel title="Categories" subtitle="Change against the previous period" className="lg:col-span-1">
                <TopList empty="No activity." items={d.categories.slice(0, 12).map((c) => ({ key: c.key, label: c.label, seconds: c.active, rating: asRating(c.rating), change: pctChange(c.active, c.previous_active) }))} />
              </Panel>
              <Panel title={kind === "domain" ? "Websites" : kind === "app" ? "Applications" : "Apps and websites"} subtitle="Top 500 by active time" className="lg:col-span-2"
                action={
                  <ToggleGroup type="single" size="sm" variant="outline" value={kind} onValueChange={(v) => v && setKind(v as typeof kind)} aria-label="Group by">
                    <ToggleGroupItem value="app">Apps</ToggleGroupItem><ToggleGroupItem value="domain">Websites</ToggleGroupItem><ToggleGroupItem value="all">Both</ToggleGroupItem>
                  </ToggleGroup>
                }>
                <div className="mb-3 flex flex-wrap gap-2">
                  <Input className="h-8 w-[200px]" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search apps and websites" />
                  <Select value={category} onValueChange={setCategory}>
                    <SelectTrigger className="h-8 w-[180px]" aria-label="Category"><SelectValue /></SelectTrigger>
                    <SelectContent className="max-h-72"><SelectItem value={ALL}>All categories</SelectItem>
                      {(metaQ.data?.categories ?? []).map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
                  </Select>
                  <Select value={ratingF} onValueChange={setRatingF}>
                    <SelectTrigger className="h-8 w-[150px]" aria-label="Rating"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value={ALL}>All ratings</SelectItem><SelectItem value="productive">Productive</SelectItem><SelectItem value="neutral">Neutral</SelectItem><SelectItem value="unproductive">Unproductive</SelectItem><SelectItem value="undefined">Undefined</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="max-h-[480px] overflow-auto">
                  <Table>
                    <TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Category</TableHead><TableHead>Rating</TableHead><TableHead className="text-right">Time</TableHead><TableHead className="text-right">People</TableHead><TableHead className="text-right">Change</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {items.length === 0 && <TableRow><TableCell colSpan={6} className="text-sm text-muted-foreground">Nothing matches.</TableCell></TableRow>}
                      {items.map((x) => (
                        <TableRow key={`${x.name}|${x.domain ?? ""}`}>
                          <TableCell className="max-w-[260px] truncate" title={x.domain ? `${x.name} · ${x.domain}` : x.name}>{x.name}{x.domain ? <span className="text-muted-foreground"> · {x.domain}</span> : null}</TableCell>
                          <TableCell className="text-xs">{catLabel.get(x.category) ?? x.category}</TableCell>
                          <TableCell><RatingLabel rating={asRating(x.rating)} /></TableCell>
                          <TableCell className="text-right tabular-nums">{formatDuration(x.active)}</TableCell>
                          <TableCell className="text-right tabular-nums">{x.people}</TableCell>
                          <TableCell className="text-right"><Delta value={pctChange(x.active, x.previous_active)} goodWhenUp={x.rating !== "unproductive"} /></TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </Panel>
            </div>
          </>
        ) : null}
        {canQueue ? <Queue isAdmin={isAdmin} categories={metaQ.data?.categories ?? []} /> : null}
      </div>
    </>
  );
}

function Queue({ isAdmin, categories }: { isAdmin: boolean; categories: { key: string; label: string }[] }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [category, setCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const q = useQuery({
    queryKey: ["aw-queue"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("uncategorized_items", { _days: 30 });
      if (error) throw error;
      return data ?? [];
    },
  });
  const apply = async () => {
    if (!category) return toast.error("Choose a category");
    if (selected.size === 0) return toast.error("Select items");
    setBusy(true);
    const { data, error } = await supabase.rpc("categorize_items", { _item_ids: [...selected], _category: category });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(`${data ?? 0} rule(s) created or updated; past and future activity is recategorised`);
    setSelected(new Set());
    for (const k of ["aw-queue", "aw"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const rows = q.data ?? [];
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <Panel title="Waiting for categorisation" subtitle="Uncategorised apps and websites used in the last 30 days, most used first">
      {isAdmin ? (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-sm">Categorise {selected.size || ""} selected as</span>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="h-8 w-[200px]" aria-label="Target category"><SelectValue placeholder="Choose a category" /></SelectTrigger>
            <SelectContent className="max-h-72">{categories.filter((c) => c.key !== "uncategorized").map((c) => <SelectItem key={c.key} value={c.key}>{c.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" onClick={() => void apply()} disabled={busy || selected.size === 0}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Tags className="h-4 w-4" />} Apply</Button>
          <span className="text-xs text-muted-foreground">Creates a rule per item (the website and its subdomains, or the exact app name).</span>
        </div>
      ) : <p className="mb-2 text-xs text-muted-foreground">Only admins can categorise.</p>}
      {q.error ? <p className="text-sm text-destructive">{errMsg(q.error)}</p> : null}
      <Table>
        <TableHeader><TableRow>
          {isAdmin ? <TableHead className="w-8"><Checkbox aria-label="Select all" checked={rows.length > 0 && rows.every((r) => selected.has(r.item_id))} onCheckedChange={(v) => setSelected(v === true ? new Set(rows.map((r) => r.item_id)) : new Set())} /></TableHead> : null}
          <TableHead>App or website</TableHead><TableHead className="text-right">Time</TableHead><TableHead className="text-right">Identities</TableHead><TableHead>First seen</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {q.isLoading && <TableRow><TableCell colSpan={5}><Loader2 className="h-4 w-4 animate-spin" /></TableCell></TableRow>}
          {!q.isLoading && rows.length === 0 && <TableRow><TableCell colSpan={5} className="text-sm text-muted-foreground">Nothing waiting.</TableCell></TableRow>}
          {rows.map((r) => (
            <TableRow key={r.item_id}>
              {isAdmin ? <TableCell><Checkbox aria-label={`Select ${r.domain || r.app}`} checked={selected.has(r.item_id)} onCheckedChange={(v) => setSelected((s) => { const x = new Set(s); if (v === true) x.add(r.item_id); else x.delete(r.item_id); return x; })} /></TableCell> : null}
              <TableCell>{r.domain ? <><b>{r.domain}</b> <span className="text-xs text-muted-foreground">in {r.app || "?"}</span></> : r.app}</TableCell>
              <TableCell className="text-right tabular-nums">{formatDuration(r.active_seconds)}</TableCell>
              <TableCell className="text-right tabular-nums">{r.people}</TableCell>
              <TableCell className="text-xs">{formatInZone(r.first_seen, tz).slice(0, 10)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Panel>
  );
}
