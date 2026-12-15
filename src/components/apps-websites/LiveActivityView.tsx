import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useEffect, useState, useMemo, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell,
} from "recharts";
import { Monitor, Globe, Laptop, ChevronDown, Users, Clock, Activity, Zap, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { Tables } from "@/integrations/supabase/types";

const categoryColors: Record<string, string> = {
  productive: "hsl(var(--success))",
  neutral: "hsl(var(--muted-foreground))",
  unproductive: "hsl(var(--destructive))",
};

const CategoryBadge = ({ category }: { category: string }) => {
  const styles: Record<string, string> = {
    productive: "bg-success/10 text-success border-success/20",
    neutral: "bg-muted text-muted-foreground border-border",
    unproductive: "bg-destructive/10 text-destructive border-destructive/20",
  };
  return (
    <span className={`px-2 py-0.5 rounded-full text-[10px] font-medium border capitalize ${styles[category] || styles.neutral}`}>
      {category}
    </span>
  );
};

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function useAppRules() {
  return useQuery({
    queryKey: ["app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("app_rules")
        .select("app_name, category");
      if (error) throw error;
      const map: Record<string, string> = {};
      (data ?? []).forEach(r => { map[r.app_name.toLowerCase()] = r.category; });
      return map;
    },
  });
}

function useAppEvents() {
  return useQuery({
    queryKey: ["app-usage-events"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("type", "app_usage")
        .order("ts", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data;
    },
  });
}

function useWebEvents() {
  return useQuery({
    queryKey: ["web-activity-events"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("type", "web_activity")
        .order("ts", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data;
    },
  });
}

/** Body of the former AppMonitoringPage (route moved into a consolidated page). */
export function LiveActivityView() {
  const [tab, setTab] = useState<"apps" | "websites">("apps");
  const [selectedDevice, setSelectedDevice] = useState("all");
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [liveCount, setLiveCount] = useState(0);
  const [highlightedIds, setHighlightedIds] = useState<Set<string>>(new Set());
  const [liveAppEvents, setLiveAppEvents] = useState<Tables<"events">[]>([]);
  const [liveWebEvents, setLiveWebEvents] = useState<Tables<"events">[]>([]);

  const { data: appRules = {} } = useAppRules();
  const { data: appEvents } = useAppEvents();
  const { data: webEvents } = useWebEvents();
  const { profile } = useAuth();

  // Auto-register new apps to app_rules
  useEffect(() => {
    if (!appEvents || !profile?.company_id) return;
    const knownApps = new Set(Object.keys(appRules));
    const newApps = new Set<string>();
    appEvents.forEach(e => {
      const data = (e.data as Record<string, unknown>) ?? {};
      const name = String(data.app_name || data.name || data.app || "").trim();
      if (name && !knownApps.has(name.toLowerCase()) && !newApps.has(name.toLowerCase())) {
        newApps.add(name.toLowerCase());
      }
    });
    if (newApps.size > 0) {
      const inserts = Array.from(newApps).map(name => ({
        company_id: profile.company_id!,
        app_name: name,
        category: "neutral",
      }));
      supabase.from("app_rules").upsert(inserts, { onConflict: "company_id,app_name", ignoreDuplicates: true }).then();
    }
  }, [appEvents, appRules, profile?.company_id]);

  // Realtime
  useEffect(() => {
    const channel = supabase
      .channel("app-web-live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "events", filter: "type=eq.app_usage" }, (p) => {
        const row = p.new as Tables<"events">;
        setLiveAppEvents(prev => [row, ...prev].slice(0, 100));
        setLiveCount(c => c + 1);
        if (row?.id) {
          setHighlightedIds(prev => new Set(prev).add(p.new.id));
          setTimeout(() => setHighlightedIds(prev => { const n = new Set(prev); n.delete(p.new.id); return n; }), 2000);
        }
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "events", filter: "type=eq.web_activity" }, (p) => {
        setLiveWebEvents(prev => [p.new as Tables<"events">, ...prev].slice(0, 100));
        setLiveCount(c => c + 1);
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  // Merge live + fetched
  const allAppEvents = useMemo(() => {
    const fetched = appEvents ?? [];
    const ids = new Set(fetched.map(e => e.id));
    return [...liveAppEvents.filter(e => !ids.has(e.id)), ...fetched];
  }, [appEvents, liveAppEvents]);

  const allWebEvents = useMemo(() => {
    const fetched = webEvents ?? [];
    const ids = new Set(fetched.map(e => e.id));
    return [...liveWebEvents.filter(e => !ids.has(e.id)), ...fetched];
  }, [webEvents, liveWebEvents]);

  // Device options
  const deviceOptions = useMemo(() => {
    const all = [...allAppEvents, ...allWebEvents];
    const map = new Map<string, { device_id: string; username: string }>();
    all.forEach(e => {
      if (!map.has(e.device_id)) map.set(e.device_id, { device_id: e.device_id, username: e.username ?? "" });
    });
    return Array.from(map.values());
  }, [allAppEvents, allWebEvents]);

  // Filtered app logs
  const filteredAppLogs = useMemo(() => {
    return allAppEvents.filter(e => {
      if (selectedDevice !== "all" && e.device_id !== selectedDevice) return false;
      if (search) {
        const d = (e.data as Record<string, unknown>) ?? {};
        const name = String(d.app_name || d.name || d.app || "");
        const title = String(d.title || d.window_title || "");
        const user = e.username || "";
        const q = search.toLowerCase();
        return name.toLowerCase().includes(q) || title.toLowerCase().includes(q) || user.toLowerCase().includes(q);
      }
      return true;
    });
  }, [allAppEvents, selectedDevice, search]);

  // Top apps chart data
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

  // Website data
  const filteredWebLogs = useMemo(() => {
    return allWebEvents.filter(e => {
      if (selectedDevice !== "all" && e.device_id !== selectedDevice) return false;
      if (search) {
        const d = (e.data as Record<string, unknown>) ?? {};
        const title = String(d.title || d.url || "");
        return title.toLowerCase().includes(search.toLowerCase());
      }
      return true;
    });
  }, [allWebEvents, selectedDevice, search]);

  const topWebsites = useMemo(() => {
    const map: Record<string, { site: string; category: string; time: number; visits: number }> = {};
    filteredWebLogs.forEach(e => {
      const d = (e.data as Record<string, unknown>) ?? {};
      const title = String(d.title || d.url || "Unknown");
      // Extract domain-like identifier from title
      const site = title.length > 60 ? title.slice(0, 58) + "…" : title;
      if (!map[site]) map[site] = { site, category: "neutral", time: 0, visits: 0 };
      map[site].time += Number(d.duration_seconds || d.duration || 30);
      map[site].visits++;
    });
    return Object.values(map).sort((a, b) => b.time - a.time).slice(0, 15);
  }, [filteredWebLogs]);

  const chartData = tab === "apps" ? topApps : topWebsites;
  const totalTime = chartData.reduce((s, d) => s + d.time, 0);

  const selectedLabel = selectedDevice === "all"
    ? "All Devices"
    : deviceOptions.find(d => d.device_id === selectedDevice)?.device_id ?? "Unknown";

  // Stats
  const totalApps = new Set(filteredAppLogs.map(e => {
    const d = (e.data as Record<string, unknown>) ?? {};
    return String(d.app_name || d.name || d.app || "");
  }).filter(Boolean)).size;
  const totalSeconds = topApps.reduce((s, a) => s + a.time, 0);

  return (
    <>
      <div className="space-y-4">
        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Monitor className="h-4 w-4 text-primary" />
              <span className="text-xs text-muted-foreground">Total Apps</span>
            </div>
            <p className="text-2xl font-bold text-foreground">{totalApps}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Clock className="h-4 w-4 text-primary" />
              <span className="text-xs text-muted-foreground">Total Time</span>
            </div>
            <p className="text-2xl font-bold text-foreground">{formatDuration(totalSeconds)}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Activity className="h-4 w-4 text-primary" />
              <span className="text-xs text-muted-foreground">Events</span>
            </div>
            <p className="text-2xl font-bold text-foreground">{tab === "apps" ? filteredAppLogs.length : filteredWebLogs.length}</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <div className="flex items-center gap-2 mb-1">
              <Zap className="h-4 w-4 text-success" />
              <span className="text-xs text-muted-foreground">Live Updates</span>
            </div>
            <p className="text-2xl font-bold text-success">{liveCount}</p>
          </div>
        </div>

        {/* Controls */}
        <div className="bg-card border border-border rounded-xl p-3 shadow-card flex flex-col sm:flex-row gap-3 items-start sm:items-center">
          {/* Tab switcher */}
          <div className="flex gap-1 bg-muted p-1 rounded-lg">
            {[
              { key: "apps", label: "Applications", icon: Monitor },
              { key: "websites", label: "Websites", icon: Globe },
            ].map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                onClick={() => setTab(key as "apps" | "websites")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
                  tab === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3 w-3" />
                {label}
              </button>
            ))}
          </div>

          {/* Search */}
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="Search apps, titles, users..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 h-8 text-xs bg-muted border-0"
            />
          </div>

          {/* Device filter */}
          <div className="relative">
            <button
              onClick={() => setDropdownOpen(v => !v)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted text-xs font-medium text-foreground hover:bg-muted/80 transition-colors"
            >
              <Laptop className="h-3.5 w-3.5 text-primary" />
              <span className="max-w-[160px] truncate">{selectedLabel}</span>
              <ChevronDown className="h-3 w-3 text-muted-foreground" />
            </button>
            {dropdownOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setDropdownOpen(false)} />
                <div className="absolute right-0 top-full mt-1 z-20 bg-card border border-border rounded-xl shadow-lg min-w-[240px] overflow-hidden">
                  <div className="p-1">
                    <button
                      onClick={() => { setSelectedDevice("all"); setDropdownOpen(false); }}
                      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                        selectedDevice === "all" ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted/50"
                      }`}
                    >
                      <Users className="h-3.5 w-3.5" />
                      All Devices
                    </button>
                  </div>
                  {deviceOptions.length > 0 && (
                    <>
                      <div className="border-t border-border mx-2" />
                      <div className="p-1 max-h-64 overflow-y-auto">
                        {deviceOptions.map(opt => (
                          <button
                            key={opt.device_id}
                            onClick={() => { setSelectedDevice(opt.device_id); setDropdownOpen(false); }}
                            className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs transition-colors text-left ${
                              selectedDevice === opt.device_id ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted/50"
                            }`}
                          >
                            <Laptop className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <div className="min-w-0">
                              <div className="font-medium truncate">{opt.device_id}</div>
                              <div className="text-[10px] text-muted-foreground truncate">{opt.username}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        {/* Chart */}
        <div className="bg-card border border-border rounded-xl p-4 shadow-card">
          <div className="flex items-start justify-between mb-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">
                Top {tab === "apps" ? "Applications" : "Websites"} by Usage
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">Duration tracked from agent events</p>
            </div>
            {liveCount > 0 && (
              <span className="text-[10px] bg-success/10 text-success px-2 py-0.5 rounded-full font-medium border border-success/20 flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
                Live
              </span>
            )}
          </div>

          {chartData.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-64 text-muted-foreground">
              <Monitor className="h-8 w-8 opacity-20 mb-2" />
              <p className="text-sm">No data yet — waiting for agent reports</p>
            </div>
          ) : (
            <ResponsiveContainer width="100%" height={Math.max(320, chartData.length * 44)}>
              <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 40, left: 8, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                <XAxis type="number" tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis
                  type="category"
                  dataKey={tab === "apps" ? "app" : "site"}
                  tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  width={180}
                  tickFormatter={(v: string) => v.length > 24 ? v.slice(0, 22) + "…" : v}
                />
                <Tooltip
                  contentStyle={{ background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 }}
                  formatter={(v: number) => [formatDuration(v), "Time"]}
                />
                <Bar dataKey="time" radius={[0, 4, 4, 0]} barSize={22}>
                  {chartData.map((entry, i) => (
                    <Cell key={i} fill={categoryColors[entry.category] || categoryColors.neutral} fillOpacity={0.85} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>

        {/* App Activity Log */}
        {tab === "apps" && filteredAppLogs.length > 0 && (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Recent Activity Log</h3>
              <span className="text-xs text-muted-foreground">{filteredAppLogs.length} events</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {["App", "Window Title", "Device", "User", "Category", "Time"].map(h => (
                      <th key={h} className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-4 py-2.5">{h}</th>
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
                      <tr
                        key={log.id}
                        className={`border-b border-border/50 hover:bg-muted/20 transition-all duration-500 ${
                          highlightedIds.has(log.id) ? "bg-primary/15 ring-1 ring-primary/30" : ""
                        }`}
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: categoryColors[cat] || categoryColors.neutral }} />
                            <span className="text-xs font-medium text-foreground">{appName}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="text-xs text-muted-foreground truncate max-w-[200px] block">{title || "—"}</span>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="text-xs text-muted-foreground">{log.device_id?.slice(0, 18) || "—"}</span>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="text-xs text-muted-foreground">{log.username || "—"}</span>
                        </td>
                        <td className="px-4 py-2.5"><CategoryBadge category={cat} /></td>
                        <td className="px-4 py-2.5">
                          <span className="text-[10px] font-mono text-muted-foreground">
                            {new Date(log.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Website table */}
        {tab === "websites" && filteredWebLogs.length > 0 && (
          <div className="bg-card border border-border rounded-xl overflow-hidden shadow-card">
            <div className="p-4 border-b border-border flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground">Website Details</h3>
              <span className="text-xs text-muted-foreground">{topWebsites.length} sites</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {["Website / Title", "Category", "Time Used", "Visits", "% of Total"].map(h => (
                      <th key={h} className="text-left text-[11px] font-semibold text-muted-foreground uppercase tracking-wider px-4 py-2.5">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {topWebsites.map((item, i) => (
                    <tr key={i} className="border-b border-border/50 hover:bg-muted/20">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="h-2.5 w-2.5 rounded-sm shrink-0" style={{ background: categoryColors[item.category] || categoryColors.neutral }} />
                          <span className="text-xs font-medium text-foreground">{item.site}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3"><CategoryBadge category={item.category} /></td>
                      <td className="px-4 py-3">
                        <span className="text-xs font-mono text-foreground">{formatDuration(item.time)}</span>
                      </td>
                      <td className="px-4 py-3"><span className="text-xs text-muted-foreground">{item.visits}</span></td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 bg-muted rounded-full overflow-hidden">
                            <div className="h-full rounded-full" style={{ width: `${totalTime ? (item.time / totalTime) * 100 : 0}%`, background: categoryColors[item.category] || categoryColors.neutral }} />
                          </div>
                          <span className="text-[11px] text-muted-foreground">{totalTime ? Math.round((item.time / totalTime) * 100) : 0}%</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
