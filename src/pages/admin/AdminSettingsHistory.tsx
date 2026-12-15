import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { AppLayout } from "@/components/layout/AppLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAuth } from "@/hooks/useAuth";
import { useConfirmChange } from "@/hooks/useConfirmChange";
import { supabase } from "@/integrations/supabase/client";
import {
  canUndo, dateBounds, describeHistory, fieldChanges, HISTORY_PAGE_SIZE, type HistoryRow, revertsOf, undoConsequences, undoErrorText, undoneMap,
} from "@/lib/settingsHistory";
import { AUDITED_SETTINGS_TABLES, CARD_AUDIT_TABLES, type CardId, SETTINGS_CARDS } from "@/lib/settingsRegistry";

const ALL = "__all__";
const CARD_IDS = new Set<string>(SETTINGS_CARDS.map((c) => c.id));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "Request failed");

/** Settings → Change history: every settings change, filterable, with Undo where it is safe. */
export default function AdminSettingsHistory() {
  const { profile } = useAuth();
  const company = profile?.company_id ?? null;
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const cardParam = params.get("card");
  const card = cardParam && CARD_IDS.has(cardParam) ? (cardParam as CardId) : ALL;
  const [person, setPerson] = useState(ALL);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const { confirm, dialog } = useConfirmChange();

  const tables = useMemo(() => (card === ALL ? AUDITED_SETTINGS_TABLES : CARD_AUDIT_TABLES[card]), [card]);
  const bounds = dateBounds(from, to);
  const rangeBad = !!(bounds.gte && bounds.lt && bounds.gte >= bounds.lt);

  const peopleQ = useQuery({
    queryKey: ["history-people", company],
    enabled: !!company,
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("user_id, email").eq("company_id", company as string).order("email");
      if (error) throw error;
      return (data ?? []).filter((p) => !!p.user_id);
    },
  });
  const names = useMemo(() => new Map((peopleQ.data ?? []).map((p) => [p.user_id, p.email ?? "a user"])), [peopleQ.data]);

  const histQ = useInfiniteQuery({
    queryKey: ["settings-history", company, card, person, bounds.gte ?? "", bounds.lt ?? ""],
    enabled: !!company && tables.length > 0 && !rangeBad,
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      let q = supabase.from("audit_events")
        .select("id, occurred_at, actor_id, actor_kind, action, target_type, purpose, details")
        .eq("company_id", company as string).in("target_type", tables)
        .order("id", { ascending: false }).limit(HISTORY_PAGE_SIZE);
      if (pageParam !== null) q = q.lt("id", pageParam);
      if (person !== ALL) q = q.eq("actor_id", person);
      if (bounds.gte) q = q.gte("occurred_at", bounds.gte);
      if (bounds.lt) q = q.lt("occurred_at", bounds.lt);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []) as HistoryRow[];
    },
    getNextPageParam: (last) => (last.length === HISTORY_PAGE_SIZE ? last[last.length - 1].id : undefined),
  });
  const rows = useMemo(() => histQ.data?.pages.flat() ?? [], [histQ.data]);
  const undone = useMemo(() => undoneMap(rows), [rows]);
  const who = (r: HistoryRow) => (r.actor_id ? names.get(r.actor_id) ?? "a former user" : r.actor_kind === "service" ? "system" : r.actor_kind);

  const setCard = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === ALL) next.delete("card"); else next.set("card", v);
    setParams(next, { replace: true });
  };

  const undo = async (r: HistoryRow) => {
    if (busy !== null) return;
    const reason = await confirm({ title: "Undo this change?", consequences: undoConsequences(r), actionLabel: "Undo change" });
    if (reason === null) return;
    setBusy(r.id);
    try {
      const { error } = await supabase.rpc("revert_setting_change", { p_audit_id: r.id, p_reason: reason });
      if (error) throw error;
      toast.success("Change undone");
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["settings-history"] }),
        qc.invalidateQueries({ queryKey: ["settings-recent-changes"] }),
        qc.invalidateQueries({ queryKey: ["settings-overview"] }),
      ]);
    } catch (e) {
      toast.error(undoErrorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <AppLayout title="Change history" subtitle="Every settings change: who, what, when and why. Undo simple settings in one click.">
      <div className="max-w-5xl space-y-4">
        <section aria-label="Filters" className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <div className="grid gap-1.5">
            <Label htmlFor="h-card">Card</Label>
            <Select value={card} onValueChange={setCard}>
              <SelectTrigger id="h-card" className="w-52"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All cards</SelectItem>
                {SETTINGS_CARDS.filter((c) => CARD_AUDIT_TABLES[c.id].length > 0).map((c) => <SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="h-person">Person</Label>
            <Select value={person} onValueChange={setPerson}>
              <SelectTrigger id="h-person" className="w-60"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Everyone</SelectItem>
                {(peopleQ.data ?? []).map((p) => <SelectItem key={p.user_id} value={p.user_id}>{p.email ?? p.user_id}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="h-from">From</Label>
            <Input id="h-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-40" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="h-to">To</Label>
            <Input id="h-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-40" aria-invalid={rangeBad} />
          </div>
          {card !== ALL || person !== ALL || from || to ? (
            <Button variant="ghost" onClick={() => { setCard(ALL); setPerson(ALL); setFrom(""); setTo(""); }}>Clear filters</Button>
          ) : null}
          {rangeBad ? <p role="alert" className="w-full text-xs text-destructive">"To" is before "From".</p> : null}
        </section>

        <section aria-label="Changes" className="rounded-xl border bg-card">
          {histQ.isLoading ? <div className="p-4"><Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" /></div> : null}
          {histQ.error ? <p role="alert" className="p-4 text-sm text-destructive">Could not load the history: {errMsg(histQ.error)}</p> : null}
          {peopleQ.error ? <p role="alert" className="px-4 pt-3 text-xs text-destructive">Names unavailable: {errMsg(peopleQ.error)}</p> : null}
          {!histQ.isLoading && !histQ.error && rows.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No settings changes match these filters.</p>
          ) : null}
          <ol className="divide-y">
            {rows.map((r) => {
              const check = canUndo(r, undone.get(r.id));
              const changes = fieldChanges(r);
              const reverts = revertsOf(r);
              return (
                <li key={r.id} className="flex flex-wrap items-start gap-3 p-4" aria-label={describeHistory(r)}>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-sm font-medium">{describeHistory(r)}{reverts !== null ? <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">undo of #{reverts}</span> : null}</div>
                    {changes.length ? (
                      <ul className="space-y-0.5 text-xs text-muted-foreground">
                        {changes.map((c) => (
                          <li key={c.field}><span className="text-foreground">{c.field}</span>{c.from !== null ? <>: {c.from} → {c.to}</> : null}</li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="text-xs text-muted-foreground">
                      {who(r)} · <time dateTime={r.occurred_at}>{new Date(r.occurred_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time> · #{r.id}
                    </div>
                    {r.purpose ? <div className="text-xs italic text-muted-foreground">“{r.purpose}”</div> : null}
                  </div>
                  <div className="shrink-0 text-right">
                    {check.ok ? (
                      <Button size="sm" variant="outline" onClick={() => void undo(r)} disabled={busy !== null}>
                        {busy === r.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />} Undo
                      </Button>
                    ) : (
                      <span className="block max-w-[14rem] text-[11px] text-muted-foreground">{check.why}</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          {histQ.hasNextPage ? (
            <div className="border-t p-3 text-center">
              <Button variant="outline" size="sm" onClick={() => void histQ.fetchNextPage()} disabled={histQ.isFetchingNextPage}>
                {histQ.isFetchingNextPage ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Load more
              </Button>
            </div>
          ) : null}
        </section>
        <p className="text-xs text-muted-foreground">
          Undo works for retention, screenshot policies, work schedules and holidays, categories and ratings, privacy rules and event rules.
          It is refused when the setting was changed again since; undo the newer change first. Every undo needs a reason and is audited.
        </p>
      </div>
      {dialog}
    </AppLayout>
  );
}
