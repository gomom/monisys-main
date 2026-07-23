import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { useState, useMemo, useRef } from "react";
import { format, subDays, subWeeks, subMonths, startOfDay, endOfDay } from "date-fns";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, AreaChart, Area, RadialBarChart, RadialBar,
} from "recharts";
import {
  TrendingUp, TrendingDown, BarChart3, Users, Monitor, Clock,
  FileDown, CalendarDays, Filter, Search, Activity, Zap,
  Globe, HardDrive, Usb, ChevronDown, X,
} from "lucide-react";
import { SmartInsights } from "@/components/dashboard/SmartInsights";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

// ── Date presets ──
const DATE_PRESETS = [
  { label: "1 Day", value: "1d", fn: () => subDays(new Date(), 1) },
  { label: "1 Week", value: "1w", fn: () => subWeeks(new Date(), 1) },
  { label: "2 Weeks", value: "2w", fn: () => subWeeks(new Date(), 2) },
  { label: "1 Month", value: "1m", fn: () => subMonths(new Date(), 1) },
];

// ── Hooks ──
function useProductivityData(startDate: Date, endDate: Date) {
  const startTs = Math.floor(startDate.getTime() / 1000);
  const endTs = Math.floor(endDate.getTime() / 1000);

  const events = useQuery({
    queryKey: ["prod-events", startTs, endTs],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .gte("ts", startTs)
        .lte("ts", endTs)
        .order("ts", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data;
    },
  });

  const sessions = useQuery({
    queryKey: ["prod-sessions", startDate.toISOString(), endDate.toISOString()],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sessions")
        .select("*")
        .gte("login_time", startDate.toISOString())
        .lte("login_time", endDate.toISOString())
        .order("login_time", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const appRules = useQuery({
    queryKey: ["prod-app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("app_rules").select("*");
      if (error) throw error;
      return data;
    },
  });

  const devices = useQuery({
    queryKey: ["prod-devices"],
    queryFn: async () => {
      const { data, error } = await supabase.from("devices").select("*");
      if (error) throw error;
      return data;
    },
  });

  return {
    events: events.data ?? [],
    sessions: sessions.data ?? [],
    appRules: appRules.data ?? [],
    devices: devices.data ?? [],
    isLoading: events.isLoading || sessions.isLoading,
  };
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function getSessionDuration(s: { login_time: string; logout_time: string | null; last_activity?: string | null; status?: string }) {
  const start = new Date(s.login_time).getTime();
  const endStr = s.logout_time ?? (s.status !== "active" && s.last_activity ? s.last_activity : null);
  const end = endStr ? new Date(endStr).getTime() : Date.now();
  return Math.floor((end - start) / 1000);
}

// ── Main Component ──
const ProductivityPage = () => {
  const [datePreset, setDatePreset] = useState("1w");
  const [customStart, setCustomStart] = useState<Date | undefined>();
  const [customEnd, setCustomEnd] = useState<Date | undefined>();
  const [userFilter, setUserFilter] = useState<string[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const reportRef = useRef<HTMLDivElement>(null);

  // Compute date range
  const { startDate, endDate } = useMemo(() => {
    if (datePreset === "custom" && customStart && customEnd) {
      return { startDate: startOfDay(customStart), endDate: endOfDay(customEnd) };
    }
    const preset = DATE_PRESETS.find((p) => p.value === datePreset);
    return {
      startDate: startOfDay(preset ? preset.fn() : subWeeks(new Date(), 1)),
      endDate: endOfDay(new Date()),
    };
  }, [datePreset, customStart, customEnd]);

  const { events, sessions, appRules, devices, isLoading } = useProductivityData(startDate, endDate);

  // Build app category map
  const appCategoryMap = useMemo(() => {
    const map: Record<string, string> = {};
    appRules.forEach((r) => { map[r.app_name.toLowerCase()] = r.category; });
    return map;
  }, [appRules]);

  // Unique users & devices
  const allUsers = useMemo(() => {
    const set = new Set<string>();
    events.forEach((e) => { if (e.username) set.add(e.username); });
    sessions.forEach((s) => { if (s.username) set.add(s.username); });
    return Array.from(set).sort();
  }, [events, sessions]);

  const allDevices = useMemo(() => {
    const set = new Set<string>();
    events.forEach((e) => set.add(e.device_id));
    sessions.forEach((s) => set.add(s.device_id));
    return Array.from(set).sort();
  }, [events, sessions]);

  // Filter events & sessions
  const filteredEvents = useMemo(() => {
    let list = events;
    if (userFilter.length) list = list.filter((e) => userFilter.includes(e.username ?? ""));
    if (deviceFilter.length) list = list.filter((e) => deviceFilter.includes(e.device_id));
    return list;
  }, [events, userFilter, deviceFilter]);

  const filteredSessions = useMemo(() => {
    let list = sessions;
    if (userFilter.length) list = list.filter((s) => userFilter.includes(s.username ?? ""));
    if (deviceFilter.length) list = list.filter((s) => deviceFilter.includes(s.device_id));
    return list;
  }, [sessions, userFilter, deviceFilter]);

  // ── Analytics ──
  const analytics = useMemo(() => {
    const appEvents = filteredEvents.filter((e) => e.type === "app_usage");
    const fileEvents = filteredEvents.filter((e) => e.type === "file");
    const webEvents = filteredEvents.filter((e) => e.type === "web_activity");
    const idleEvents = filteredEvents.filter((e) => e.type === "idle");

    // Helper to extract name from any app/web event
    const getEventName = (e: typeof filteredEvents[0]) => {
      const d = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>;
      if (e.type === "web_activity") {
        return String(d.domain || d.url || d.title || "Unknown Website").toLowerCase();
      }
      return String(d.app_name || d.name || d.app || "Unknown");
    };

    // Combine app + web events for productivity analysis
    const usageEvents = [...appEvents, ...webEvents];

    // App/Web time distribution
    const appTime: Record<string, number> = {};
    const appCategory: Record<string, { productive: number; neutral: number; unproductive: number }> = {};
    usageEvents.forEach((e) => {
      const d = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>;
      const name = getEventName(e);
      const dur = Number(d.duration || d.time_spent || d.active_seconds || 60);
      appTime[name] = (appTime[name] || 0) + dur;
      const cat = appCategoryMap[name.toLowerCase()] || "neutral";
      if (!appCategory[cat]) appCategory[cat] = { productive: 0, neutral: 0, unproductive: 0 };
      appCategory[cat][cat as keyof typeof appCategory[string]] += dur;
    });

    const productiveTime = Object.entries(appTime).reduce((sum, [name, dur]) => {
      return sum + (appCategoryMap[name.toLowerCase()] === "productive" ? dur : 0);
    }, 0);
    const unproductiveTime = Object.entries(appTime).reduce((sum, [name, dur]) => {
      return sum + (appCategoryMap[name.toLowerCase()] === "unproductive" ? dur : 0);
    }, 0);
    const neutralTime = Object.entries(appTime).reduce((sum, [name, dur]) => {
      return sum + ((appCategoryMap[name.toLowerCase()] || "neutral") === "neutral" ? dur : 0);
    }, 0);
    const totalAppTime = productiveTime + unproductiveTime + neutralTime;
    const productivityScore = totalAppTime > 0 ? Math.round((productiveTime / totalAppTime) * 100) : 0;

    // Session stats
    const totalSessionTime = filteredSessions.reduce((s, sess) => s + getSessionDuration(sess), 0);
    const totalIdleTime = filteredSessions.reduce((s, sess) => s + (sess.idle_time_seconds ?? 0), 0);
    const activeTime = Math.max(0, totalSessionTime - totalIdleTime);

    // Per-user scores
    const userStats: Record<string, { total: number; productive: number; sessions: number; activeTime: number; idleTime: number }> = {};
    usageEvents.forEach((e) => {
      const u = e.username ?? "Unknown";
      if (!userStats[u]) userStats[u] = { total: 0, productive: 0, sessions: 0, activeTime: 0, idleTime: 0 };
      const d = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>;
      const name = getEventName(e);
      const dur = Number(d.duration || d.time_spent || d.active_seconds || 60);
      userStats[u].total += dur;
      if (appCategoryMap[name.toLowerCase()] === "productive") userStats[u].productive += dur;
    });
    filteredSessions.forEach((s) => {
      const u = s.username ?? "Unknown";
      if (!userStats[u]) userStats[u] = { total: 0, productive: 0, sessions: 0, activeTime: 0, idleTime: 0 };
      userStats[u].sessions++;
      userStats[u].activeTime += Math.max(0, getSessionDuration(s) - (s.idle_time_seconds ?? 0));
      userStats[u].idleTime += s.idle_time_seconds ?? 0;
    });

    // Daily trend
    const dayMap: Record<string, { productive: number; unproductive: number; neutral: number; total: number }> = {};
    usageEvents.forEach((e) => {
      const day = format(new Date(e.ts * 1000), "MMM dd");
      if (!dayMap[day]) dayMap[day] = { productive: 0, unproductive: 0, neutral: 0, total: 0 };
      const d = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>;
      const name = getEventName(e);
      const dur = Number(d.duration || d.time_spent || d.active_seconds || 60);
      const cat = appCategoryMap[name.toLowerCase()] || "neutral";
      dayMap[day][cat as keyof Omit<typeof dayMap[string], "total">] += dur;
      dayMap[day].total += dur;
    });
    const dailyTrend = Object.entries(dayMap)
      .map(([day, v]) => ({ day, ...v, score: v.total > 0 ? Math.round((v.productive / v.total) * 100) : 0 }))
      .sort((a, b) => new Date(a.day).getTime() - new Date(b.day).getTime());

    // Top apps
    const topApps = Object.entries(appTime)
      .map(([name, duration]) => ({ name, duration, category: appCategoryMap[name.toLowerCase()] || "neutral" }))
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 10);

    // Per-device stats
    const deviceStats: Record<string, { events: number; sessions: number; activeTime: number }> = {};
    filteredEvents.forEach((e) => {
      if (!deviceStats[e.device_id]) deviceStats[e.device_id] = { events: 0, sessions: 0, activeTime: 0 };
      deviceStats[e.device_id].events++;
    });
    filteredSessions.forEach((s) => {
      if (!deviceStats[s.device_id]) deviceStats[s.device_id] = { events: 0, sessions: 0, activeTime: 0 };
      deviceStats[s.device_id].sessions++;
      deviceStats[s.device_id].activeTime += Math.max(0, getSessionDuration(s) - (s.idle_time_seconds ?? 0));
    });

    return {
      productivityScore,
      productiveTime,
      unproductiveTime,
      neutralTime,
      totalAppTime,
      totalSessionTime,
      activeTime,
      totalIdleTime,
      totalEvents: filteredEvents.length,
      appEvents: appEvents.length,
      fileEvents: fileEvents.length,
      webEvents: webEvents.length,
      idleEvents: idleEvents.length,
      userStats,
      dailyTrend,
      topApps,
      deviceStats,
    };
  }, [filteredEvents, filteredSessions, appCategoryMap]);

  // ── PDF Export ──
  const exportPDF = async () => {
    toast.info("Generating PDF report…");
    try {
      const { default: jsPDF } = await import("jspdf");
      const { default: autoTable } = await import("jspdf-autotable");
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const pageW = doc.internal.pageSize.getWidth();
      const margin = 14;
      let y = 14;

      // Title
      doc.setFontSize(16);
      doc.setTextColor(30);
      doc.text("Productivity Analysis Report", margin, y);
      y += 7;
      doc.setFontSize(9);
      doc.setTextColor(120);
      doc.text(`Period: ${format(startDate, "PPP")} — ${format(endDate, "PPP")}`, margin, y);
      doc.text(`Generated: ${new Date().toLocaleString()}`, pageW - margin, y, { align: "right" });
      y += 4;
      doc.setDrawColor(200);
      doc.line(margin, y, pageW - margin, y);
      y += 8;

      // KPI Summary
      doc.setFontSize(12);
      doc.setTextColor(30);
      doc.text("Summary", margin, y);
      y += 6;
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [["Metric", "Value"]],
        body: [
          ["Productivity Score", `${analytics.productivityScore}%`],
          ["Productive Time", formatDuration(analytics.productiveTime)],
          ["Unproductive Time", formatDuration(analytics.unproductiveTime)],
          ["Neutral Time", formatDuration(analytics.neutralTime)],
          ["Total Session Time", formatDuration(analytics.totalSessionTime)],
          ["Active Time", formatDuration(analytics.activeTime)],
          ["Idle Time", formatDuration(analytics.totalIdleTime)],
          ["Total Events", String(analytics.totalEvents)],
          ["App Events", String(analytics.appEvents)],
          ["Web Events", String(analytics.webEvents)],
          ["File Events", String(analytics.fileEvents)],
        ],
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        columnStyles: { 0: { fontStyle: "bold" } },
      });
      y = (doc as any).lastAutoTable.finalY + 10;

      // Top Apps
      if (analytics.topApps.length > 0) {
        if (y > 240) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Top Applications", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Application", "Duration", "Category"]],
          body: analytics.topApps.map((a) => [a.name, formatDuration(a.duration), a.category]),
          styles: { fontSize: 8, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
      }

      // User Breakdown
      const userEntries = Object.entries(analytics.userStats);
      if (userEntries.length > 0) {
        if (y > 240) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("User Breakdown", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["User", "Score", "Productive", "Active Time", "Idle Time", "Sessions"]],
          body: userEntries
            .sort(([, a], [, b]) => (b.total > 0 ? b.productive / b.total : 0) - (a.total > 0 ? a.productive / a.total : 0))
            .map(([user, s]) => {
              const score = s.total > 0 ? Math.round((s.productive / s.total) * 100) : 0;
              return [user, `${score}%`, formatDuration(s.productive), formatDuration(s.activeTime), formatDuration(s.idleTime), String(s.sessions)];
            }),
          styles: { fontSize: 8, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
      }

      // Device Stats
      const deviceEntries = Object.entries(analytics.deviceStats);
      if (deviceEntries.length > 0) {
        if (y > 240) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Device Statistics", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Device", "Events", "Sessions", "Active Time"]],
          body: deviceEntries
            .sort(([, a], [, b]) => b.activeTime - a.activeTime)
            .map(([deviceId, s]) => [deviceId, String(s.events), String(s.sessions), formatDuration(s.activeTime)]),
          styles: { fontSize: 7, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
      }

      // Footer
      const totalPages = doc.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setFontSize(7);
        doc.setTextColor(150);
        doc.text(`Productivity Report — Page ${i}/${totalPages}`, pageW / 2, doc.internal.pageSize.getHeight() - 6, { align: "center" });
      }

      doc.save(`productivity-report-${format(startDate, "yyyy-MM-dd")}-to-${format(endDate, "yyyy-MM-dd")}.pdf`);
      toast.success("PDF report generated");
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate PDF");
    }
  };

  const exportCSV = () => {
    const headers = ["User", "Score%", "Productive Time", "Unproductive Time", "Active Time", "Idle Time", "Sessions"];
    const csvRows = Object.entries(analytics.userStats)
      .sort(([, a], [, b]) => (b.total > 0 ? (b.productive / b.total) : 0) - (a.total > 0 ? (a.productive / a.total) : 0))
      .map(([user, s]) => {
        const score = s.total > 0 ? Math.round((s.productive / s.total) * 100) : 0;
        return [user, score, formatDuration(s.productive), formatDuration(s.total - s.productive), formatDuration(s.activeTime), formatDuration(s.idleTime), s.sessions].map(v => `"${v}"`).join(",");
      });
    const csv = [headers.map(h => `"${h}"`).join(","), ...csvRows].join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `productivity-${format(startDate, "yyyy-MM-dd")}-to-${format(endDate, "yyyy-MM-dd")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("CSV exported");
  };

  const CHART_COLORS = {
    productive: "hsl(142 76% 36%)",
    unproductive: "hsl(0 84% 60%)",
    neutral: "hsl(38 92% 50%)",
  };

  const pieData = [
    { name: "Productive", value: analytics.productiveTime, color: CHART_COLORS.productive },
    { name: "Unproductive", value: analytics.unproductiveTime, color: CHART_COLORS.unproductive },
    { name: "Neutral", value: analytics.neutralTime, color: CHART_COLORS.neutral },
  ].filter((d) => d.value > 0);

  const toggleFilter = (arr: string[], val: string, setter: (v: string[]) => void) => {
    setter(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const filteredUsers = allUsers.filter((u) => !search || u.toLowerCase().includes(search.toLowerCase()));

  return (
    <AppLayout title="Productivity Analysis" subtitle="Deep productivity insights with filtering and export">
      <div ref={reportRef} className="space-y-6">
        {/* ── Filter Bar ── */}
        <div className="glass-card rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Date presets */}
            <div className="flex items-center gap-1.5">
              <CalendarDays className="h-4 w-4 text-muted-foreground" />
              {DATE_PRESETS.map((p) => (
                <button
                  key={p.value}
                  onClick={() => setDatePreset(p.value)}
                  className={cn(
                    "px-3 py-1.5 rounded-full text-xs font-medium transition-all",
                    datePreset === p.value
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  )}
                >
                  {p.label}
                </button>
              ))}
              <button
                onClick={() => setDatePreset("custom")}
                className={cn(
                  "px-3 py-1.5 rounded-full text-xs font-medium transition-all",
                  datePreset === "custom"
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                )}
              >
                Custom
              </button>
            </div>

            {/* Custom date pickers */}
            {datePreset === "custom" && (
              <div className="flex items-center gap-2">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="text-xs">
                      {customStart ? format(customStart, "MMM dd, yyyy") : "Start date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" selected={customStart} onSelect={setCustomStart} className="p-3 pointer-events-auto" />
                  </PopoverContent>
                </Popover>
                <span className="text-xs text-muted-foreground">to</span>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="text-xs">
                      {customEnd ? format(customEnd, "MMM dd, yyyy") : "End date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" selected={customEnd} onSelect={setCustomEnd} className="p-3 pointer-events-auto" />
                  </PopoverContent>
                </Popover>
              </div>
            )}

            <div className="ml-auto flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={exportCSV}>
                <FileDown className="h-4 w-4 mr-1" /> CSV
              </Button>
              <Button size="sm" onClick={exportPDF} className="bg-primary text-primary-foreground">
                <FileDown className="h-4 w-4 mr-1" /> Report
              </Button>
            </div>
          </div>

          {/* User & Device filters */}
          <div className="flex flex-wrap gap-2">
            <div className="flex items-center gap-1.5 mr-2">
              <Users className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground font-medium">Users:</span>
            </div>
            {allUsers.map((u) => (
              <button
                key={u}
                onClick={() => toggleFilter(userFilter, u, setUserFilter)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-[11px] font-medium transition-all border",
                  userFilter.includes(u)
                    ? "bg-primary/15 text-primary border-primary/30"
                    : "bg-muted/50 text-muted-foreground border-transparent hover:bg-accent"
                )}
              >
                {u}
              </button>
            ))}
            {userFilter.length > 0 && (
              <button onClick={() => setUserFilter([])} className="text-[11px] text-muted-foreground hover:text-foreground ml-1">
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="flex items-center gap-1.5 mr-2">
              <Monitor className="h-3.5 w-3.5 text-muted-foreground" />
              <span className="text-xs text-muted-foreground font-medium">Devices:</span>
            </div>
            {allDevices.map((d) => (
              <button
                key={d}
                onClick={() => toggleFilter(deviceFilter, d, setDeviceFilter)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-[11px] font-mono font-medium transition-all border",
                  deviceFilter.includes(d)
                    ? "bg-primary/15 text-primary border-primary/30"
                    : "bg-muted/50 text-muted-foreground border-transparent hover:bg-accent"
                )}
              >
                {d.length > 16 ? d.slice(0, 16) + "…" : d}
              </button>
            ))}
            {deviceFilter.length > 0 && (
              <button onClick={() => setDeviceFilter([])} className="text-[11px] text-muted-foreground hover:text-foreground ml-1">
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* ── KPI Stats ── */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          <KPICard label="Productivity Score" value={`${analytics.productivityScore}%`} icon={<Zap className="h-4 w-4" />}
            color={analytics.productivityScore >= 70 ? "text-emerald-600 dark:text-emerald-400" : analytics.productivityScore >= 40 ? "text-amber-600 dark:text-amber-400" : "text-destructive"} />
          <KPICard label="Active Time" value={formatDuration(analytics.activeTime)} icon={<Activity className="h-4 w-4" />} />
          <KPICard label="Idle Time" value={formatDuration(analytics.totalIdleTime)} icon={<Clock className="h-4 w-4" />} color="text-amber-600 dark:text-amber-400" />
          <KPICard label="Total Events" value={String(analytics.totalEvents)} icon={<BarChart3 className="h-4 w-4" />} />
          <KPICard label="App Events" value={String(analytics.appEvents)} icon={<Globe className="h-4 w-4" />} />
          <KPICard label="File Events" value={String(analytics.fileEvents)} icon={<HardDrive className="h-4 w-4" />} />
        </div>

        {/* ── Smart Insights ── */}
        <SmartInsights
          productivityScore={analytics.productivityScore}
          productiveTime={analytics.productiveTime}
          unproductiveTime={analytics.unproductiveTime}
          neutralTime={analytics.neutralTime}
          totalAppTime={analytics.totalAppTime}
          activeTime={analytics.activeTime}
          totalIdleTime={analytics.totalIdleTime}
          totalSessionTime={analytics.totalSessionTime}
          totalEvents={analytics.totalEvents}
          appEvents={analytics.appEvents}
          fileEvents={analytics.fileEvents}
          webEvents={analytics.webEvents}
          userStats={analytics.userStats}
          dailyTrend={analytics.dailyTrend}
          topApps={analytics.topApps}
        />

        {/* ── Tabs ── */}
        <Tabs defaultValue="overview" className="space-y-4">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="users">User Breakdown</TabsTrigger>
            <TabsTrigger value="apps">App Usage</TabsTrigger>
            <TabsTrigger value="devices">Device Stats</TabsTrigger>
          </TabsList>

          {/* ── Overview ── */}
          <TabsContent value="overview" className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {/* Score Gauge */}
              <div className="glass-card rounded-xl p-6 flex flex-col items-center justify-center">
                <div className="relative w-40 h-40">
                  <ResponsiveContainer width="100%" height="100%">
                    <RadialBarChart cx="50%" cy="50%" innerRadius="65%" outerRadius="90%"
                      data={[{ value: analytics.productivityScore, fill: analytics.productivityScore >= 70 ? CHART_COLORS.productive : analytics.productivityScore >= 40 ? CHART_COLORS.neutral : CHART_COLORS.unproductive }]}
                      startAngle={90} endAngle={90 - (analytics.productivityScore / 100) * 360}>
                      <RadialBar dataKey="value" background={{ fill: "hsl(var(--muted))" }} cornerRadius={10} />
                    </RadialBarChart>
                  </ResponsiveContainer>
                  <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-3xl font-bold text-foreground">{analytics.productivityScore}%</span>
                    <span className="text-[10px] text-muted-foreground">productivity</span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-4 mt-4 text-center w-full">
                  <div>
                    <p className="text-sm font-bold text-emerald-600 dark:text-emerald-400">{formatDuration(analytics.productiveTime)}</p>
                    <p className="text-[10px] text-muted-foreground">Productive</p>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-amber-600 dark:text-amber-400">{formatDuration(analytics.neutralTime)}</p>
                    <p className="text-[10px] text-muted-foreground">Neutral</p>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-destructive">{formatDuration(analytics.unproductiveTime)}</p>
                    <p className="text-[10px] text-muted-foreground">Unproductive</p>
                  </div>
                </div>
              </div>

              {/* Time Distribution Pie */}
              <div className="glass-card rounded-xl p-4">
                <h3 className="text-sm font-semibold text-foreground mb-2">Time Distribution</h3>
                {pieData.length === 0 ? (
                  <div className="flex items-center justify-center h-48 text-sm text-muted-foreground">No app data</div>
                ) : (
                  <>
                    <ResponsiveContainer width="100%" height={200}>
                      <PieChart>
                        <Pie data={pieData} cx="50%" cy="50%" innerRadius={55} outerRadius={85} dataKey="value" paddingAngle={3}>
                          {pieData.map((d, i) => <Cell key={i} fill={d.color} />)}
                        </Pie>
                        <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, color: "hsl(var(--foreground))" }}
                          itemStyle={{ color: "hsl(var(--foreground))" }} labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                          formatter={(v: number) => formatDuration(v)} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="flex justify-center gap-4 text-[11px] text-muted-foreground">
                      {pieData.map((d) => (
                        <span key={d.name} className="flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-full" style={{ background: d.color }} />
                          {d.name}
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>

              {/* Session Utilization */}
              <div className="glass-card rounded-xl p-4 space-y-4">
                <h3 className="text-sm font-semibold text-foreground">Session Utilization</h3>
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-muted-foreground">Active vs Total</span>
                      <span className="text-foreground font-medium">
                        {analytics.totalSessionTime > 0 ? Math.round((analytics.activeTime / analytics.totalSessionTime) * 100) : 0}%
                      </span>
                    </div>
                    <div className="h-3 w-full rounded-full bg-muted overflow-hidden">
                      <div className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${analytics.totalSessionTime > 0 ? (analytics.activeTime / analytics.totalSessionTime) * 100 : 0}%` }} />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-center">
                    <div className="rounded-lg bg-muted p-3">
                      <p className="text-lg font-bold text-foreground">{formatDuration(analytics.totalSessionTime)}</p>
                      <p className="text-[10px] text-muted-foreground">Total Session</p>
                    </div>
                    <div className="rounded-lg bg-muted p-3">
                      <p className="text-lg font-bold text-foreground">{filteredSessions.length}</p>
                      <p className="text-[10px] text-muted-foreground">Sessions</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-center text-xs">
                    <div className="rounded bg-muted/60 p-2">
                      <p className="font-semibold text-foreground">{analytics.appEvents}</p>
                      <p className="text-[10px] text-muted-foreground">Apps</p>
                    </div>
                    <div className="rounded bg-muted/60 p-2">
                      <p className="font-semibold text-foreground">{analytics.webEvents}</p>
                      <p className="text-[10px] text-muted-foreground">Web</p>
                    </div>
                    <div className="rounded bg-muted/60 p-2">
                      <p className="font-semibold text-foreground">{analytics.fileEvents}</p>
                      <p className="text-[10px] text-muted-foreground">Files</p>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Daily Trend */}
            <div className="glass-card rounded-xl p-4">
              <h3 className="text-sm font-semibold text-foreground mb-3">Daily Productivity Trend</h3>
              {analytics.dailyTrend.length === 0 ? (
                <div className="flex items-center justify-center h-48 text-sm text-muted-foreground">No data for this period</div>
              ) : (
                <ResponsiveContainer width="100%" height={280}>
                  <AreaChart data={analytics.dailyTrend}>
                    <defs>
                      <linearGradient id="prodGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={CHART_COLORS.productive} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={CHART_COLORS.productive} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="unprodGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={CHART_COLORS.unproductive} stopOpacity={0.3} />
                        <stop offset="95%" stopColor={CHART_COLORS.unproductive} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                    <XAxis dataKey="day" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={35}
                      tickFormatter={(v) => formatDuration(v)} />
                    <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, color: "hsl(var(--foreground))" }}
                      itemStyle={{ color: "hsl(var(--foreground))" }} labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                      formatter={(v: number, name: string) => [formatDuration(v), name]} />
                    <Area type="monotone" dataKey="productive" stroke={CHART_COLORS.productive} fill="url(#prodGrad)" strokeWidth={2} name="Productive" />
                    <Area type="monotone" dataKey="unproductive" stroke={CHART_COLORS.unproductive} fill="url(#unprodGrad)" strokeWidth={2} name="Unproductive" />
                  </AreaChart>
                </ResponsiveContainer>
              )}
            </div>
          </TabsContent>

          {/* ── User Breakdown ── */}
          <TabsContent value="users" className="space-y-4">
            <div className="relative max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search users…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
            <div className="glass-card rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>User</TableHead>
                    <TableHead>Score</TableHead>
                    <TableHead className="hidden md:table-cell">Productive</TableHead>
                    <TableHead className="hidden md:table-cell">Active Time</TableHead>
                    <TableHead className="hidden lg:table-cell">Idle Time</TableHead>
                    <TableHead>Sessions</TableHead>
                    <TableHead>Progress</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.entries(analytics.userStats)
                    .filter(([u]) => !search || u.toLowerCase().includes(search.toLowerCase()))
                    .sort(([, a], [, b]) => (b.total > 0 ? b.productive / b.total : 0) - (a.total > 0 ? a.productive / a.total : 0))
                    .map(([user, s]) => {
                      const score = s.total > 0 ? Math.round((s.productive / s.total) * 100) : 0;
                      return (
                        <TableRow key={user}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center text-[10px] font-bold text-foreground shrink-0">
                                {user.slice(0, 2).toUpperCase()}
                              </div>
                              <span className="text-sm font-medium text-foreground">{user}</span>
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className={cn("text-sm font-bold",
                              score >= 70 ? "text-emerald-600 dark:text-emerald-400" :
                                score >= 40 ? "text-amber-600 dark:text-amber-400" : "text-destructive"
                            )}>{score}%</span>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground">{formatDuration(s.productive)}</TableCell>
                          <TableCell className="hidden md:table-cell text-xs text-muted-foreground">{formatDuration(s.activeTime)}</TableCell>
                          <TableCell className="hidden lg:table-cell text-xs text-amber-600 dark:text-amber-400">{formatDuration(s.idleTime)}</TableCell>
                          <TableCell className="text-xs">{s.sessions}</TableCell>
                          <TableCell className="w-32">
                            <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                              <div className="h-full rounded-full transition-all"
                                style={{
                                  width: `${score}%`,
                                  background: score >= 70 ? CHART_COLORS.productive : score >= 40 ? CHART_COLORS.neutral : CHART_COLORS.unproductive,
                                }} />
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  {Object.keys(analytics.userStats).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center text-sm text-muted-foreground py-8">No user data for this period</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </TabsContent>

          {/* ── App Usage ── */}
          <TabsContent value="apps" className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="glass-card rounded-xl p-4">
                <h3 className="text-sm font-semibold text-foreground mb-3">Top Applications</h3>
                {analytics.topApps.length === 0 ? (
                  <div className="flex items-center justify-center h-48 text-sm text-muted-foreground">No app data</div>
                ) : (
                  <ResponsiveContainer width="100%" height={Math.max(200, analytics.topApps.length * 36)}>
                    <BarChart data={analytics.topApps} layout="vertical" margin={{ left: 10, right: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis type="number" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickFormatter={(v) => formatDuration(v)} />
                      <YAxis type="category" dataKey="name" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} width={100} />
                      <Tooltip contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, color: "hsl(var(--foreground))" }}
                        itemStyle={{ color: "hsl(var(--foreground))" }} labelStyle={{ color: "hsl(var(--muted-foreground))" }}
                        formatter={(v: number) => formatDuration(v)} />
                      <Bar dataKey="duration" radius={[0, 4, 4, 0]}>
                        {analytics.topApps.map((a, i) => (
                          <Cell key={i} fill={CHART_COLORS[a.category as keyof typeof CHART_COLORS] || CHART_COLORS.neutral} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>

              <div className="glass-card rounded-xl p-4">
                <h3 className="text-sm font-semibold text-foreground mb-3">App List</h3>
                <div className="space-y-2 max-h-[400px] overflow-y-auto">
                  {analytics.topApps.map((app) => (
                    <div key={app.name} className="flex items-center gap-3 p-2 rounded-lg hover:bg-accent/50 transition-colors">
                      <div className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ background: CHART_COLORS[app.category as keyof typeof CHART_COLORS] || CHART_COLORS.neutral }} />
                      <span className="text-sm text-foreground flex-1 truncate">{app.name}</span>
                      <Badge variant="outline" className={cn("text-[10px]",
                        app.category === "productive" ? "border-emerald-500/30 text-emerald-600 dark:text-emerald-400" :
                          app.category === "unproductive" ? "border-destructive/30 text-destructive" :
                            "border-amber-500/30 text-amber-600 dark:text-amber-400"
                      )}>{app.category}</Badge>
                      <span className="text-xs font-mono text-muted-foreground">{formatDuration(app.duration)}</span>
                    </div>
                  ))}
                  {analytics.topApps.length === 0 && (
                    <p className="text-sm text-muted-foreground text-center py-8">No app usage data</p>
                  )}
                </div>
              </div>
            </div>
          </TabsContent>

          {/* ── Device Stats ── */}
          <TabsContent value="devices" className="space-y-4">
            <div className="glass-card rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Device</TableHead>
                    <TableHead>Events</TableHead>
                    <TableHead>Sessions</TableHead>
                    <TableHead>Active Time</TableHead>
                    <TableHead>OS</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Object.entries(analytics.deviceStats)
                    .sort(([, a], [, b]) => b.activeTime - a.activeTime)
                    .map(([deviceId, s]) => {
                      const dev = devices.find((d) => d.device_id === deviceId);
                      return (
                        <TableRow key={deviceId}>
                          <TableCell className="font-mono text-xs">{deviceId.length > 20 ? deviceId.slice(0, 20) + "…" : deviceId}</TableCell>
                          <TableCell className="text-sm">{s.events}</TableCell>
                          <TableCell className="text-sm">{s.sessions}</TableCell>
                          <TableCell className="text-sm">{formatDuration(s.activeTime)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{dev?.os ?? "—"}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className={cn("text-[10px]",
                              dev?.status === "online" ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" : "bg-muted text-muted-foreground"
                            )}>{dev?.status ?? "unknown"}</Badge>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  {Object.keys(analytics.deviceStats).length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-sm text-muted-foreground py-8">No device data</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </TabsContent>
        </Tabs>
      </div>
    </AppLayout>
  );
};

function KPICard({ label, value, icon, color }: { label: string; value: string; icon: React.ReactNode; color?: string }) {
  return (
    <div className="glass-card rounded-xl p-4">
      <div className="flex items-center gap-2 text-muted-foreground mb-1">
        {icon}
        <span className="text-[11px]">{label}</span>
      </div>
      <p className={cn("text-xl font-bold text-foreground", color)}>{value}</p>
    </div>
  );
}

export default ProductivityPage;
