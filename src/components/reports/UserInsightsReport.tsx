import { useMemo, useState, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useDevices } from "@/hooks/useSupabaseData";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import {
  CalendarIcon, Download, LogIn, LogOut, Clock, TrendingUp, TrendingDown,
  Minus, Timer, Coffee, Zap, BarChart3, AppWindow, Loader2,
} from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell,
} from "recharts";
import { format, startOfDay, endOfDay, subDays, subMonths, isAfter, isBefore, isFuture } from "date-fns";
import type { DateRange } from "react-day-picker";

const tooltipStyle = {
  backgroundColor: "hsl(var(--card))",
  border: "1px solid hsl(var(--border))",
  borderRadius: "8px",
  fontSize: "12px",
  color: "hsl(var(--foreground))",
};

function formatHoursMin(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  return `${h}h ${m} min`;
}

function formatTimeOfDay(date: Date | null) {
  if (!date) return "--";
  return format(date, "hh:mm a");
}

type PeriodPreset = "today" | "yesterday" | "week" | "month" | "custom" | "custom_days";

export function UserInsightsReport() {
  const { profile } = useAuth();
  const { data: devices } = useDevices();
  const [filterDevice, setFilterDevice] = useState("all");
  const [preset, setPreset] = useState<PeriodPreset>("week");
  const [customDays, setCustomDays] = useState(14);
  const [dateRange, setDateRange] = useState<DateRange | undefined>({
    from: subDays(new Date(), 7),
    to: new Date(),
  });
  const reportRef = useRef<HTMLDivElement>(null);

  const companyId = profile?.company_id;

  const { from: rangeFrom, to: rangeTo } = useMemo(() => {
    const now = new Date();
    switch (preset) {
      case "today":
        return { from: startOfDay(now), to: now };
      case "yesterday":
        return { from: startOfDay(subDays(now, 1)), to: endOfDay(subDays(now, 1)) };
      case "week":
        return { from: startOfDay(subDays(now, 7)), to: now };
      case "month":
        return { from: startOfDay(subMonths(now, 1)), to: now };
      case "custom_days":
        return { from: startOfDay(subDays(now, customDays)), to: now };
      case "custom":
        return { from: dateRange?.from ?? subDays(now, 7), to: dateRange?.to ?? now };
      default:
        return { from: subDays(now, 7), to: now };
    }
  }, [preset, dateRange, customDays]);

  const startTs = Math.floor(rangeFrom.getTime() / 1000);
  const endTs = Math.floor(rangeTo.getTime() / 1000);
  const dateKey = `${startTs}-${endTs}`;
  const dayCount = Math.max(1, Math.ceil((rangeTo.getTime() - rangeFrom.getTime()) / 86400000));

  // Fetch events
  const { data: events = [], isLoading: eventsLoading } = useQuery({
    queryKey: ["ui-events", companyId, dateKey, filterDevice],
    queryFn: async () => {
      let q = supabase
        .from("events")
        .select("ts, type, data, device_id, username")
        .gte("ts", startTs)
        .lte("ts", endTs)
        .order("ts", { ascending: true });
      if (filterDevice !== "all") q = q.eq("device_id", filterDevice);
      const { data, error } = await q.limit(5000);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!companyId,
  });

  // Fetch sessions
  const { data: sessions = [], isLoading: sessionsLoading } = useQuery({
    queryKey: ["ui-sessions", companyId, dateKey, filterDevice],
    queryFn: async () => {
      let q = supabase
        .from("sessions")
        .select("login_time, logout_time, last_activity, idle_time_seconds, status, device_id")
        .gte("login_time", rangeFrom.toISOString())
        .lte("login_time", rangeTo.toISOString());
      if (filterDevice !== "all") q = q.eq("device_id", filterDevice);
      const { data, error } = await q.limit(2000);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!companyId,
  });

  // Fetch app rules for productivity
  const { data: appRules = [] } = useQuery({
    queryKey: ["ui-app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("app_rules").select("app_name, category");
      if (error) throw error;
      return data ?? [];
    },
  });

  const isLoading = eventsLoading || sessionsLoading;

  const ruleMap = useMemo(() => {
    const map = new Map<string, string>();
    appRules.forEach((r) => map.set(r.app_name.toLowerCase(), r.category));
    return map;
  }, [appRules]);

  // ───── Compute stats ─────
  const stats = useMemo(() => {
    // Login/Logout times
    const loginTimes = sessions
      .map((s) => new Date(s.login_time))
      .filter((d) => !isNaN(d.getTime()))
      .sort((a, b) => a.getTime() - b.getTime());
    const logoutTimes = sessions
      .filter((s) => s.logout_time)
      .map((s) => new Date(s.logout_time!))
      .filter((d) => !isNaN(d.getTime()))
      .sort((a, b) => b.getTime() - a.getTime());

    const firstLogin = loginTimes[0] ?? null;
    const lastLogout = logoutTimes[0] ?? null;

    // Time at work (session durations)
    let totalWorkSec = 0;
    let totalIdleSec = 0;
    sessions.forEach((s) => {
      const start = new Date(s.login_time).getTime();
      const end = s.logout_time
        ? new Date(s.logout_time).getTime()
        : s.last_activity
          ? new Date(s.last_activity).getTime()
          : start;
      totalWorkSec += Math.max(0, (end - start) / 1000);
      totalIdleSec += s.idle_time_seconds ?? 0;
    });

    // Productive / Unproductive / Neutral time
    let productiveSec = 0;
    let unproductiveSec = 0;
    let neutralSec = 0;
    const appTimeMap = new Map<string, { seconds: number; productive: number; category: string }>();

    events
      .filter((e) => e.type === "app_usage" || e.type === "web_activity")
      .forEach((e) => {
        const d = e.data as Record<string, any> | null;
        const duration = Number(d?.duration ?? d?.duration_seconds ?? 0);

        let name = "";
        if (e.type === "web_activity") {
          name = String(d?.domain || d?.url || "").toLowerCase();
          try { name = new URL(name.startsWith("http") ? name : `https://${name}`).hostname.replace(/^www\./, ""); } catch {}
        } else {
          name = String(d?.app_name ?? d?.app ?? "Unknown").toLowerCase();
        }

        const cat = ruleMap.get(name) ?? "neutral";
        if (cat === "productive") productiveSec += duration;
        else if (cat === "unproductive") unproductiveSec += duration;
        else neutralSec += duration;

        const prev = appTimeMap.get(name) ?? { seconds: 0, productive: 0, category: cat };
        appTimeMap.set(name, {
          seconds: prev.seconds + duration,
          productive: prev.productive + (cat === "productive" ? duration : 0),
          category: cat,
        });
      });

    // Extra hours (over 8h/day)
    const expectedWorkSec = dayCount * 8 * 3600;
    const extraSec = Math.max(0, totalWorkSec - expectedWorkSec);

    // App usage table
    const appTable = Array.from(appTimeMap.entries())
      .map(([name, { seconds, productive, category }]) => ({
        name: name.charAt(0).toUpperCase() + name.slice(1),
        totalHours: Math.round((seconds / 3600) * 100) / 100,
        totalSeconds: seconds,
        desktopTime: formatHoursMin(seconds),
        productiveTime: formatHoursMin(productive),
        category,
      }))
      .sort((a, b) => b.totalSeconds - a.totalSeconds)
      .slice(0, 20);

    // Business impact
    const avgIdleMinPerDay = totalIdleSec / 60 / dayCount;
    const lostWorkdaysIdle = Math.round((avgIdleMinPerDay / 480) * 100) / 100;
    const unproductiveHrs = unproductiveSec / 3600;
    const neutralHrs = neutralSec / 3600;
    const efficiencyLoss = Math.round(((unproductiveHrs + neutralHrs) / Math.max(1, dayCount) * 5) * 100) / 100;
    const staffEquiv = Math.round((avgIdleMinPerDay / (8 * 60)) * 100) / 100;

    return {
      firstLogin,
      lastLogout,
      totalWorkSec,
      totalIdleSec,
      extraSec,
      productiveSec,
      unproductiveSec,
      neutralSec,
      appTable,
      lostWorkdaysIdle,
      efficiencyLoss,
      staffEquiv,
      avgIdleMinPerDay,
      unproductiveHrs,
      neutralHrs,
    };
  }, [events, sessions, ruleMap, dayCount]);

  // ───── PDF Export ─────
  const handleExport = async () => {
    const { default: jsPDF } = await import("jspdf");
    const { default: autoTable } = await import("jspdf-autotable");

    const doc = new jsPDF({ orientation: "landscape" });
    const title = `User Insights Report — ${format(rangeFrom, "MMM d, yyyy")} to ${format(rangeTo, "MMM d, yyyy")}`;
    doc.setFontSize(16);
    doc.text(title, 14, 18);

    doc.setFontSize(10);
    const device = filterDevice === "all" ? "All Devices" : filterDevice;
    doc.text(`Device: ${device}`, 14, 26);

    // Summary
    const summaryRows = [
      ["Log-In Time", formatTimeOfDay(stats.firstLogin)],
      ["Log-Out Time", formatTimeOfDay(stats.lastLogout)],
      ["Time At Work", formatHoursMin(stats.totalWorkSec)],
      ["Productive Time", formatHoursMin(stats.productiveSec)],
      ["Unproductive Time", formatHoursMin(stats.unproductiveSec)],
      ["Neutral Time", formatHoursMin(stats.neutralSec)],
      ["Idle Time", formatHoursMin(stats.totalIdleSec)],
      ["Extra Hours", formatHoursMin(stats.extraSec)],
    ];
    autoTable(doc, {
      startY: 32,
      head: [["Metric", "Value"]],
      body: summaryRows,
      theme: "striped",
      headStyles: { fillColor: [37, 99, 235] },
      styles: { fontSize: 9 },
    });

    // App table
    if (stats.appTable.length > 0) {
      const lastY = (doc as any).lastAutoTable?.finalY ?? 80;
      autoTable(doc, {
        startY: lastY + 8,
        head: [["#", "Application", "Total Hours", "Desktop Time", "Productive Time", "Category"]],
        body: stats.appTable.map((a, i) => [
          i + 1,
          a.name,
          `${a.totalHours} Hrs`,
          a.desktopTime,
          a.productiveTime,
          a.category,
        ]),
        theme: "striped",
        headStyles: { fillColor: [37, 99, 235] },
        styles: { fontSize: 8 },
      });
    }

    // Business impact
    const impactY = (doc as any).lastAutoTable?.finalY ?? 140;
    autoTable(doc, {
      startY: impactY + 8,
      head: [["Business Impact Metric", "Value", "Explanation"]],
      body: [
        ["Lost Workdays (Idle)", `${stats.lostWorkdaysIdle}`, `Based on ${Math.round(stats.avgIdleMinPerDay)} min avg idle/day`],
        ["Weekly Work Loss", `${stats.efficiencyLoss}`, `Based on ${stats.unproductiveHrs.toFixed(1)}h unproductive + ${stats.neutralHrs.toFixed(1)}h neutral`],
        ["Upside Potential", `${stats.staffEquiv} Staff Equiv`, `Based on ${Math.round(stats.avgIdleMinPerDay)} min avg idle time`],
      ],
      theme: "striped",
      headStyles: { fillColor: [37, 99, 235] },
      styles: { fontSize: 9 },
    });

    doc.save(`user-insights-${format(rangeFrom, "yyyy-MM-dd")}-to-${format(rangeTo, "yyyy-MM-dd")}.pdf`);
  };

  const deviceOptions = useMemo(() => {
    return (devices ?? []).map((d) => ({
      id: d.device_id,
      label: `${d.device_id}${d.username ? ` (${d.username})` : ""}`,
    }));
  }, [devices]);

  // Business impact chart data
  const impactCharts = [
    {
      title: "Lost Workdays",
      value: stats.lostWorkdaysIdle,
      label: `${stats.lostWorkdaysIdle} Lost Workdays`,
      sub: `Based on ${Math.round(stats.avgIdleMinPerDay)} min avg idle time`,
      color: "hsl(217 91% 60%)",
    },
    {
      title: "Weekly Work Loss",
      value: stats.efficiencyLoss,
      label: `${stats.efficiencyLoss} Lost Workdays`,
      sub: `Based on ${stats.unproductiveHrs.toFixed(1)}h unproductive and ${stats.neutralHrs.toFixed(1)}h neutral`,
      color: "hsl(38 92% 50%)",
    },
    {
      title: "Upside Potential",
      value: stats.staffEquiv,
      label: `${stats.staffEquiv} Staff Equivalent`,
      sub: `Based on ${Math.round(stats.avgIdleMinPerDay)} min avg idle time`,
      color: "hsl(217 91% 60%)",
    },
  ];

  const statCards = [
    { label: "Log-In Time", value: formatTimeOfDay(stats.firstLogin), icon: LogIn, bg: "bg-orange-100 dark:bg-orange-950/40", text: "text-orange-600 dark:text-orange-400", iconBg: "bg-orange-500" },
    { label: "Time At Work", value: formatHoursMin(stats.totalWorkSec), icon: Clock, bg: "bg-sky-100 dark:bg-sky-950/40", text: "text-sky-600 dark:text-sky-400", iconBg: "bg-sky-500" },
    { label: "Extra Hours", value: formatHoursMin(stats.extraSec), icon: Zap, bg: "bg-purple-100 dark:bg-purple-950/40", text: "text-purple-600 dark:text-purple-400", iconBg: "bg-purple-500" },
    { label: "Neutral Hours", value: formatHoursMin(stats.neutralSec), icon: Minus, bg: "bg-emerald-100 dark:bg-emerald-950/40", text: "text-emerald-600 dark:text-emerald-400", iconBg: "bg-emerald-500" },
    { label: "Productive Time", value: formatHoursMin(stats.productiveSec), icon: TrendingUp, bg: "bg-green-100 dark:bg-green-950/40", text: "text-green-600 dark:text-green-400", iconBg: "bg-green-500" },
    { label: "Idle Time", value: formatHoursMin(stats.totalIdleSec), icon: Coffee, bg: "bg-yellow-100 dark:bg-yellow-950/40", text: "text-yellow-600 dark:text-yellow-400", iconBg: "bg-yellow-500" },
    { label: "Unproductive Time", value: formatHoursMin(stats.unproductiveSec), icon: TrendingDown, bg: "bg-pink-100 dark:bg-pink-950/40", text: "text-pink-600 dark:text-pink-400", iconBg: "bg-pink-500" },
    { label: "Log-Out Time", value: formatTimeOfDay(stats.lastLogout), icon: LogOut, bg: "bg-rose-100 dark:bg-rose-950/40", text: "text-rose-600 dark:text-rose-400", iconBg: "bg-rose-500" },
  ];

  const categoryColor = (cat: string) => {
    switch (cat) {
      case "productive": return "text-success";
      case "unproductive": return "text-destructive";
      default: return "text-muted-foreground";
    }
  };

  return (
    <div className="space-y-6" ref={reportRef}>
      {/* ── Filters ── */}
      <div className="glass-card rounded-xl p-5">
        <div className="flex flex-wrap items-end gap-4">
          {/* Device Filter */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">Device</label>
            <Select value={filterDevice} onValueChange={setFilterDevice}>
              <SelectTrigger className="w-[220px] h-9">
                <SelectValue placeholder="All Devices" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Devices</SelectItem>
                {deviceOptions.map((d) => (
                  <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Period Preset */}
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">Period</label>
            <Select value={preset} onValueChange={(v) => setPreset(v as PeriodPreset)}>
              <SelectTrigger className="w-[160px] h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="today">Today</SelectItem>
                <SelectItem value="yesterday">Yesterday</SelectItem>
                <SelectItem value="week">Last 7 Days</SelectItem>
                <SelectItem value="month">Last 30 Days</SelectItem>
                <SelectItem value="custom_days">Custom Days</SelectItem>
                <SelectItem value="custom">Custom Range</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Custom Days Input */}
          {preset === "custom_days" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Number of Days</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={365}
                  value={customDays}
                  onChange={(e) => setCustomDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
                  className="flex h-9 w-[80px] rounded-md border border-input bg-background px-3 py-1 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <span className="text-xs text-muted-foreground">days</span>
                <div className="flex gap-1">
                  {[3, 14, 60, 90].map((d) => (
                    <Button
                      key={d}
                      variant={customDays === d ? "default" : "outline"}
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setCustomDays(d)}
                    >
                      {d}d
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Custom Date Range */}
          {preset === "custom" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Date Range <span className="text-destructive">*</span></label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="h-9 gap-1.5 text-xs font-medium min-w-[220px] justify-start">
                    <CalendarIcon className="h-3.5 w-3.5" />
                    {dateRange?.from && dateRange?.to
                      ? `${format(dateRange.from, "dd-MMM-yyyy")} to ${format(dateRange.to, "dd-MMM-yyyy")}`
                      : "Select range"}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="range"
                    selected={dateRange}
                    onSelect={setDateRange}
                    disabled={(date) => isFuture(date)}
                    numberOfMonths={2}
                    className="pointer-events-auto p-3"
                  />
                </PopoverContent>
              </Popover>
            </div>
          )}

          {/* Date display */}
          <div className="flex items-center gap-2 ml-auto">
            <Badge variant="secondary" className="h-7 px-2.5 text-[11px] font-mono">
              {format(rangeFrom, "dd-MMM-yyyy")} to {format(rangeTo, "dd-MMM-yyyy")}
            </Badge>
            <Button size="sm" className="h-9 gap-1.5" onClick={handleExport} disabled={isLoading}>
              <Download className="h-3.5 w-3.5" />
              Export PDF
            </Button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          {/* ── Stat Cards ── */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {statCards.map((card) => (
              <div key={card.label} className={`rounded-xl p-4 ${card.bg} relative overflow-hidden`}>
                <div className="flex items-center justify-between">
                  <span className={`text-xs font-semibold ${card.text}`}>{card.label}</span>
                  <div className={`flex h-8 w-8 items-center justify-center rounded-full ${card.iconBg} text-white`}>
                    <card.icon className="h-4 w-4" />
                  </div>
                </div>
                <p className={`mt-2 text-xl font-bold ${card.text} tabular-nums`}>{card.value}</p>
              </div>
            ))}
          </div>

          {/* ── Business Impact ── */}
          <div className="glass-card rounded-xl overflow-hidden">
            <div className="border-b border-border/50 bg-primary/5 px-5 py-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <BarChart3 className="h-4 w-4 text-primary" />
                Business Impact
              </h3>
            </div>
            <div className="grid grid-cols-1 gap-6 p-5 md:grid-cols-3">
              {impactCharts.map((chart) => (
                <div key={chart.title} className="text-center space-y-3">
                  <h4 className="text-sm font-semibold text-foreground">{chart.title}</h4>
                  <div className="h-[160px]">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={[{ name: chart.title, value: chart.value }]} margin={{ top: 10, bottom: 10 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                        <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 9, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                        <Tooltip contentStyle={tooltipStyle} />
                        <Bar dataKey="value" radius={[6, 6, 0, 0]} maxBarSize={60}>
                          <Cell fill={chart.color} />
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <p className="text-sm font-bold text-foreground">{chart.label}</p>
                  <p className="text-[10px] text-muted-foreground leading-tight">({chart.sub})</p>
                </div>
              ))}
            </div>
          </div>

          {/* ── Application Usage Table ── */}
          <div className="glass-card rounded-xl overflow-hidden">
            <div className="border-b border-border/50 px-5 py-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <AppWindow className="h-4 w-4 text-primary" />
                Application Usage
              </h3>
            </div>
            {stats.appTable.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">No application data for selected period</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-border/50 bg-primary text-primary-foreground">
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Sr. No.</th>
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Application Name</th>
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Total Time</th>
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Desktop Time</th>
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Productive</th>
                      <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-wider">Category</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/30">
                    {stats.appTable.map((app, i) => {
                      const maxHrs = stats.appTable[0]?.totalHours ?? 1;
                      const barPct = Math.min(100, (app.totalHours / Math.max(0.01, maxHrs)) * 100);
                      return (
                        <tr key={app.name} className="hover:bg-accent/30 transition-colors">
                          <td className="px-4 py-3 text-sm text-muted-foreground tabular-nums">{i + 1}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-[10px] font-bold text-muted-foreground">
                                {app.name.slice(0, 2).toUpperCase()}
                              </div>
                              <span className="text-sm font-medium text-foreground">{app.name}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-24 rounded-full bg-accent overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-warning"
                                  style={{ width: `${barPct}%` }}
                                />
                              </div>
                              <span className="text-xs text-muted-foreground tabular-nums">{app.totalHours} Hrs</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-sm text-foreground tabular-nums">{app.desktopTime}</td>
                          <td className="px-4 py-3 text-sm text-foreground tabular-nums">{app.productiveTime}</td>
                          <td className="px-4 py-3">
                            <Badge variant="outline" className={`text-[10px] capitalize ${categoryColor(app.category)}`}>
                              {app.category}
                            </Badge>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
