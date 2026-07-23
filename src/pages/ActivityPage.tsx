import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { resolveScreenshotUrl } from "@/lib/runtime-config";
import { useEffect, useState, useMemo } from "react";
import {
  Monitor, Globe, Clock, Activity, Camera, FileText,
  Keyboard, MousePointer2, LogIn, LogOut,
  AppWindow, ImageOff, User, Heart, Usb, Loader2, Search
} from "lucide-react";

// ─── Types ────────────────────────────────────────────────────────────────────

interface TimelineEntry {
  id: string;
  kind: "activity" | "app" | "website" | "screenshot" | "usb" | "heartbeat" | "file" | "search";
  ts: number; // epoch seconds
  userName: string;
  deviceId: string;
  category: string | null;
  detail: string;
  duration?: number;
  domain?: string;
  appName?: string;
  imageUrl?: string | null;
}

// ─── Config ───────────────────────────────────────────────────────────────────

const categoryConfig: Record<string, { color: string; bg: string; border: string; dot: string }> = {
  productive:   { color: "text-success",          bg: "bg-success/10",     border: "border-success/20",     dot: "bg-success" },
  neutral:      { color: "text-muted-foreground", bg: "bg-muted/50",       border: "border-border",         dot: "bg-muted-foreground" },
  unproductive: { color: "text-destructive",      bg: "bg-destructive/10", border: "border-destructive/20", dot: "bg-destructive" },
  app:          { color: "text-primary",          bg: "bg-primary/10",     border: "border-primary/20",     dot: "bg-primary" },
  website:      { color: "text-chart-2",          bg: "bg-chart-2/10",     border: "border-chart-2/20",     dot: "bg-chart-2" },
  screenshot:   { color: "text-chart-4",          bg: "bg-chart-4/10",     border: "border-chart-4/20",     dot: "bg-chart-4" },
  usb:          { color: "text-warning",          bg: "bg-warning/10",     border: "border-warning/20",     dot: "bg-warning" },
  heartbeat:    { color: "text-success",          bg: "bg-success/10",     border: "border-success/20",     dot: "bg-success" },
  file:         { color: "text-primary",          bg: "bg-primary/10",     border: "border-primary/20",     dot: "bg-primary" },
  search:       { color: "text-chart-3",          bg: "bg-chart-3/10",     border: "border-chart-3/20",     dot: "bg-chart-3" },
};

function getKindIcon(entry: TimelineEntry): React.ElementType {
  if (entry.kind === "screenshot") return Camera;
  if (entry.kind === "app")        return Monitor;
  if (entry.kind === "website")    return Globe;
  if (entry.kind === "search")     return Search;
  if (entry.kind === "usb")        return Usb;
  if (entry.kind === "heartbeat")  return Heart;
  if (entry.kind === "file")       return FileText;
  const t = entry.detail?.toLowerCase() || "";
  if (t.includes("idle"))    return Clock;
  if (t.includes("key"))     return Keyboard;
  if (t.includes("click"))   return MousePointer2;
  if (t.includes("login"))   return LogIn;
  if (t.includes("logout"))  return LogOut;
  return Activity;
}

function getCategory(entry: TimelineEntry): string {
  if (entry.kind === "screenshot") return "screenshot";
  if (entry.kind === "usb") return "usb";
  if (entry.kind === "heartbeat") return "heartbeat";
  if (entry.kind === "file") return "file";
  if (entry.kind === "search") return "search";
  if (entry.kind === "app") return entry.category || "app";
  if (entry.kind === "website") return entry.category || "website";
  return entry.category || "neutral";
}

// ─── Screenshot Hover Card ────────────────────────────────────────────────────

function ScreenshotHover({ url, appName }: { url: string; appName?: string }) {
  return (
    <div className="absolute left-full top-1/2 -translate-y-1/2 ml-3 z-50 w-64 rounded-xl overflow-hidden border border-border bg-popover shadow-2xl pointer-events-none">
      <div className="relative">
        <img src={url} alt="Screenshot preview" className="w-full h-36 object-cover" loading="lazy" />
        {appName && (
          <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/80 to-transparent px-2 py-1.5 flex items-center gap-1">
            <AppWindow className="h-3 w-3 text-primary shrink-0" />
            <span className="text-[10px] text-white font-medium truncate">{appName}</span>
          </div>
        )}
      </div>
      <div className="px-3 py-2">
        <p className="text-[10px] text-muted-foreground">Click to open full screenshot</p>
      </div>
    </div>
  );
}

