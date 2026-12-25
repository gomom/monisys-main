import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  Bell, Building2, CalendarClock, Code2, Globe, CheckCircle2, Circle, CircleAlert, CircleHelp, Database, FileSpreadsheet, History, KeyRound, Loader2, Mail, Network, Palette,
  Search, Server, ShieldCheck, Tag, TriangleAlert, Users, X,
} from "lucide-react";
import { AppLayout } from "@/components/layout/AppLayout";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useLicense } from "@/hooks/useLicense";
import { useAuth } from "@/hooks/useAuth";
import {
  AUDITED_SETTINGS_TABLES, type AdminCard, type AuditRow, CARD_GROUPS, cardStatus, type CardId, HISTORY_PAGE, LEGACY_PAGES, type MailStatus,
  recentChangesByCard, SETTINGS_CARDS, searchSettings, settingsOverviewSchema, setupChecklist, type Tone, visibleAdminCards,
} from "@/lib/settingsRegistry";
import type { ServerInfo } from "@/lib/serverAddress";
import { cn } from "@/lib/utils";

const ICONS: Record<CardId, React.ElementType> = {
  users: Users, organization: Network, schedules: CalendarClock, labeling: Tag, events: Bell, reports: FileSpreadsheet,
  data: Database, security: ShieldCheck, mail: Mail, address: Globe, branding: Palette,
};
const ADMIN_ICONS: Record<AdminCard["id"], React.ElementType> = {
  history: History, companies: Building2, license: KeyRound, api: Code2, system: Server,
};
const TONE: Record<Tone, { cls: string; icon: React.ElementType; label: string }> = {
  ok: { cls: "text-success", icon: CheckCircle2, label: "OK" },
  attention: { cls: "text-warning", icon: TriangleAlert, label: "Needs attention" },
  problem: { cls: "text-destructive", icon: CircleAlert, label: "Problem" },
  info: { cls: "text-muted-foreground", icon: CircleHelp, label: "Info" },
};
const CHECKLIST_KEY = "monisys.settings.checklist.hidden";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Request failed");

function readHidden(): boolean {
  try { return localStorage.getItem(CHECKLIST_KEY) === "1"; } catch { return false; }
}
function writeHidden(v: boolean) {
  try { if (v) localStorage.setItem(CHECKLIST_KEY, "1"); else localStorage.removeItem(CHECKLIST_KEY); } catch { /* storage unavailable: hide for this visit only */ }
}

const CARD_CLASS = "relative flex flex-col rounded-xl border bg-card p-4 shadow-card transition-colors focus-within:border-primary/50 hover:border-primary/40";

