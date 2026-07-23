import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import React, { useEffect, useState, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell, PieChart, Pie,
} from "recharts";
import {
  Monitor, Globe, Laptop, ChevronDown, ChevronRight, Users, Clock, Activity,
  Zap, Search, ExternalLink, Filter, Eye, EyeOff, ArrowUp, ArrowDown,
  TrendingUp, LayoutGrid, List, Radio, X, Calendar,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";

/* ─── Constants ─── */
const categoryColors: Record<string, string> = {
  productive: "hsl(var(--success))",
  neutral: "hsl(var(--muted-foreground))",
  unproductive: "hsl(var(--warning))",
  danger: "hsl(var(--destructive))",
};
const catBadgeStyles: Record<string, string> = {
  productive: "bg-success/10 text-success border-success/20",
  neutral: "bg-muted text-muted-foreground border-border",
  unproductive: "bg-warning/10 text-warning border-warning/20",
  danger: "bg-destructive/15 text-destructive border-destructive/30",
};

const CategoryBadge = React.forwardRef<HTMLSpanElement, { category: string }>(
  ({ category, ...props }, ref) => (
    <span ref={ref} className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border capitalize ${catBadgeStyles[category] || catBadgeStyles.neutral}`} {...props}>
      {category}
    </span>
  )
);
CategoryBadge.displayName = "CategoryBadge";

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function extractDomain(url: string): string {
  try {
    if (!url || !url.startsWith("http")) return "";
    return new URL(url).hostname.replace(/^www\./, "");
  } catch { return ""; }
}

function timeAgo(ts: number): string {
  const diff = Math.floor(Date.now() / 1000 - ts);
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function faviconUrl(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
}

/* ─── Hooks ─── */
function useAppRules() {
  return useQuery({
    queryKey: ["app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("app_rules").select("app_name, category");
      if (error) throw error;
      const map: Record<string, string> = {};
      (data ?? []).forEach(r => { map[r.app_name.toLowerCase()] = r.category; });
      return map;
    },
  });
}

function useWebEvents(companyId: string | null | undefined, cutoffTs: number) {
  return useQuery({
    queryKey: ["web-activity-events", companyId, cutoffTs],
    queryFn: async () => {
      if (!companyId) return [];
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("company_id", companyId)
        .eq("type", "web_activity")
        .gte("ts", cutoffTs)
        .order("ts", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!companyId,
    refetchInterval: 30000,
  });
}

function useAppEvents(companyId: string | null | undefined, cutoffTs: number) {
  return useQuery({
    queryKey: ["app-usage-events", companyId, cutoffTs],
    queryFn: async () => {
      if (!companyId) return [];
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("company_id", companyId)
        .eq("type", "app_usage")
        .gte("ts", cutoffTs)
        .order("ts", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!companyId,
    refetchInterval: 30000,
  });
}

type WebSortKey = "time" | "visits" | "domain" | "recent";
type ViewMode = "analytics" | "timeline" | "live";

/* ─── Main Component ─── */
export default function AppMonitoringPage() {
  const { profile } = useAuth();
  const [tab, setTab] = useState<"apps" | "websites">("websites");
  const [viewMode, setViewMode] = useState<ViewMode>("analytics");
  const [selectedDevice, setSelectedDevice] = useState("all");
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [webSort, setWebSort] = useState<WebSortKey>("time");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [timeRange, setTimeRange] = useState("1"); // days
  const [expandedDomain, setExpandedDomain] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  const [liveCount, setLiveCount] = useState(0);
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>(new Set());
  const liveRef = useRef<HTMLDivElement>(null);

  const cutoffTs = useMemo(
    () => Math.floor(Date.now() / 1000) - parseInt(timeRange) * 86400,
    [timeRange]
  );

  const { data: appRules = {} } = useAppRules();
  const { data: webEvents } = useWebEvents(profile?.company_id, cutoffTs);
  const { data: appEvents } = useAppEvents(profile?.company_id, cutoffTs);

  const LIVE_EVENT_TYPES = new Set(["web_activity", "app_usage", "process_start"]);

  // Seed live feed with recent events on mount
  useEffect(() => {
    if (!profile?.company_id) return;
    const recentTs = Math.floor(Date.now() / 1000) - 3600; // last hour
    supabase
      .from("events")
      .select("*")
      .eq("company_id", profile.company_id)
      .in("type", Array.from(LIVE_EVENT_TYPES))
      .gte("ts", recentTs)
      .order("ts", { ascending: false })
      .limit(50)
      .then(({ data }) => {
        if (data && data.length > 0) {
          setLiveEvents(prev => prev.length === 0 ? data : prev);
        }
      });
  }, [profile?.company_id]);

  // Realtime subscription
  useEffect(() => {
    if (!profile?.company_id) return;
    const channel = supabase
      .channel("app-web-live-v2")
      .on("postgres_changes", {
        event: "INSERT", schema: "public", table: "events",
        filter: `company_id=eq.${profile.company_id}`,
      }, (p: any) => {
        const evt = p.new;
        if (!evt) return;
        if (!LIVE_EVENT_TYPES.has(evt.type)) return;
        setLiveEvents(prev => [evt, ...prev].slice(0, 200));
        setLiveCount(c => c + 1);
        if (evt.id) {
          setHighlightedIds(prev => new Set(prev).add(evt.id));
          setTimeout(() => setHighlightedIds(prev => { const n = new Set(prev); n.delete(evt.id); return n; }), 3000);
        }
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [profile?.company_id]);

  // Auto-register new domains/apps
  useEffect(() => {
    if (!webEvents || !profile?.company_id) return;
    const known = new Set(Object.keys(appRules));
    const newDomains = new Set<string>();
    webEvents.forEach(e => {
      const d = (e.data as Record<string, unknown>) ?? {};
      const domain = String(d.domain || "").toLowerCase().trim() || extractDomain(String(d.url || ""));
      if (domain && !known.has(domain) && !newDomains.has(domain)) newDomains.add(domain);
    });
    if (newDomains.size > 0) {
      supabase.from("app_rules").upsert(
        Array.from(newDomains).map(name => ({ company_id: profile.company_id!, app_name: name, category: "neutral" })),
        { onConflict: "company_id,app_name", ignoreDuplicates: true }
      ).then();
    }
  }, [webEvents, appRules, profile?.company_id]);

  useEffect(() => {
    if (!appEvents || !profile?.company_id) return;
    const known = new Set(Object.keys(appRules));
    const newApps = new Set<string>();
    appEvents.forEach(e => {
      const d = (e.data as Record<string, unknown>) ?? {};
      const name = String(d.app_name || d.name || d.app || "").trim().toLowerCase();
      if (name && !known.has(name) && !newApps.has(name)) newApps.add(name);
    });
    if (newApps.size > 0) {
      supabase.from("app_rules").upsert(
        Array.from(newApps).map(name => ({ company_id: profile.company_id!, app_name: name, category: "neutral" })),
        { onConflict: "company_id,app_name", ignoreDuplicates: true }
      ).then();
    }
  }, [appEvents, appRules, profile?.company_id]);

  // Merge live + fetched
  const allWebEvents = useMemo(() => {
    const fetched = webEvents ?? [];
    const ids = new Set(fetched.map(e => e.id));
    return [...liveEvents.filter(e => !ids.has(e.id) && e.type === "web_activity"), ...fetched];
  }, [webEvents, liveEvents]);

  const allAppEvents = useMemo(() => {
    const fetched = appEvents ?? [];
    const ids = new Set(fetched.map(e => e.id));
    return [...liveEvents.filter(e => !ids.has(e.id) && e.type === "app_usage"), ...fetched];
  }, [appEvents, liveEvents]);

  // Device options
  const deviceOptions = useMemo(() => {
    const all = [...allAppEvents, ...allWebEvents];
    const map = new Map<string, { device_id: string; username: string }>();
    all.forEach(e => {
      if (!map.has(e.device_id)) map.set(e.device_id, { device_id: e.device_id, username: e.username ?? "" });
    });
    return Array.from(map.values());
  }, [allAppEvents, allWebEvents]);

  // Filtered web events
  const filteredWebLogs = useMemo(() => {
    return allWebEvents.filter(e => {
      if (selectedDevice !== "all" && e.device_id !== selectedDevice) return false;
      const d = (e.data as Record<string, unknown>) ?? {};
      const domain = String(d.domain || "").toLowerCase().trim() || extractDomain(String(d.url || ""));
      if (categoryFilter !== "all") {
        const cat = appRules[domain] || "neutral";
        if (cat !== categoryFilter) return false;
      }
      if (search) {
        const title = String(d.title || "");
        const url = String(d.url || "");
        const q = search.toLowerCase();
        return title.toLowerCase().includes(q) || url.toLowerCase().includes(q) || domain.includes(q) || (e.username || "").toLowerCase().includes(q);
      }
      return true;
    });
  }, [allWebEvents, selectedDevice, search, categoryFilter, appRules]);

  // Filtered app events
  const filteredAppLogs = useMemo(() => {
    return allAppEvents.filter(e => {
      if (selectedDevice !== "all" && e.device_id !== selectedDevice) return false;
      const d = (e.data as Record<string, unknown>) ?? {};
      const name = String(d.app_name || d.name || d.app || "").toLowerCase();
      if (categoryFilter !== "all") {
        const cat = appRules[name] || "neutral";
        if (cat !== categoryFilter) return false;
      }
      if (search) {
        const title = String(d.title || d.window_title || "");
        const q = search.toLowerCase();
        return name.includes(q) || title.toLowerCase().includes(q) || (e.username || "").toLowerCase().includes(q);
      }
      return true;
    });
  }, [allAppEvents, selectedDevice, search, categoryFilter, appRules]);

  // Domain analytics
  const websiteAnalytics = useMemo(() => {
    const map: Record<string, {
      domain: string; category: string; totalTime: number; visits: number;
      pages: Map<string, { url: string; title: string; time: number; visits: number; lastSeen: number }>;
      browsers: Set<string>; users: Set<string>; devices: Set<string>; lastSeen: number;
    }> = {};

    filteredWebLogs.forEach(e => {
      const d = (e.data as Record<string, unknown>) ?? {};
      const url = String(d.url || "");
      const title = String(d.title || "");
      const domain = String(d.domain || "").toLowerCase().trim() || extractDomain(url);
      if (!domain) return;
      const action = String(d.action || "");
      const browser = String(d.browser || "");
      const duration = Number(d.duration_seconds || d.duration || 0);

      if (!map[domain]) {
        map[domain] = { domain, category: appRules[domain] || "neutral", totalTime: 0, visits: 0, pages: new Map(), browsers: new Set(), users: new Set(), devices: new Set(), lastSeen: 0 };
      }
      const entry = map[domain];
      if (browser) entry.browsers.add(browser);
      if (e.username) entry.users.add(e.username);
      if (e.device_id) entry.devices.add(e.device_id);
      entry.lastSeen = Math.max(entry.lastSeen, e.ts || 0);

      if (action === "active_time") {
        entry.totalTime += duration;
        entry.visits += Number(d.visits || 0);
      } else {
        if (action !== "tab_close") entry.visits++;
        const pageKey = url || title;
        if (pageKey) {
          const existing = entry.pages.get(pageKey) || { url, title, time: 0, visits: 0, lastSeen: 0 };
          existing.visits++;
          existing.time += duration || 30;
          existing.lastSeen = Math.max(existing.lastSeen, e.ts || 0);
          existing.url = url || existing.url;
          existing.title = title || existing.title;
          entry.pages.set(pageKey, existing);
        }
        entry.totalTime += duration > 0 ? duration : 30;
      }
    });

    const result = Object.values(map).map(entry => ({
      ...entry,
      browsers: Array.from(entry.browsers),
      users: Array.from(entry.users),
      devices: Array.from(entry.devices),
      topPages: Array.from(entry.pages.values()).sort((a, b) => b.visits - a.visits).slice(0, 10),
    }));

    if (webSort === "time") result.sort((a, b) => b.totalTime - a.totalTime);
    else if (webSort === "visits") result.sort((a, b) => b.visits - a.visits);
    else if (webSort === "recent") result.sort((a, b) => b.lastSeen - a.lastSeen);
    else result.sort((a, b) => a.domain.localeCompare(b.domain));

    return result;
  }, [filteredWebLogs, appRules, webSort]);

  // Top apps chart
  const topApps = useMemo(() => {
    const map: Record<string, { app: string; category: string; time: number; count: number }> = {};
    filteredAppLogs.forEach(e => {
      const d = (e.data as Record<string, unknown>) ?? {};
      const name = String(d.app_name || d.name || d.app || "Unknown");
      if (!map[name]) map[name] = { app: name, category: appRules[name.toLowerCase()] || "neutral", time: 0, count: 0 };
      map[name].time += Number(d.duration_seconds || d.duration || 60);
      map[name].count++;
    });
    return Object.values(map).sort((a, b) => b.time - a.time).slice(0, 15);
  }, [filteredAppLogs, appRules]);

  // Category breakdown for pie chart
  const categoryBreakdown = useMemo(() => {
    const data = tab === "websites" ? websiteAnalytics : topApps;
    const map: Record<string, number> = {};
    data.forEach(d => {
      const cat = d.category || "neutral";
      map[cat] = (map[cat] || 0) + ("totalTime" in d ? d.totalTime : d.time);
    });
    return Object.entries(map).map(([category, time]) => ({ category, time, fill: categoryColors[category] || categoryColors.neutral }));
  }, [tab, websiteAnalytics, topApps]);

  // Stats
  const totalApps = new Set(filteredAppLogs.map(e => { const d = (e.data as Record<string, unknown>) ?? {}; return String(d.app_name || d.name || d.app || ""); }).filter(Boolean)).size;
  const totalAppSeconds = topApps.reduce((s, a) => s + a.time, 0);
  const totalWebDomains = websiteAnalytics.length;
  const totalWebTime = websiteAnalytics.reduce((s, a) => s + a.totalTime, 0);
  const totalWebVisits = websiteAnalytics.reduce((s, a) => s + a.visits, 0);

  const selectedLabel = selectedDevice === "all"
    ? "All Devices"
    : deviceOptions.find(d => d.device_id === selectedDevice)?.device_id ?? "Unknown";

  const actionLabel = (action: string) => {
    const labels: Record<string, string> = { page_visit: "Visited", tab_open: "Opened", tab_close: "Closed", tab_switch: "Switched", window_title: "Browsing", active_time: "Active" };
    return labels[action] || action || "Visit";
  };
  const actionIcon = (action: string) => {
    if (action === "tab_open") return "🟢";
    if (action === "tab_close") return "🔴";
    if (action === "tab_switch") return "🔄";
    if (action === "page_visit") return "🌐";
    return "📄";
  };

  // Web activity timeline (non-active_time)
  const webTimeline = useMemo(() => {
    return filteredWebLogs
      .filter(e => { const d = (e.data as Record<string, unknown>) ?? {}; return String(d.action || "") !== "active_time"; })
      .slice(0, 200);
  }, [filteredWebLogs]);

  // Live feed events
  const liveFeed = useMemo(() => {
    return liveEvents
      .filter(e => {
        if (tab === "apps" && e.type !== "app_usage" && e.type !== "process_start") return false;
        if (tab === "websites" && e.type !== "web_activity") return false;
        if (selectedDevice !== "all" && e.device_id !== selectedDevice) return false;
        return true;
      })
      .slice(0, 50);
  }, [liveEvents, tab, selectedDevice]);

  return (
    <AppLayout title="APPs & Web Monitoring" subtitle="Track application and web usage across all devices in real-time">
      <div className="space-y-4">

        {/* ─── Top Stats Row ─── */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              {tab === "websites" ? <Globe className="h-4 w-4 text-primary" /> : <Monitor className="h-4 w-4 text-primary" />}
              <span className="text-[11px] text-muted-foreground">{tab === "websites" ? "Domains" : "Apps"}</span>
            </div>
            <p className="text-xl font-bold text-foreground">{tab === "websites" ? totalWebDomains : totalApps}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="h-4 w-4 text-primary" />
              <span className="text-[11px] text-muted-foreground">Total Time</span>
            </div>
            <p className="text-xl font-bold text-foreground">{formatDuration(tab === "websites" ? totalWebTime : totalAppSeconds)}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Activity className="h-4 w-4 text-primary" />
              <span className="text-[11px] text-muted-foreground">{tab === "websites" ? "Page Visits" : "Events"}</span>
            </div>
            <p className="text-xl font-bold text-foreground">{tab === "websites" ? totalWebVisits : filteredAppLogs.length}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Users className="h-4 w-4 text-primary" />
              <span className="text-[11px] text-muted-foreground">Devices</span>
            </div>
            <p className="text-xl font-bold text-foreground">{deviceOptions.length}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card relative overflow-hidden">
            <div className="flex items-center gap-2 mb-1">
              <Radio className="h-4 w-4 text-success" />
              <span className="text-[11px] text-muted-foreground">Live Feed</span>
            </div>
            <p className="text-xl font-bold text-success">{liveCount}</p>
            {liveCount > 0 && <div className="absolute top-2 right-2 h-2 w-2 rounded-full bg-success animate-pulse" />}
          </div>
        </div>

        {/* ─── Controls Bar ─── */}
        <div className="bg-card border border-border rounded-xl p-3 shadow-card space-y-3">
          <div className="flex flex-wrap gap-2 items-center">
            {/* Tab switch */}
            <div className="flex gap-1 bg-muted p-1 rounded-lg">
              {([
                { key: "apps", label: "Applications", icon: Monitor },
                { key: "websites", label: "Websites", icon: Globe },
              ] as const).map(({ key, label, icon: Icon }) => (
                <button key={key} onClick={() => setTab(key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${tab === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>

            {/* View mode */}
            <div className="flex gap-1 bg-muted p-1 rounded-lg">
              {([
                { key: "analytics", label: "Analytics", icon: LayoutGrid },
                { key: "timeline", label: "Timeline", icon: List },
                { key: "live", label: "Live", icon: Radio },
              ] as { key: ViewMode; label: string; icon: any }[]).map(({ key, label, icon: Icon }) => (
                <button key={key} onClick={() => setViewMode(key)}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-all ${viewMode === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>

            {/* Time range */}
            <div className="flex gap-1 bg-muted p-1 rounded-lg">
              {[
                { val: "1", label: "Today" },
                { val: "7", label: "7d" },
                { val: "30", label: "30d" },
                { val: "90", label: "90d" },
              ].map(({ val, label }) => (
                <button key={val} onClick={() => setTimeRange(val)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-all ${timeRange === val ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
                  {label}
                </button>
              ))}
            </div>

            {/* Search */}
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input placeholder="Search domains, URLs, titles, users..." value={search} onChange={e => setSearch(e.target.value)}
                className="pl-9 h-8 text-xs bg-muted border-0" />
              {search && <button onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2"><X className="h-3.5 w-3.5 text-muted-foreground" /></button>}
            </div>

            {/* Device filter */}
            <div className="relative">
              <button onClick={() => setDropdownOpen(v => !v)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted text-xs font-medium text-foreground hover:bg-muted/80 transition-colors">
                <Laptop className="h-3.5 w-3.5 text-primary" />
                <span className="max-w-[140px] truncate">{selectedLabel}</span>
                <ChevronDown className="h-3 w-3 text-muted-foreground" />
              </button>
              {dropdownOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setDropdownOpen(false)} />
                  <div className="absolute right-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg min-w-[240px] overflow-hidden">
                    <div className="p-1">
                      <button onClick={() => { setSelectedDevice("all"); setDropdownOpen(false); }}
                        className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${selectedDevice === "all" ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted/50"}`}>
                        <Users className="h-3.5 w-3.5" /> All Devices
                      </button>
                    </div>
                    {deviceOptions.length > 0 && (
                      <div className="border-t border-border mx-2">
                        <div className="p-1 max-h-64 overflow-y-auto">
                          {deviceOptions.map(opt => (
                            <button key={opt.device_id} onClick={() => { setSelectedDevice(opt.device_id); setDropdownOpen(false); }}
                              className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs transition-colors text-left ${selectedDevice === opt.device_id ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted/50"}`}>
                              <Laptop className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <div className="min-w-0">
                                <div className="font-medium truncate">{opt.device_id}</div>
                                {opt.username && <div className="text-[10px] text-muted-foreground truncate">{opt.username}</div>}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Category + Sort filters */}
          <div className="flex flex-wrap gap-2 items-center">
            <Filter className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-[11px] text-muted-foreground mr-1">Category:</span>
            {["all", "productive", "neutral", "unproductive", "danger"].map(cat => (
              <button key={cat} onClick={() => setCategoryFilter(cat)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-all capitalize ${
                  categoryFilter === cat
                    ? cat === "all" ? "bg-primary/10 text-primary border-primary/30" : (catBadgeStyles[cat] || "")
                    : "bg-transparent text-muted-foreground border-border hover:border-muted-foreground/50"
                }`}>
                {cat === "all" ? "All" : cat}
              </button>
            ))}

            {tab === "websites" && viewMode === "analytics" && (
              <>
                <div className="h-4 w-px bg-border mx-2" />
                <span className="text-[11px] text-muted-foreground mr-1">Sort:</span>
                {([
                  { key: "time", label: "Time ↓" },
                  { key: "visits", label: "Visits ↓" },
                  { key: "recent", label: "Recent" },
                  { key: "domain", label: "A→Z" },
                ] as { key: WebSortKey; label: string }[]).map(({ key, label }) => (
                  <button key={key} onClick={() => setWebSort(key)}
                    className={`px-2 py-1 rounded-md text-[11px] font-medium transition-all ${webSort === key ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}>
                    {label}
                  </button>
                ))}
              </>
            )}
          </div>
        </div>

        {/* ─── Analytics View ─── */}
        {viewMode === "analytics" && (
          <>
            {/* Charts row */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Bar chart */}
              <div className="lg:col-span-2 bg-card border border-border rounded-xl p-4 shadow-card">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      Top {tab === "apps" ? "Applications" : "Websites"} by Usage
                    </h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {tab === "apps" ? "Time tracked from agent events" : "Active browsing time per domain"}
                    </p>
                  </div>
                  {liveCount > 0 && (
                    <span className="text-[10px] bg-success/10 text-success px-2 py-0.5 rounded-full font-medium border border-success/20 flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" /> Live
                    </span>
                  )}
                </div>
                {(() => {
                  const chartData = tab === "apps" ? topApps : websiteAnalytics.slice(0, 15).map(s => ({ app: s.domain, site: s.domain, category: s.category, time: s.totalTime, visits: s.visits }));
                  return chartData.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-48 text-muted-foreground">
                      {tab === "apps" ? <Monitor className="h-8 w-8 opacity-20 mb-2" /> : <Globe className="h-8 w-8 opacity-20 mb-2" />}
                      <p className="text-sm">No data yet</p>
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height={Math.max(280, chartData.length * 36)}>
                      <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 40, left: 8, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                        <XAxis type="number" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v: number) => formatDuration(v)} />
                        <YAxis type="category" dataKey={tab === "apps" ? "app" : "site"} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} width={160}
                          tickFormatter={(v: string) => v.length > 22 ? v.slice(0, 20) + "…" : v} />
                        <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }}
                          formatter={(v: number) => [formatDuration(v), "Time"]} />
                        <Bar dataKey="time" radius={[0, 4, 4, 0]} barSize={20}>
                          {chartData.map((entry, i) => (
                            <Cell key={i} fill={categoryColors[entry.category] || categoryColors.neutral} fillOpacity={0.85} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  );
                })()}
              </div>

              {/* Category Pie */}
              <div className="bg-card border border-border rounded-xl p-4 shadow-card">
                <h3 className="text-sm font-semibold text-foreground mb-3">Category Breakdown</h3>
                {categoryBreakdown.length === 0 ? (
                  <div className="flex items-center justify-center h-48 text-muted-foreground text-sm">No data</div>
                ) : (
                  <>
                    <ResponsiveContainer width="100%" height={180}>
                      <PieChart>
                        <Pie data={categoryBreakdown} dataKey="time" nameKey="category" cx="50%" cy="50%"
                          innerRadius={45} outerRadius={75} paddingAngle={3} strokeWidth={0}>
                          {categoryBreakdown.map((entry, i) => (
                            <Cell key={i} fill={entry.fill} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }}
                          formatter={(v: number) => [formatDuration(v), "Time"]} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="space-y-1.5 mt-2">
                      {categoryBreakdown.map(c => {
                        const total = categoryBreakdown.reduce((s, x) => s + x.time, 0);
                        return (
                          <div key={c.category} className="flex items-center gap-2">
                            <div className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: c.fill }} />
                            <span className="text-[11px] capitalize text-foreground flex-1">{c.category}</span>
                            <span className="text-[11px] font-mono text-muted-foreground">{formatDuration(c.time)}</span>
                            <span className="text-[10px] text-muted-foreground w-8 text-right">{total ? Math.round((c.time / total) * 100) : 0}%</span>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* ── Domain/App Table ── */}
            {tab === "websites" && websiteAnalytics.length > 0 && (
              <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
                <div className="p-4 border-b border-border flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">Website Analytics by Domain</h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">Click a domain to see page-level browsing details</p>
                  </div>
                  <Badge variant="secondary" className="text-[11px]">{websiteAnalytics.length} domains</Badge>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-border bg-muted/30">
                        {["Domain", "Category", "Time", "Visits", "Users", "Browser", "Last Seen", "Share"].map(h => (
                          <th key={h} className="text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider px-4 py-2.5">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {websiteAnalytics.map(site => (
                        <>
                          <tr key={site.domain}
                            className={`border-b border-border/50 hover:bg-muted/20 cursor-pointer transition-colors ${expandedDomain === site.domain ? "bg-muted/30" : ""}`}
                            onClick={() => setExpandedDomain(expandedDomain === site.domain ? null : site.domain)}>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2.5">
                                <img src={faviconUrl(site.domain)} alt="" className="h-4 w-4 rounded-sm" onError={e => { (e.target as HTMLImageElement).style.display = "none"; }} />
                                <div className="min-w-0">
                                  <span className="text-xs font-semibold text-foreground block">{site.domain}</span>
                                  {site.topPages.length > 0 && (
                                    <span className="text-[10px] text-muted-foreground truncate block max-w-[180px]">{site.topPages[0].title || ""}</span>
                                  )}
                                </div>
                                <ChevronRight className={`h-3 w-3 text-muted-foreground transition-transform ml-1 ${expandedDomain === site.domain ? "rotate-90" : ""}`} />
                              </div>
                            </td>
                            <td className="px-4 py-2.5"><CategoryBadge category={site.category} /></td>
                            <td className="px-4 py-2.5"><span className="text-xs font-mono font-semibold text-foreground">{formatDuration(site.totalTime)}</span></td>
                            <td className="px-4 py-2.5"><span className="text-xs font-mono text-muted-foreground">{site.visits}</span></td>
                            <td className="px-4 py-2.5">
                              <div className="flex -space-x-1">
                                {site.users.slice(0, 3).map(u => (
                                  <span key={u} className="inline-flex items-center justify-center h-5 w-5 rounded-full bg-primary/10 text-primary text-[9px] font-bold border border-card">{u[0]?.toUpperCase()}</span>
                                ))}
                                {site.users.length > 3 && <span className="text-[10px] text-muted-foreground ml-1.5">+{site.users.length - 3}</span>}
                              </div>
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex gap-1">{site.browsers.map(b => <span key={b} className="text-[10px] bg-muted px-1.5 py-0.5 rounded capitalize">{b}</span>)}</div>
                            </td>
                            <td className="px-4 py-2.5"><span className="text-[10px] font-mono text-muted-foreground">{site.lastSeen ? timeAgo(site.lastSeen) : "—"}</span></td>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-1.5">
                                <div className="h-1.5 w-16 bg-muted rounded-full overflow-hidden">
                                  <div className="h-full rounded-full transition-all" style={{ width: `${totalWebTime ? (site.totalTime / totalWebTime) * 100 : 0}%`, background: categoryColors[site.category] || categoryColors.neutral }} />
                                </div>
                                <span className="text-[10px] text-muted-foreground">{totalWebTime ? Math.round((site.totalTime / totalWebTime) * 100) : 0}%</span>
                              </div>
                            </td>
                          </tr>
                          {expandedDomain === site.domain && site.topPages.length > 0 && (
                            <tr key={`${site.domain}-exp`}>
                              <td colSpan={8} className="px-0 py-0">
                                <div className="bg-muted/10 border-t border-border/30">
                                  <div className="px-6 py-2 flex items-center gap-2">
                                    <Eye className="h-3 w-3 text-muted-foreground" />
                                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold">Pages visited on {site.domain}</p>
                                  </div>
                                  {site.topPages.map((page, i) => (
                                    <div key={i} className="flex items-center gap-3 px-6 py-2 hover:bg-muted/20 border-t border-border/10">
                                      <span className="text-[10px] text-muted-foreground w-5 text-right">{i + 1}.</span>
                                      <ExternalLink className="h-3 w-3 text-muted-foreground shrink-0" />
                                      <div className="min-w-0 flex-1">
                                        <p className="text-[11px] text-foreground truncate">{page.title || "Untitled"}</p>
                                        <p className="text-[10px] text-primary/60 truncate">{page.url}</p>
                                      </div>
                                      <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-medium shrink-0">{page.visits} visits</span>
                                      <span className="text-[10px] font-mono text-muted-foreground shrink-0">{formatDuration(page.time)}</span>
                                      <span className="text-[10px] text-muted-foreground shrink-0">{page.lastSeen ? timeAgo(page.lastSeen) : ""}</span>
                                    </div>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          )}
                        </>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* App log table */}
            {tab === "apps" && filteredAppLogs.length > 0 && (
              <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
                <div className="p-4 border-b border-border flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">Application Activity Log</h3>
                  <Badge variant="secondary" className="text-[11px]">{filteredAppLogs.length} events</Badge>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-border bg-muted/30">
                        {["App", "Window Title", "Device", "User", "Category", "Time"].map(h => (
                          <th key={h} className="text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider px-4 py-2.5">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAppLogs.slice(0, 100).map(log => {
                        const d = (log.data as Record<string, unknown>) ?? {};
                        const appName = String(d.app_name || d.name || d.app || "Unknown");
                        const title = String(d.title || d.window_title || d.message || "");
                        const cat = appRules[appName.toLowerCase()] || "neutral";
                        return (
                          <tr key={log.id}
                            className={`border-b border-border/50 hover:bg-muted/20 transition-all duration-500 ${highlightedIds.has(log.id) ? "bg-primary/10 ring-1 ring-primary/20" : ""}`}>
                            <td className="px-4 py-2.5">
                              <div className="flex items-center gap-2">
                                <div className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: categoryColors[cat] || categoryColors.neutral }} />
                                <span className="text-xs font-medium text-foreground">{appName}</span>
                              </div>
                            </td>
                            <td className="px-4 py-2.5"><span className="text-xs text-muted-foreground truncate max-w-[200px] block">{title || "—"}</span></td>
                            <td className="px-4 py-2.5"><span className="text-[11px] text-muted-foreground">{log.device_id?.slice(0, 18) || "—"}</span></td>
                            <td className="px-4 py-2.5"><span className="text-[11px] text-muted-foreground">{log.username || "—"}</span></td>
                            <td className="px-4 py-2.5"><CategoryBadge category={cat} /></td>
                            <td className="px-4 py-2.5"><span className="text-[10px] font-mono text-muted-foreground">{new Date(log.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}

        {/* ─── Timeline View ─── */}
        {viewMode === "timeline" && (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="p-4 border-b border-border">
              <h3 className="text-sm font-semibold text-foreground">
                {tab === "websites" ? "Browsing Timeline" : "App Usage Timeline"}
              </h3>
              <p className="text-[11px] text-muted-foreground mt-0.5">Chronological view of all {tab === "websites" ? "web navigation" : "application usage"} events</p>
            </div>
            <ScrollArea className="h-[600px]">
              <div className="relative">
                {/* Timeline line */}
                <div className="absolute left-8 top-0 bottom-0 w-px bg-border" />

                {(tab === "websites" ? webTimeline : filteredAppLogs.slice(0, 200)).map((evt, i) => {
                  const d = (evt.data as Record<string, unknown>) ?? {};
                  const isWeb = tab === "websites";
                  const domain = isWeb ? (String(d.domain || "").toLowerCase() || extractDomain(String(d.url || ""))) : "";
                  const appName = !isWeb ? String(d.app_name || d.name || d.app || "Unknown") : "";
                  const title = String(d.title || d.window_title || "");
                  const url = String(d.url || "");
                  const action = String(d.action || "visit");
                  const browser = String(d.browser || "");
                  const cat = appRules[(isWeb ? domain : appName.toLowerCase())] || "neutral";
                  const isHighlighted = highlightedIds.has(evt.id);
                  const ts = evt.ts ? new Date(evt.ts * 1000) : null;

                  // Group separator by hour
                  const prevEvt = i > 0 ? (tab === "websites" ? webTimeline : filteredAppLogs)[i - 1] : null;
                  const prevHour = prevEvt ? new Date(prevEvt.ts * 1000).getHours() : -1;
                  const curHour = ts ? ts.getHours() : -1;
                  const showHourSep = i === 0 || curHour !== prevHour;

                  return (
                    <div key={evt.id}>
                      {showHourSep && ts && (
                        <div className="flex items-center gap-3 px-4 py-2">
                          <div className="h-4 w-4 rounded-full bg-primary/20 border-2 border-primary flex items-center justify-center relative z-10 ml-[18px]">
                            <Clock className="h-2.5 w-2.5 text-primary" />
                          </div>
                          <span className="text-[11px] font-semibold text-primary">
                            {ts.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })} — {ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>
                      )}
                      <div className={`flex items-start gap-3 px-4 py-2 hover:bg-muted/20 transition-all duration-500 ${isHighlighted ? "bg-primary/10" : ""}`}>
                        {/* Dot */}
                        <div className="flex flex-col items-center mt-1 relative z-10 ml-[18px]">
                          <div className="h-3 w-3 rounded-full border-2 shrink-0" style={{ borderColor: categoryColors[cat], background: isHighlighted ? categoryColors[cat] : "hsl(var(--card))" }} />
                        </div>
                        {/* Content */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            {isWeb && (
                              <>
                                <span className="text-[11px]">{actionIcon(action)}</span>
                                <img src={faviconUrl(domain)} alt="" className="h-3.5 w-3.5 rounded-sm" onError={e => { (e.target as HTMLImageElement).style.display = "none"; }} />
                                <span className="text-xs font-semibold text-foreground">{domain}</span>
                              </>
                            )}
                            {!isWeb && (
                              <>
                                <div className="h-3 w-3 rounded-sm" style={{ background: categoryColors[cat] }} />
                                <span className="text-xs font-semibold text-foreground">{appName}</span>
                              </>
                            )}
                            <CategoryBadge category={cat} />
                            {isWeb && browser && <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded capitalize">{browser}</span>}
                            {evt.username && <span className="text-[10px] text-muted-foreground">• {evt.username}</span>}
                          </div>
                          {title && <p className="text-[11px] text-foreground/80 truncate mt-0.5">{title}</p>}
                          {isWeb && url && <p className="text-[10px] text-primary/50 truncate">{url}</p>}
                        </div>
                        {/* Time */}
                        <div className="text-right shrink-0">
                          <span className="text-[10px] font-mono text-muted-foreground block">
                            {ts?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                          </span>
                          <span className="text-[9px] text-muted-foreground/60">{evt.device_id?.slice(0, 12)}</span>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {(tab === "websites" ? webTimeline : filteredAppLogs).length === 0 && (
                  <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
                    <List className="h-8 w-8 opacity-20 mb-2" />
                    <p className="text-sm">No events to show</p>
                  </div>
                )}
              </div>
            </ScrollArea>
          </div>
        )}

        {/* ─── Live View ─── */}
        {viewMode === "live" && (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="relative">
                  <Radio className="h-5 w-5 text-success" />
                  <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-success animate-pulse border-2 border-card" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Live Activity Feed</h3>
                  <p className="text-[11px] text-muted-foreground">Watching {tab === "websites" ? "web browsing" : "app usage"} in real-time</p>
                </div>
              </div>
              <Badge variant="outline" className="text-success border-success/30 bg-success/5 text-[11px]">
                {liveFeed.length} events captured
              </Badge>
            </div>

            <ScrollArea className="h-[500px]" ref={liveRef}>
              {liveFeed.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-24 text-muted-foreground">
                  <Radio className="h-10 w-10 opacity-20 mb-3 animate-pulse" />
                  <p className="text-sm font-medium">Waiting for live events…</p>
                  <p className="text-[11px] text-muted-foreground/60 mt-1">Events will appear here as agents report activity</p>
                </div>
              ) : (
                <div className="divide-y divide-border/30">
                  {liveFeed.map((evt, i) => {
                    const d = (evt.data as Record<string, unknown>) ?? {};
                    const isWeb = evt.type === "web_activity";
                    const domain = isWeb ? (String(d.domain || "").toLowerCase() || extractDomain(String(d.url || ""))) : "";
                    const appName = !isWeb ? String(d.app_name || d.name || d.app || "Unknown") : "";
                    const title = String(d.title || d.window_title || "");
                    const url = String(d.url || "");
                    const action = String(d.action || "");
                    const cat = appRules[(isWeb ? domain : appName.toLowerCase())] || "neutral";
                    const isNew = highlightedIds.has(evt.id);

                    return (
                      <div key={evt.id || i} className={`px-4 py-3 transition-all duration-700 ${isNew ? "bg-success/10 border-l-2 border-l-success" : "hover:bg-muted/20"}`}>
                        <div className="flex items-center gap-3">
                          {/* Live indicator */}
                          <div className={`h-2 w-2 rounded-full shrink-0 ${isNew ? "bg-success animate-pulse" : ""}`} style={{ background: isNew ? undefined : categoryColors[cat] }} />

                          {/* Favicon / App icon */}
                          {isWeb ? (
                            <img src={faviconUrl(domain)} alt="" className="h-5 w-5 rounded-sm shrink-0" onError={e => { (e.target as HTMLImageElement).style.display = "none"; }} />
                          ) : (
                            <div className="h-5 w-5 rounded-sm shrink-0 flex items-center justify-center" style={{ background: categoryColors[cat] + "33" }}>
                              <Monitor className="h-3 w-3" style={{ color: categoryColors[cat] }} />
                            </div>
                          )}

                          {/* Content */}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-foreground">{isWeb ? domain : appName}</span>
                              <CategoryBadge category={cat} />
                              {isWeb && action && <span className="text-[10px] text-muted-foreground">{actionIcon(action)} {action.replace("_", " ")}</span>}
                            </div>
                            {title && <p className="text-[11px] text-foreground/70 truncate mt-0.5">{title}</p>}
                            {isWeb && url && <p className="text-[10px] text-primary/40 truncate">{url}</p>}
                          </div>

                          {/* Meta */}
                          <div className="text-right shrink-0 space-y-0.5">
                            <span className="text-[10px] font-mono text-muted-foreground block">
                              {evt.ts ? timeAgo(evt.ts) : "just now"}
                            </span>
                            <span className="text-[9px] text-muted-foreground/50 block">{evt.username || evt.device_id?.slice(0, 10)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </div>
        )}
      </div>
    </AppLayout>
  );
}