// ─── Lightbox ─────────────────────────────────────────────────────────────────

function Lightbox({ url, appName, onClose }: { url: string; appName?: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4" onClick={onClose}>
      <div className="relative max-w-5xl w-full" onClick={(e) => e.stopPropagation()}>
        <img src={url} alt="Screenshot" className="w-full rounded-xl shadow-2xl max-h-[85vh] object-contain" />
        {appName && (
          <div className="absolute bottom-4 left-4 flex items-center gap-1.5 bg-black/70 text-white px-3 py-1.5 rounded-lg backdrop-blur-sm">
            <AppWindow className="h-3.5 w-3.5 text-primary" />
            <span className="text-xs font-medium">{appName}</span>
          </div>
        )}
        <button onClick={onClose} className="absolute top-3 right-3 bg-black/60 text-white rounded-full w-8 h-8 flex items-center justify-center hover:bg-black text-lg">✕</button>
      </div>
    </div>
  );
}

// ─── Day Group separator ──────────────────────────────────────────────────────

function dayLabel(epoch: number) {
  const d = new Date(epoch * 1000);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
}

// ─── Main Component ───────────────────────────────────────────────────────────

const ActivityPage = () => {
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterKind, setFilterKind] = useState<string>("all");
  const [selectedUser, setSelectedUser] = useState("all");
  const [lightbox, setLightbox] = useState<{ url: string; appName?: string } | null>(null);
  const [hoveredScreenshot, setHoveredScreenshot] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      const [eventsRes, ssRes] = await Promise.all([
        supabase.from("events").select("*").order("ts", { ascending: false }).limit(500),
        supabase.from("screenshots").select("*").order("ts", { ascending: false }).limit(50),
      ]);

      const all: TimelineEntry[] = [];

      for (const e of eventsRes.data || []) {
        const data = (e.data as Record<string, unknown>) ?? {};
        let kind: TimelineEntry["kind"] = "activity";
        let detail = "";
        let appName: string | undefined;
        let domain: string | undefined;

        switch (e.type) {
          case "app_usage":
            kind = "app";
            appName = (data.app_name || data.name || data.app || "App") as string;
            detail = appName;
            break;
          case "web_activity":
            kind = "website";
            domain = (data.url || data.domain || "") as string;
            detail = (data.title || domain || "Web") as string;
            break;
          case "file":
            kind = "file";
            {
              const fileAction = (data.action as string) || "change";
              const fileName = (data.file_name as string) || (data.path as string) || "file";
              if (fileAction === "downloaded") {
                detail = `Downloaded: ${fileName}${data.browser_name ? ` (${data.browser_name})` : ""}`;
              } else if (fileAction === "uploaded") {
                detail = `Uploaded: ${fileName}${data.browser_name ? ` via ${data.browser_name}` : ""}`;
              } else if (fileAction === "opened") {
                detail = `Opened: ${fileName}${data.opened_by ? ` (${data.opened_by})` : ""}`;
              } else if (fileAction === "renamed") {
                detail = `Renamed: ${data.old_name || "?"} → ${(data.file_name as string) || "?"}`;
              } else {
                detail = `${fileAction}: ${(data.path as string) || fileName}`;
              }
            }
            break;
          case "search_query":
            kind = "search";
            detail = `Searched: "${data.query || "?"}" (${data.engine || data.browser || "browser"})`;
            break;
          case "app_install":
            kind = "app";
            detail = `${(data.action as string) === "uninstall" ? "Uninstalled" : "Installed"}: ${data.target || data.installer || "app"}`;
            break;
          case "usb":
            kind = "usb";
            detail = `USB ${data.action || "event"}: ${data.usb_device_name || data.name || "device"}`;
            break;
          case "heartbeat":
            kind = "heartbeat";
            detail = `Heartbeat — CPU ${data.cpu_percent ?? "?"}% MEM ${data.memory_percent ?? "?"}%`;
            break;
          default:
            detail = (data.message as string) || `${e.type} event`;
        }

        all.push({
          id: e.id,
          kind,
          ts: e.ts,
          userName: e.username ?? "Unknown",
          deviceId: e.device_id,
          category: (data.category as string) || null,
          detail,
          appName,
          domain,
        });
      }

      for (const s of ssRes.data || []) {
        all.push({
          id: `ss-${s.id}`,
          kind: "screenshot",
          ts: s.ts,
          userName: s.username ?? "Unknown",
          deviceId: s.device_id,
          category: "screenshot",
          detail: "Screenshot captured",
          imageUrl: resolveScreenshotUrl(s.image_url),
        });
      }

      all.sort((a, b) => b.ts - a.ts);
      setEntries(all);
      setLoading(false);
    };
    load();
  }, []);

  // Unique users for filter
  const users = useMemo(() => {
    const map = new Map<string, string>();
    entries.forEach((e) => { if (e.userName !== "Unknown") map.set(e.userName, e.userName); });
    return Array.from(map.values());
  }, [entries]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (filterKind !== "all" && e.kind !== filterKind) return false;
      if (selectedUser !== "all" && e.userName !== selectedUser) return false;
      return true;
    });
  }, [entries, filterKind, selectedUser]);

  // Group by day
  const grouped = useMemo(() => {
    const result: { day: string; items: TimelineEntry[] }[] = [];
    for (const entry of filtered) {
      const day = dayLabel(entry.ts);
      const last = result[result.length - 1];
      if (last && last.day === day) {
        last.items.push(entry);
      } else {
        result.push({ day, items: [entry] });
      }
    }
    return result;
  }, [filtered]);

  const kindFilters = [
    { key: "all",        label: "All",         Icon: Activity },
    { key: "app",        label: "Apps",        Icon: Monitor },
    { key: "website",    label: "Websites",    Icon: Globe },
    { key: "file",       label: "Files",       Icon: FileText },
    { key: "usb",        label: "USB",         Icon: Usb },
    { key: "screenshot", label: "Screenshots", Icon: Camera },
    { key: "heartbeat",  label: "Heartbeat",   Icon: Heart },
    { key: "search",     label: "Searches",    Icon: Search },
  ];

  const stats = useMemo(() => [
    { label: "Total events",  value: entries.length,                                         color: "text-foreground" },
    { label: "App events",    value: entries.filter(e => e.kind === "app").length,           color: "text-success" },
    { label: "Web visits",    value: entries.filter(e => e.kind === "website").length,       color: "text-chart-2" },
    { label: "Screenshots",   value: entries.filter(e => e.kind === "screenshot").length,    color: "text-chart-4" },
  ], [entries]);

  return (
    <AppLayout title="Activity Timeline" subtitle="Unified chronological view of all agent events">
      {lightbox && <Lightbox url={lightbox.url} appName={lightbox.appName} onClose={() => setLightbox(null)} />}

      <div className="space-y-4">
        {/* Stats bar */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {stats.map(s => (
            <div key={s.label} className="bg-card border border-border rounded-xl p-3 shadow-card">
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-[11px] text-muted-foreground">{s.label}</p>
            </div>
          ))}
        </div>

        {/* Filters */}
        <div className="bg-card border border-border rounded-xl p-3 shadow-card flex flex-col sm:flex-row gap-3 items-start sm:items-center flex-wrap">
          <div className="flex gap-1.5 flex-wrap">
            {kindFilters.map(({ key, label, Icon }) => (
              <button key={key} onClick={() => setFilterKind(key)}
                className={`flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-medium transition-colors ${filterKind === key ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}>
                <Icon className="h-3 w-3" />{label}
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-border hidden sm:block" />

          <div className="flex gap-1.5 flex-wrap items-center">
            <User className="h-3.5 w-3.5 text-muted-foreground" />
            <button onClick={() => setSelectedUser("all")}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${selectedUser === "all" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}>
              All Users
            </button>
            {users.map(u => (
              <button key={u} onClick={() => setSelectedUser(u)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${selectedUser === u ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}>
                {u}
              </button>
            ))}
          </div>
        </div>

        {/* Timeline */}
        <div className="bg-card border border-border rounded-xl shadow-card overflow-hidden">
          <div className="p-4 border-b border-border flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground">Events</h3>
            <span className="text-xs text-muted-foreground">{filtered.length} shown</span>
          </div>

          <div className="p-4">
            {loading ? (
              <div className="flex flex-col items-center py-16 gap-3">
                <Loader2 className="h-6 w-6 animate-spin text-primary" />
                <p className="text-sm text-muted-foreground">Loading timeline…</p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="flex flex-col items-center py-16 text-muted-foreground">
                <Activity className="h-10 w-10 opacity-20 mb-3" />
                <p className="text-sm">No events match your filters</p>
                <p className="text-xs opacity-60 mt-1">Try adjusting the filters above</p>
              </div>
            ) : (
              <div className="space-y-6">
                {grouped.map(({ day, items }) => (
                  <div key={day}>
                    {/* Day header */}
                    <div className="flex items-center gap-3 mb-4">
                      <div className="h-px flex-1 bg-border" />
                      <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-2">{day}</span>
                      <div className="h-px flex-1 bg-border" />
                    </div>

                    {/* Events */}
                    <div className="relative">
                      <div className="absolute left-[108px] top-0 bottom-0 w-px bg-border" />
                      <div className="space-y-0">
                        {items.map((entry) => {
                          const cat = getCategory(entry);
                          const cfg = categoryConfig[cat] || categoryConfig.neutral;
                          const Icon = getKindIcon(entry);
                          const isScreenshot = entry.kind === "screenshot" && !!entry.imageUrl;

                          return (
                            <div
                              key={entry.id}
                              className="flex gap-4 group"
                              onMouseEnter={() => isScreenshot ? setHoveredScreenshot(entry.id) : undefined}
                              onMouseLeave={() => setHoveredScreenshot(null)}
                            >
                              {/* Time */}
                              <div className="w-24 shrink-0 pt-3 text-right">
                                <span className="text-xs font-mono text-muted-foreground">
                                  {new Date(entry.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                                </span>
                              </div>

                              {/* Dot */}
                              <div className="relative flex flex-col items-center">
                                <div className={`mt-3.5 h-3 w-3 rounded-full border-2 border-card z-10 shrink-0 transition-transform group-hover:scale-125 ${cfg.dot}`} />
                              </div>

                              {/* Card */}
                              <div className={`relative flex-1 mb-2 px-3 py-2 rounded-lg border transition-all ${cfg.bg} ${cfg.border} group-hover:border-primary/40 group-hover:shadow-sm ${isScreenshot ? "cursor-pointer" : ""}`}
                                onClick={() => isScreenshot && entry.imageUrl ? setLightbox({ url: entry.imageUrl, appName: entry.appName }) : undefined}>

                                <div className="flex items-center justify-between flex-wrap gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <Icon className={`h-3.5 w-3.5 shrink-0 ${cfg.color}`} />
                                    <span className="text-xs font-medium text-foreground truncate max-w-[280px]">{entry.detail}</span>
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium capitalize shrink-0 ${cfg.color} ${cfg.bg}`}>{cat}</span>
                                  </div>

                                  <div className="flex items-center gap-2">
                                    {isScreenshot && (
                                      <span className="text-[10px] text-primary font-medium flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                        <Camera className="h-3 w-3" /> view
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 mt-0.5">
                                  <p className="text-[11px] text-muted-foreground">{entry.userName}</p>
                                  <span className="text-[10px] text-muted-foreground/70">
                                    <Monitor className="h-2.5 w-2.5 inline mr-0.5" />{entry.deviceId}
                                  </span>
                                  {entry.kind === "website" && entry.domain && (
                                    <span className="text-[10px] text-chart-2 font-mono truncate max-w-[180px]">{entry.domain}</span>
                                  )}
                                  {entry.kind === "app" && entry.appName && (
                                    <span className="text-[10px] text-muted-foreground flex items-center gap-0.5">
                                      <Monitor className="h-2.5 w-2.5" />{entry.appName}
                                    </span>
                                  )}
                                </div>

                                {/* Screenshot hover preview */}
                                {isScreenshot && hoveredScreenshot === entry.id && entry.imageUrl && (
                                  <ScreenshotHover url={entry.imageUrl} appName={entry.appName} />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppLayout>
  );
};

export default ActivityPage;