function CardHead({ icon: Icon, to, title, description }: { icon: React.ElementType; to: string; title: string; description: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="h-[18px] w-[18px]" aria-hidden /></div>
      <div className="min-w-0 flex-1">
        {/* The title link covers the card (stretched link); page links below stay clickable. */}
        <h3 className="text-sm font-semibold">
          <Link to={to} className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none">{title}</Link>
        </h3>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}

/** Settings home: task cards with live status, settings search and a first-run checklist. */
export default function AdminPanel() {
  const navigate = useNavigate();
  const license = useLicense();
  const [query, setQuery] = useState("");
  const [hidden, setHidden] = useState(readHidden);
  const results = useMemo(() => searchSettings(query), [query]);

  const overviewQ = useQuery({
    queryKey: ["settings-overview"],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("settings_overview");
      if (error) throw error;
      return settingsOverviewSchema.parse(data);
    },
  });
  // SMTP lives only in the deployment .env; the notify-status function reports whether it is set.
  const mailQ = useQuery({
    queryKey: ["er-notify-status"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("notify-status", { method: "GET" });
      if (error) throw error;
      return (data as { smtp: MailStatus }).smtp;
    },
  });
  // Recent changes per card, from the audit log (admins read their own company's entries).
  const { profile } = useAuth();
  const changesQ = useQuery({
    queryKey: ["settings-recent-changes", profile?.company_id],
    enabled: !!profile?.company_id,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("audit_events")
        .select("id, occurred_at, actor_id, actor_kind, action, target_type, purpose")
        .eq("company_id", profile?.company_id as string).in("target_type", AUDITED_SETTINGS_TABLES)
        .order("id", { ascending: false }).limit(300);
      if (error) throw error;
      const rows = (data ?? []) as AuditRow[];
      const ids = [...new Set(rows.map((r) => r.actor_id).filter((x): x is string => !!x))];
      const names = new Map<string, string>();
      if (ids.length) {
        const { data: people, error: pe } = await supabase.from("profiles").select("user_id, email").in("user_id", ids);
        if (pe) throw pe;
        for (const p of people ?? []) names.set(p.user_id, p.email ?? "a user");
      }
      return recentChangesByCard(rows, (id, kind) => (id ? names.get(id) ?? "a former user" : kind === "service" ? "system" : kind));
    },
  });
  // The configured public addresses (SITE_URL, API_EXTERNAL_URL) for the Server address card.
  const serverQ = useQuery({
    queryKey: ["server-info"],
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("server-info", { method: "GET" });
      if (error) throw error;
      return data as ServerInfo;
    },
  });
  const server: ServerInfo | null | undefined = serverQ.data ?? (serverQ.error ? null : undefined);
  const mail: MailStatus | null = mailQ.data ?? (mailQ.error ? { configured: false, from: null, problem: errMsg(mailQ.error) } : null);
  const secure = typeof window !== "undefined" && window.location.protocol === "https:";
  const o = overviewQ.data;
  const checklist = o ? setupChecklist(o, mailQ.isLoading ? null : mail) : [];
  const open = checklist.filter((i) => !i.done).length;

  return (
    <AppLayout title="Settings" subtitle="Everything an administrator configures, grouped by task">
      <div className="max-w-6xl space-y-6">
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings, e.g. SMTP, retention, time zone"
            aria-label="Search settings" className="pl-9" maxLength={80}
            onKeyDown={(e) => { if (e.key === "Enter" && results[0]) navigate(results[0].path); }}
          />
        </div>
        {query.trim() ? (
          <section aria-label="Search results" className="rounded-xl border bg-card">
            {results.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">No setting matches "{query.trim()}". Try another word, e.g. "email" or "screenshot".</p>
            ) : (
              <ul className="divide-y">
                {results.map((r) => {
                  const card = SETTINGS_CARDS.find((c) => c.id === r.card);
                  const page = card?.pages.find((p) => p.path === r.path);
                  return (
                    <li key={`${r.path}|${r.label}`}>
                      <Link to={r.path} className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
                        <span className="flex items-center gap-2">{r.label}{r.highImpact ? <span className="rounded border border-warning/40 px-1.5 py-0.5 text-[10px] font-medium text-warning">High impact</span> : null}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{card?.title}{page && card && card.pages.length > 1 ? ` › ${page.label}` : ""}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        ) : null}

        {overviewQ.error ? <p role="alert" className="text-sm text-destructive">Status unavailable: {errMsg(overviewQ.error)}</p> : null}

        {o && open > 0 && !hidden ? (
          <section aria-label="Setup checklist" className="rounded-xl border border-primary/30 bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Finish setting up MoniSys</h2>
                <p className="text-xs text-muted-foreground">{checklist.length - open} of {checklist.length} done. Each step links to where it is configured.</p>
              </div>
              <button type="button" className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label="Hide the setup checklist"
                onClick={() => { writeHidden(true); setHidden(true); }}><X className="h-4 w-4" /></button>
            </div>
            <ol className="mt-3 space-y-1.5">
              {checklist.map((i) => (
                <li key={i.id} className="flex items-center gap-2 text-sm">
                  {i.done ? <CheckCircle2 className="h-4 w-4 text-success" aria-label="Done" /> : <Circle className="h-4 w-4 text-muted-foreground" aria-label="To do" />}
                  {i.done ? <span className="text-muted-foreground line-through">{i.label}</span> : <Link to={i.path} className="underline-offset-2 hover:underline">{i.label}</Link>}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        {CARD_GROUPS.map((group) => (
          <section key={group} aria-labelledby={`grp-${group}`}>
            <h2 id={`grp-${group}`} className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">{group}</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {SETTINGS_CARDS.filter((c) => c.group === group).map((c) => {
                const st = o ? cardStatus(c.id, o, mailQ.isLoading ? null : mail, secure, Date.now(), server) : null;
                const tone = st ? TONE[st.tone] : null;
                return (
                  <article key={c.id} className={CARD_CLASS}>
                    <CardHead icon={ICONS[c.id]} to={c.pages[0].path} title={c.title} description={c.description} />
                    <div className="mt-3 flex flex-1 flex-col justify-end gap-2">
                      {c.pages.length > 1 ? (
                        <div className="relative z-10 flex flex-wrap gap-1.5">
                          {c.pages.map((p) => (
                            <Link key={p.path} to={p.path} className="rounded-md border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground">{p.label}</Link>
                          ))}
                        </div>
                      ) : null}
                      {changesQ.data?.[c.id]?.length ? (
                        <div className="relative z-10 border-t pt-2">
                          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                            <span>Recent changes</span>
                            <Link to={`${HISTORY_PAGE.path}?card=${c.id}`} className="font-normal hover:text-foreground hover:underline">All changes</Link>
                          </div>
                          <ul className="mt-1 space-y-1">
                            {changesQ.data[c.id].map((ch) => (
                              <li key={ch.id} className="text-[11px] leading-snug text-muted-foreground" title={ch.reason ? `Reason: ${ch.reason}` : undefined}>
                                <span className="text-foreground">{ch.what}</span> · {ch.who} · <time dateTime={ch.when}>{new Date(ch.when).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time>
                                {ch.reason ? <div className="truncate italic">“{ch.reason}”</div> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      <p className={cn("flex items-center gap-1.5 text-xs", tone?.cls ?? "text-muted-foreground")}>
                        {overviewQ.isLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : tone ? <tone.icon className="h-3.5 w-3.5" aria-label={tone.label} /> : null}
                        <span>{st?.text ?? (overviewQ.isLoading ? "Loading status…" : "")}</span>
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ))}

        <section aria-labelledby="grp-administration">
          <h2 id="grp-administration" className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Administration</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {visibleAdminCards(license.data?.isPlatformAdmin).map((c) => (
              <article key={c.path} className={CARD_CLASS}>
                <CardHead icon={ADMIN_ICONS[c.id]} to={c.path} title={c.label} description={c.description} />
              </article>
            ))}
          </div>
        </section>

        <footer className="flex flex-wrap gap-x-6 gap-y-2 border-t pt-4 text-xs text-muted-foreground">
          {LEGACY_PAGES.map((p) => <Link key={p.path} to={p.path} className="hover:text-foreground hover:underline">{p.label}</Link>)}
          {hidden && open > 0 ? (
            <button type="button" className="hover:text-foreground hover:underline" onClick={() => { writeHidden(false); setHidden(false); }}>Show setup checklist</button>
          ) : null}
        </footer>
      </div>
    </AppLayout>
  );
}
