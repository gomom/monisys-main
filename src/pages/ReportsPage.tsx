import { AppLayout } from "@/components/layout/AppLayout";
import { useDevices, useEvents, useAlerts } from "@/hooks/useSupabaseData";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Download, Users, Monitor, AlertTriangle, Clock, BarChart3, Activity,
  Globe, Usb, FileText, TrendingUp, List, LayoutGrid, ChevronRight,
  AppWindow, Eye, Shield, CalendarDays, Filter,
} from "lucide-react";
import { useState, useMemo } from "react";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, AreaChart, Area, Legend, ComposedChart, Line,
} from "recharts";
import { format } from "date-fns";
import { toast } from "sonner";
import { FileDown } from "lucide-react";
import { UserInsightsReport } from "@/components/reports/UserInsightsReport";

const COLORS = [
  "hsl(var(--primary))", "hsl(280 67% 60%)", "hsl(var(--success))",
  "hsl(var(--warning))", "hsl(190 80% 50%)", "hsl(330 70% 55%)",
  "hsl(var(--destructive))", "hsl(45 90% 50%)",
];

const tooltipStyle = {
  backgroundColor: "hsl(var(--card))",
  border: "1px solid hsl(var(--border))",
  borderRadius: "8px",
  fontSize: "12px",
  color: "hsl(var(--foreground))",
};

type Section = "graphical" | "comprehensive" | "user-insights" | "alerts-report";

const sections: { id: Section; label: string; icon: React.ElementType }[] = [
  { id: "graphical", label: "Graphical Logs", icon: BarChart3 },
  { id: "comprehensive", label: "Comprehensive Logs", icon: List },
  { id: "user-insights", label: "User Insights", icon: Users },
  { id: "alerts-report", label: "Alerts Report", icon: Shield },
];

const ReportsPage = () => {
  const [activeSection, setActiveSection] = useState<Section>("graphical");
  const [filterUser, setFilterUser] = useState("all");
  const [filterDevice, setFilterDevice] = useState("all");
  const [period, setPeriod] = useState("week");

  const { data: events } = useEvents(undefined, 1000);
  const { data: devices } = useDevices();
  const { data: alerts } = useAlerts(true);

  const { data: sessions } = useQuery({
    queryKey: ["report-sessions"],
    queryFn: async () => {
      const { data, error } = await supabase.from("sessions").select("*").order("login_time", { ascending: false }).limit(1000);
      if (error) throw error;
      return data;
    },
  });

  const { data: usbEvents } = useQuery({
    queryKey: ["report-usb"],
    queryFn: async () => {
      const { data, error } = await supabase.from("usb_events").select("*").order("ts", { ascending: false }).limit(1000);
      if (error) throw error;
      return data;
    },
  });

  const { data: appRules } = useQuery({
    queryKey: ["report-app-rules"],
    queryFn: async () => {
      const { data, error } = await supabase.from("app_rules").select("*");
      if (error) throw error;
      return data;
    },
  });

  // Unique users & devices for filters
  const uniqueUsers = useMemo(() => {
    const set = new Set<string>();
    (events ?? []).forEach((e) => e.username && set.add(e.username));
    (sessions ?? []).forEach((s) => s.username && set.add(s.username));
    return Array.from(set).sort();
  }, [events, sessions]);

  const uniqueDevices = useMemo(() => {
    return (devices ?? []).map((d) => ({ id: d.device_id, label: `${d.device_id} (${d.username ?? "—"})` }));
  }, [devices]);

  // Period filter
  const getPeriodStart = () => {
    const now = new Date();
    if (period === "day") return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
    if (period === "week") return (now.getTime() - 7 * 86400000) / 1000;
    if (period === "month") return (now.getTime() - 30 * 86400000) / 1000;
    return 0;
  };

  // Filtered data
  const filtered = useMemo(() => {
    const periodStart = getPeriodStart();
    const fe = (events ?? []).filter((e) => {
      if (e.ts < periodStart) return false;
      if (filterUser !== "all" && e.username !== filterUser) return false;
      if (filterDevice !== "all" && e.device_id !== filterDevice) return false;
      return true;
    });
    const fa = (alerts ?? []).filter((a) => {
      if (a.ts < periodStart) return false;
      if (filterUser !== "all" && a.username !== filterUser) return false;
      if (filterDevice !== "all" && a.device_id !== filterDevice) return false;
      return true;
    });
    const fs = (sessions ?? []).filter((s) => {
      const ts = new Date(s.login_time).getTime() / 1000;
      if (ts < periodStart) return false;
      if (filterUser !== "all" && s.username !== filterUser) return false;
      if (filterDevice !== "all" && s.device_id !== filterDevice) return false;
      return true;
    });
    const fu = (usbEvents ?? []).filter((u) => {
      if (u.ts < periodStart) return false;
      if (filterUser !== "all" && u.username !== filterUser) return false;
      if (filterDevice !== "all" && u.device_id !== filterDevice) return false;
      return true;
    });
    return { events: fe, alerts: fa, sessions: fs, usb: fu };
  }, [events, alerts, sessions, usbEvents, filterUser, filterDevice, period]);

  // ─── Top Apps by time (duration-based from app_usage events) ───
  const topAppsData = useMemo(() => {
    const appMap = new Map<string, { totalSeconds: number; count: number }>();
    filtered.events
      .filter((e) => e.type === "app_usage" || e.type === "web_activity")
      .forEach((e) => {
        const d = e.data as Record<string, unknown> | null;
        const appName = String(d?.app_name ?? d?.app ?? d?.title ?? d?.name ?? "Unknown");
        const duration = Number(d?.duration ?? d?.duration_seconds ?? 0);
        const prev = appMap.get(appName) ?? { totalSeconds: 0, count: 0 };
        appMap.set(appName, { totalSeconds: prev.totalSeconds + duration, count: prev.count + 1 });
      });
    return Array.from(appMap.entries())
      .sort((a, b) => (b[1].totalSeconds || b[1].count) - (a[1].totalSeconds || a[1].count))
      .slice(0, 12)
      .map(([name, { totalSeconds, count }]) => ({
        name: name.length > 18 ? name.substring(0, 16) + "…" : name,
        fullName: name,
        hours: Math.round((totalSeconds / 3600) * 100) / 100,
        count,
        displayValue: totalSeconds > 0 ? Math.round((totalSeconds / 3600) * 100) / 100 : count,
      }));
  }, [filtered.events]);

  // Daily activity trend (grouped by date)
  const dailyTrend = useMemo(() => {
    const map = new Map<string, { events: number; alerts: number; sessions: number; apps: number }>();
    const toDay = (ts: number) => {
      const d = new Date(ts * 1000);
      return format(d, "MMM dd");
    };
    filtered.events.forEach((e) => {
      const day = toDay(e.ts);
      const prev = map.get(day) ?? { events: 0, alerts: 0, sessions: 0, apps: 0 };
      map.set(day, {
        ...prev,
        events: prev.events + 1,
        apps: e.type === "app_usage" ? prev.apps + 1 : prev.apps,
      });
    });
    filtered.alerts.forEach((a) => {
      const day = toDay(a.ts);
      const prev = map.get(day) ?? { events: 0, alerts: 0, sessions: 0, apps: 0 };
      map.set(day, { ...prev, alerts: prev.alerts + 1 });
    });
    filtered.sessions.forEach((s) => {
      const day = format(new Date(s.login_time), "MMM dd");
      const prev = map.get(day) ?? { events: 0, alerts: 0, sessions: 0, apps: 0 };
      map.set(day, { ...prev, sessions: prev.sessions + 1 });
    });
    return Array.from(map.entries()).map(([date, counts]) => ({ date, ...counts }));
  }, [filtered]);

  // Event type breakdown
  const typeData = useMemo(() => {
    const map = new Map<string, number>();
    filtered.events.forEach((e) => map.set(e.type, (map.get(e.type) ?? 0) + 1));
    return Array.from(map.entries()).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  }, [filtered.events]);

  // Top users by events
  const userBarData = useMemo(() => {
    const map = new Map<string, { events: number; apps: number; alerts: number }>();
    filtered.events.forEach((e) => {
      const u = e.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, apps: 0, alerts: 0 };
      map.set(u, { ...prev, events: prev.events + 1, apps: e.type === "app_usage" ? prev.apps + 1 : prev.apps });
    });
    filtered.alerts.forEach((a) => {
      const u = a.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, apps: 0, alerts: 0 };
      map.set(u, { ...prev, alerts: prev.alerts + 1 });
    });
    return Array.from(map.entries())
      .sort((a, b) => b[1].events - a[1].events)
      .slice(0, 10)
      .map(([user, stats]) => ({ user, ...stats }));
  }, [filtered.events, filtered.alerts]);

  // Alert severity & type breakdowns
  const severityData = useMemo(() => {
    const map = new Map<string, number>();
    filtered.alerts.forEach((a) => map.set(a.severity, (map.get(a.severity) ?? 0) + 1));
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [filtered.alerts]);

  const alertTypeData = useMemo(() => {
    const map = new Map<string, number>();
    filtered.alerts.forEach((a) => map.set(a.type, (map.get(a.type) ?? 0) + 1));
    return Array.from(map.entries()).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
  }, [filtered.alerts]);

  // USB type breakdown
  const usbTypeData = useMemo(() => {
    const map = new Map<string, number>();
    filtered.usb.forEach((u) => map.set(u.usb_device_name ?? "Unknown", (map.get(u.usb_device_name ?? "Unknown") ?? 0) + 1));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, value]) => ({ name, value }));
  }, [filtered.usb]);

  // App productivity breakdown (includes web_activity events)
  const productivityData = useMemo(() => {
    const ruleMap = new Map<string, string>();
    (appRules ?? []).forEach((r) => ruleMap.set(r.app_name.toLowerCase(), r.category));
    let productive = 0, neutral = 0, unproductive = 0;
    filtered.events
      .filter((e) => e.type === "app_usage" || e.type === "web_activity")
      .forEach((e) => {
        const d = e.data as Record<string, unknown> | null;
        let name = "";
        if (e.type === "web_activity") {
          name = String(d?.domain || d?.url || d?.title || "").toLowerCase();
        } else {
          name = String(d?.app_name ?? d?.app ?? "").toLowerCase();
        }
        const cat = ruleMap.get(name) ?? "neutral";
        if (cat === "productive") productive++;
        else if (cat === "unproductive") unproductive++;
        else neutral++;
      });
    const total = productive + neutral + unproductive;
    if (total === 0) return [];
    return [
      { name: "Productive", value: productive },
      { name: "Neutral", value: neutral },
      { name: "Unproductive", value: unproductive },
    ];
  }, [filtered.events, appRules]);

  // Per-user & per-device tables
  const userDetailTable = useMemo(() => {
    const map = new Map<string, { events: number; alerts: number; sessions: number; usbEvents: number; appUsage: number }>();
    filtered.events.forEach((e) => {
      const u = e.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, alerts: 0, sessions: 0, usbEvents: 0, appUsage: 0 };
      map.set(u, { ...prev, events: prev.events + 1, appUsage: e.type === "app_usage" ? prev.appUsage + 1 : prev.appUsage });
    });
    filtered.alerts.forEach((a) => {
      const u = a.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, alerts: 0, sessions: 0, usbEvents: 0, appUsage: 0 };
      map.set(u, { ...prev, alerts: prev.alerts + 1 });
    });
    filtered.sessions.forEach((s) => {
      const u = s.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, alerts: 0, sessions: 0, usbEvents: 0, appUsage: 0 };
      map.set(u, { ...prev, sessions: prev.sessions + 1 });
    });
    filtered.usb.forEach((ub) => {
      const u = ub.username ?? "Unknown";
      const prev = map.get(u) ?? { events: 0, alerts: 0, sessions: 0, usbEvents: 0, appUsage: 0 };
      map.set(u, { ...prev, usbEvents: prev.usbEvents + 1 });
    });
    return Array.from(map.entries())
      .map(([user, stats]) => ({ user, ...stats }))
      .sort((a, b) => b.events - a.events);
  }, [filtered]);

  // Comprehensive log entries (all events chronologically)
  const comprehensiveLogs = useMemo(() => {
    const logs: { id: string; ts: number; type: string; user: string; device: string; message: string; severity?: string }[] = [];
    filtered.events.forEach((e) => {
      const d = e.data as Record<string, unknown> | null;
      let msg = e.type;
      if (e.type === "app_usage") msg = `Used ${d?.app_name ?? d?.app ?? "app"}`;
      else if (e.type === "web_activity") msg = `Visited ${d?.url ?? d?.domain ?? "website"}`;
      else if (e.type === "file") msg = `${d?.action ?? "File"}: ${d?.path ?? d?.file_path ?? ""}`;
      else if (e.type === "screenshot") msg = "Screenshot captured";
      else if (e.type === "heartbeat") msg = "Heartbeat";
      else if (e.type === "idle_start") msg = "Went idle";
      else if (e.type === "idle_end") msg = "Resumed activity";
      logs.push({ id: e.id, ts: e.ts, type: e.type, user: e.username ?? "—", device: e.device_id, message: msg });
    });
    filtered.alerts.forEach((a) => {
      logs.push({ id: a.id, ts: a.ts, type: "alert", user: a.username ?? "—", device: a.device_id, message: a.message, severity: a.severity });
    });
    return logs.sort((a, b) => b.ts - a.ts).slice(0, 200);
  }, [filtered]);

  const totalEvents = filtered.events.length;
  const totalAlerts = filtered.alerts.length;
  const unresolvedAlerts = filtered.alerts.filter((a) => !a.resolved).length;
  const onlineDevices = (devices ?? []).filter((d) => d.status === "online").length;
  const sessionStats = useMemo(() => {
    const totalSessions = filtered.sessions.length;
    const activeSessions = filtered.sessions.filter((s) => s.status === "active").length;
    return { totalSessions, activeSessions };
  }, [filtered.sessions]);

  // Export CSV
  const handleExport = () => {
    const lines = [
      "MONITORING REPORT",
      `Generated: ${new Date().toLocaleString()}`,
      `Period: ${period}, User: ${filterUser}, Device: ${filterDevice}`,
      "",
      "SUMMARY",
      `Total Events,${totalEvents}`,
      `Total Alerts,${totalAlerts}`,
      `Unresolved Alerts,${unresolvedAlerts}`,
      `Total Sessions,${sessionStats.totalSessions}`,
      `USB Events,${filtered.usb.length}`,
      `Online Devices,${onlineDevices}/${(devices ?? []).length}`,
      "",
      "EVENT TYPE BREAKDOWN",
      "Type,Count",
      ...typeData.map((d) => `${d.name},${d.value}`),
      "",
      "TOP APPS",
      "App,Hours,Events",
      ...topAppsData.map((d) => `${d.fullName},${d.hours},${d.count}`),
      "",
      "PER-USER BREAKDOWN",
      "User,Events,Alerts,Sessions,USB Events,App Usage",
      ...userDetailTable.map((r) => `${r.user},${r.events},${r.alerts},${r.sessions},${r.usbEvents},${r.appUsage}`),
      "",
      "COMPREHENSIVE LOGS (last 200)",
      "Timestamp,Type,User,Device,Message",
      ...comprehensiveLogs.map((l) => `${new Date(l.ts * 1000).toLocaleString()},${l.type},${l.user},${l.device},"${l.message}"`),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `report-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Export PDF
  const handleExportPDF = async () => {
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
      doc.text("Monitoring Report", margin, y);
      y += 7;
      doc.setFontSize(9);
      doc.setTextColor(120);
      const periodLabel = period === "day" ? "Today" : period === "week" ? "Last 7 Days" : period === "month" ? "Last 30 Days" : "All Time";
      doc.text(`Period: ${periodLabel} | User: ${filterUser === "all" ? "All" : filterUser} | Device: ${filterDevice === "all" ? "All" : filterDevice}`, margin, y);
      doc.text(`Generated: ${new Date().toLocaleString()}`, pageW - margin, y, { align: "right" });
      y += 4;
      doc.setDrawColor(200);
      doc.line(margin, y, pageW - margin, y);
      y += 8;

      // Summary
      doc.setFontSize(12);
      doc.setTextColor(30);
      doc.text("Summary", margin, y);
      y += 6;
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        head: [["Metric", "Value"]],
        body: [
          ["Total Events", String(totalEvents)],
          ["Total Alerts", String(totalAlerts)],
          ["Unresolved Alerts", String(unresolvedAlerts)],
          ["Total Sessions", String(sessionStats.totalSessions)],
          ["Active Sessions", String(sessionStats.activeSessions)],
          ["USB Events", String(filtered.usb.length)],
          ["Online Devices", `${onlineDevices}/${(devices ?? []).length}`],
          ["Active Users", String(userDetailTable.length)],
        ],
        styles: { fontSize: 8, cellPadding: 2 },
        headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        columnStyles: { 0: { fontStyle: "bold" } },
      });
      y = (doc as any).lastAutoTable.finalY + 10;

      // Event Type Breakdown
      if (typeData.length > 0) {
        if (y > 240) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Event Type Breakdown", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Event Type", "Count"]],
          body: typeData.map((d) => [d.name.replace("_", " "), String(d.value)]),
          styles: { fontSize: 8, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
      }

      // Top Apps
      if (topAppsData.length > 0) {
        if (y > 240) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Top Applications", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Application", "Hours", "Events"]],
          body: topAppsData.map((d) => [d.fullName, String(d.hours), String(d.count)]),
          styles: { fontSize: 8, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 8 },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
      }

      // User Breakdown
      if (userDetailTable.length > 0) {
        if (y > 220) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Per-User Breakdown", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["User", "Events", "App Usage", "Alerts", "Sessions", "USB", "Risk"]],
          body: userDetailTable.map((r) => {
            const risk = r.alerts > 10 ? "High" : r.alerts > 3 ? "Medium" : "Low";
            return [r.user, String(r.events), String(r.appUsage), String(r.alerts), String(r.sessions), String(r.usbEvents), risk];
          }),
          styles: { fontSize: 7, cellPadding: 2 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
        y = (doc as any).lastAutoTable.finalY + 10;
      }

      // Alerts Table
      if (filtered.alerts.length > 0) {
        if (y > 220) { doc.addPage(); y = 14; }
        doc.setFontSize(12);
        doc.setTextColor(30);
        doc.text("Alert Details", margin, y);
        y += 6;
        autoTable(doc, {
          startY: y,
          margin: { left: margin, right: margin },
          head: [["Type", "Severity", "Message", "Device", "Resolved", "Time"]],
          body: filtered.alerts.slice(0, 100).map((a) => [
            a.type,
            a.severity,
            a.message.length > 50 ? a.message.slice(0, 47) + "..." : a.message,
            a.device_id,
            a.resolved ? "Yes" : "No",
            new Date(a.ts * 1000).toLocaleString(),
          ]),
          styles: { fontSize: 6, cellPadding: 1.5 },
          headStyles: { fillColor: [41, 98, 255], textColor: 255, fontSize: 7 },
        });
      }

      // Footer
      const totalPages = doc.getNumberOfPages();
      for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        doc.setFontSize(7);
        doc.setTextColor(150);
        doc.text(`Monitoring Report — Page ${i}/${totalPages}`, pageW / 2, doc.internal.pageSize.getHeight() - 6, { align: "center" });
      }

      doc.save(`monitoring-report-${new Date().toISOString().split("T")[0]}.pdf`);
      toast.success("PDF report generated");
    } catch (err) {
      console.error(err);
      toast.error("Failed to generate PDF");
    }
  };

  const getEventIcon = (type: string) => {
    switch (type) {
      case "app_usage": return <AppWindow className="h-3.5 w-3.5" />;
      case "web_activity": return <Globe className="h-3.5 w-3.5" />;
      case "file": return <FileText className="h-3.5 w-3.5" />;
      case "screenshot": return <Eye className="h-3.5 w-3.5" />;
      case "heartbeat": return <Activity className="h-3.5 w-3.5" />;
      case "alert": return <AlertTriangle className="h-3.5 w-3.5" />;
      default: return <Monitor className="h-3.5 w-3.5" />;
    }
  };

  const getEventColor = (type: string) => {
    switch (type) {
      case "app_usage": return "text-primary bg-primary/10";
      case "web_activity": return "text-blue-500 bg-blue-500/10";
      case "file": return "text-amber-500 bg-amber-500/10";
      case "screenshot": return "text-violet-500 bg-violet-500/10";
      case "alert": return "text-destructive bg-destructive/10";
      default: return "text-muted-foreground bg-muted";
    }
  };

  return (
    <AppLayout title="Reports" subtitle="Comprehensive analytics, charts & logs">
      <div className="flex gap-6 min-h-[calc(100vh-10rem)]">
        {/* ─── Left Sub-Navigation ─── */}
        <div className="hidden lg:flex flex-col w-52 shrink-0">
          <div className="glass-card rounded-xl p-2 space-y-0.5 sticky top-4">
            {sections.map((sec) => {
              const Icon = sec.icon;
              const isActive = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  onClick={() => setActiveSection(sec.id)}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-all text-left ${
                    isActive
                      ? "bg-primary text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground hover:bg-accent/50"
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{sec.label}</span>
                  {isActive && <ChevronRight className="h-3.5 w-3.5 ml-auto shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* ─── Main Content ─── */}
        <div className="flex-1 min-w-0 space-y-5">
          {/* Mobile section selector */}
          <div className="lg:hidden">
            <Select value={activeSection} onValueChange={(v) => setActiveSection(v as Section)}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {sections.map((s) => (
                  <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* ─── Filter Bar ─── */}
          <div className="glass-card rounded-xl px-4 py-3 flex flex-wrap items-center gap-3">
            <Filter className="h-4 w-4 text-muted-foreground shrink-0" />
            <Select value={period} onValueChange={setPeriod}>
              <SelectTrigger className="w-[120px] h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">Today</SelectItem>
                <SelectItem value="week">Last 7 Days</SelectItem>
                <SelectItem value="month">Last 30 Days</SelectItem>
                <SelectItem value="all">All Time</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterUser} onValueChange={setFilterUser}>
              <SelectTrigger className="w-[160px] h-8 text-xs">
                <SelectValue placeholder="All Users" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Users</SelectItem>
                {uniqueUsers.map((u) => (
                  <SelectItem key={u} value={u}>{u}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filterDevice} onValueChange={setFilterDevice}>
              <SelectTrigger className="w-[180px] h-8 text-xs">
                <SelectValue placeholder="All Devices" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Devices</SelectItem>
                {uniqueDevices.map((d) => (
                  <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ml-auto flex items-center gap-2">
              <Button onClick={handleExport} variant="outline" size="sm" className="gap-1.5 text-xs h-8">
                <Download className="h-3.5 w-3.5" /> CSV
              </Button>
              <Button onClick={handleExportPDF} size="sm" className="gap-1.5 text-xs h-8 bg-primary text-primary-foreground">
                <FileDown className="h-3.5 w-3.5" /> PDF Report
              </Button>
            </div>
          </div>

          {/* ─── Summary Stats ─── */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
            {[
              { icon: Activity, label: "Total Events", value: totalEvents, color: "text-primary bg-primary/10" },
              { icon: AlertTriangle, label: "Alerts", value: totalAlerts, sub: `${unresolvedAlerts} open`, color: "text-destructive bg-destructive/10" },
              { icon: Clock, label: "Sessions", value: sessionStats.totalSessions, sub: `${sessionStats.activeSessions} active`, color: "text-emerald-500 bg-emerald-500/10" },
              { icon: Usb, label: "USB Events", value: filtered.usb.length, color: "text-amber-500 bg-amber-500/10" },
              { icon: Monitor, label: "Devices", value: `${onlineDevices}/${(devices ?? []).length}`, sub: "online", color: "text-blue-500 bg-blue-500/10" },
              { icon: Users, label: "Active Users", value: userDetailTable.length, color: "text-violet-500 bg-violet-500/10" },
            ].map((s, i) => {
              const Icon = s.icon;
              return (
                <div key={i} className="glass-card rounded-xl p-3.5 flex items-center gap-3">
                  <div className={`flex h-9 w-9 items-center justify-center rounded-lg shrink-0 ${s.color}`}>
                    <Icon className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium truncate">{s.label}</p>
                    <p className="text-lg font-bold text-foreground leading-tight">{s.value}</p>
                    {s.sub && <p className="text-[10px] text-muted-foreground">{s.sub}</p>}
                  </div>
                </div>
              );
            })}
          </div>

          {/* ─── GRAPHICAL LOGS ─── */}
          {activeSection === "graphical" && (
            <div className="space-y-5">
              {/* Top Apps - Hero Chart (like MaxelTracker) */}
              <div className="glass-card rounded-xl">
                <div className="border-b border-border/50 px-5 py-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <BarChart3 className="h-4.5 w-4.5 text-primary" />
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">Top Apps</h3>
                      <p className="text-[11px] text-muted-foreground">Application usage by {topAppsData.some((a) => a.hours > 0) ? "hours" : "event count"}</p>
                    </div>
                  </div>
                </div>
                <div className="p-5">
                  {topAppsData.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-12">No app usage data for selected period</p>
                  ) : (
                    <ResponsiveContainer width="100%" height={340}>
                      <BarChart data={topAppsData} barCategoryGap="20%">
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                          tickLine={false}
                          axisLine={false}
                          interval={0}
                          angle={-35}
                          textAnchor="end"
                          height={60}
                        />
                        <YAxis
                          tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                          tickLine={false}
                          axisLine={false}
                          label={{
                            value: topAppsData.some((a) => a.hours > 0) ? "Time Spent (Hours)" : "Event Count",
                            angle: -90,
                            position: "insideLeft",
                            style: { fontSize: 11, fill: "hsl(var(--muted-foreground))" },
                            offset: 10,
                          }}
                        />
                        <Tooltip
                          contentStyle={tooltipStyle}
                          formatter={(value: number, name: string) => [
                            topAppsData.some((a) => a.hours > 0) ? `${value}h` : `${value} events`,
                            "Usage",
                          ]}
                          labelFormatter={(label: string) => {
                            const app = topAppsData.find((a) => a.name === label);
                            return app?.fullName ?? label;
                          }}
                        />
                        <Bar
                          dataKey="displayValue"
                          radius={[4, 4, 0, 0]}
                          maxBarSize={48}
                        >
                          {topAppsData.map((_, i) => (
                            <Cell key={i} fill={COLORS[i % COLORS.length]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>

              {/* Activity Trend + Event Distribution */}
              <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
                <div className="xl:col-span-2 glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <div className="flex items-center gap-2">
                      <TrendingUp className="h-4 w-4 text-primary" />
                      <h3 className="text-sm font-semibold text-foreground">Daily Activity Trend</h3>
                    </div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">Events, alerts & sessions over time</p>
                  </div>
                  <div className="p-5">
                    {dailyTrend.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-12">No data for selected period</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={280}>
                        <ComposedChart data={dailyTrend}>
                          <defs>
                            <linearGradient id="eventsGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                              <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                          <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                          <Tooltip contentStyle={tooltipStyle} />
                          <Legend iconSize={8} wrapperStyle={{ fontSize: "11px" }} />
                          <Area type="monotone" dataKey="events" stroke="hsl(var(--primary))" fill="url(#eventsGrad)" strokeWidth={2} name="Events" />
                          <Bar dataKey="alerts" fill="hsl(var(--destructive) / 0.7)" radius={[3, 3, 0, 0]} maxBarSize={20} name="Alerts" />
                          <Line type="monotone" dataKey="sessions" stroke="hsl(var(--success))" strokeWidth={2} dot={false} name="Sessions" />
                        </ComposedChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>

                <div className="glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <div className="flex items-center gap-2">
                      <LayoutGrid className="h-4 w-4 text-primary" />
                      <h3 className="text-sm font-semibold text-foreground">Event Distribution</h3>
                    </div>
                  </div>
                  <div className="p-5">
                    {typeData.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">No events</p>
                    ) : (
                      <>
                        <ResponsiveContainer width="100%" height={200}>
                          <PieChart>
                            <Pie data={typeData} cx="50%" cy="50%" innerRadius={50} outerRadius={80} dataKey="value" paddingAngle={3}>
                              {typeData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                            </Pie>
                            <Tooltip contentStyle={tooltipStyle} />
                          </PieChart>
                        </ResponsiveContainer>
                        <div className="space-y-1.5 mt-2">
                          {typeData.map((d, i) => (
                            <div key={d.name} className="flex items-center gap-2 text-xs">
                              <span className="h-2 w-2 rounded-full shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                              <span className="text-foreground font-medium flex-1 truncate capitalize">{d.name.replace("_", " ")}</span>
                              <span className="text-muted-foreground tabular-nums">{d.value}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Productivity + USB side by side */}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <div className="glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <h3 className="text-sm font-semibold text-foreground">Productivity Breakdown</h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">Based on app category rules</p>
                  </div>
                  <div className="p-5">
                    {productivityData.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">No app usage data</p>
                    ) : (
                      <div className="flex items-center gap-6">
                        <ResponsiveContainer width="50%" height={180}>
                          <PieChart>
                            <Pie data={productivityData} cx="50%" cy="50%" innerRadius={40} outerRadius={70} dataKey="value" paddingAngle={3}>
                              <Cell fill="hsl(var(--success))" />
                              <Cell fill="hsl(var(--primary))" />
                              <Cell fill="hsl(var(--destructive))" />
                            </Pie>
                            <Tooltip contentStyle={tooltipStyle} />
                          </PieChart>
                        </ResponsiveContainer>
                        <div className="space-y-3 flex-1">
                          {productivityData.map((d, i) => {
                            const total = productivityData.reduce((s, x) => s + x.value, 0);
                            const pct = total > 0 ? Math.round((d.value / total) * 100) : 0;
                            const color = i === 0 ? "bg-success" : i === 1 ? "bg-primary" : "bg-destructive";
                            return (
                              <div key={d.name}>
                                <div className="flex items-center justify-between text-xs mb-1">
                                  <span className="font-medium text-foreground">{d.name}</span>
                                  <span className="text-muted-foreground">{pct}%</span>
                                </div>
                                <div className="h-2 w-full rounded-full bg-accent">
                                  <div className={`h-full rounded-full ${color} transition-all`} style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <h3 className="text-sm font-semibold text-foreground">USB Device Activity</h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">Top USB devices by events</p>
                  </div>
                  <div className="p-5">
                    {usbTypeData.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">No USB data</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={220}>
                        <BarChart data={usbTypeData} layout="vertical">
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                          <YAxis dataKey="name" type="category" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={100} />
                          <Tooltip contentStyle={tooltipStyle} />
                          <Bar dataKey="value" fill="hsl(var(--warning))" radius={[0, 4, 4, 0]} maxBarSize={20} name="Events" />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ─── COMPREHENSIVE LOGS ─── */}
          {activeSection === "comprehensive" && (
            <div className="glass-card rounded-xl">
              <div className="border-b border-border/50 px-5 py-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CalendarDays className="h-4 w-4 text-primary" />
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">Comprehensive Event Log</h3>
                    <p className="text-[11px] text-muted-foreground mt-0.5">All activity events in chronological order ({comprehensiveLogs.length} entries)</p>
                  </div>
                </div>
              </div>
              {comprehensiveLogs.length === 0 ? (
                <div className="p-12 text-center text-sm text-muted-foreground">No events for selected filters</div>
              ) : (
                <ScrollArea className="h-[600px]">
                  <table className="w-full">
                    <thead className="sticky top-0 z-10">
                      <tr className="border-b border-border/50 bg-card">
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider w-40">Timestamp</th>
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider w-24">Type</th>
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider w-28">User</th>
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider w-28">Device</th>
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/20">
                      {comprehensiveLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-accent/30 transition-colors">
                          <td className="px-4 py-2 text-[11px] text-muted-foreground font-mono whitespace-nowrap">
                            {format(new Date(log.ts * 1000), "MMM dd, HH:mm:ss")}
                          </td>
                          <td className="px-4 py-2">
                            <span className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px] font-medium ${getEventColor(log.type)}`}>
                              {getEventIcon(log.type)}
                              <span className="capitalize">{log.type.replace("_", " ")}</span>
                            </span>
                          </td>
                          <td className="px-4 py-2 text-xs text-foreground font-medium">{log.user}</td>
                          <td className="px-4 py-2 text-[11px] text-muted-foreground font-mono">{log.device}</td>
                          <td className="px-4 py-2 text-xs text-foreground truncate max-w-xs">
                            {log.message}
                            {log.severity && (
                              <Badge variant="outline" className="ml-2 text-[9px] capitalize">{log.severity}</Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollArea>
              )}
            </div>
          )}

          {/* ─── USER INSIGHTS ─── */}
          {activeSection === "user-insights" && (
            <UserInsightsReport />
          )}

          {/* ─── ALERTS REPORT ─── */}
          {activeSection === "alerts-report" && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                {/* Severity Distribution */}
                <div className="glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <h3 className="text-sm font-semibold text-foreground">Alert Severity Distribution</h3>
                  </div>
                  <div className="p-5">
                    {severityData.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">No alerts</p>
                    ) : (
                      <div className="flex items-center gap-6">
                        <ResponsiveContainer width="50%" height={200}>
                          <PieChart>
                            <Pie data={severityData} cx="50%" cy="50%" innerRadius={45} outerRadius={80} dataKey="value" paddingAngle={3}>
                              {severityData.map((d) => (
                                <Cell key={d.name} fill={
                                  d.name === "critical" ? "hsl(var(--destructive))" :
                                  d.name === "high" ? "hsl(var(--warning))" :
                                  d.name === "medium" ? "hsl(var(--primary))" :
                                  "hsl(var(--success))"
                                } />
                              ))}
                            </Pie>
                            <Tooltip contentStyle={tooltipStyle} />
                          </PieChart>
                        </ResponsiveContainer>
                        <div className="space-y-2 flex-1">
                          {severityData.map((d) => {
                            const pct = totalAlerts > 0 ? Math.round((d.value / totalAlerts) * 100) : 0;
                            return (
                              <div key={d.name} className="flex items-center justify-between text-xs">
                                <span className="flex items-center gap-2">
                                  <span className={`h-2.5 w-2.5 rounded-full ${
                                    d.name === "critical" ? "bg-destructive" :
                                    d.name === "high" ? "bg-warning" :
                                    d.name === "medium" ? "bg-primary" : "bg-success"
                                  }`} />
                                  <span className="capitalize font-medium text-foreground">{d.name}</span>
                                </span>
                                <span className="text-muted-foreground">{d.value} ({pct}%)</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Alerts by Type */}
                <div className="glass-card rounded-xl">
                  <div className="border-b border-border/50 px-5 py-4">
                    <h3 className="text-sm font-semibold text-foreground">Alerts by Type</h3>
                  </div>
                  <div className="p-5">
                    {alertTypeData.length === 0 ? (
                      <p className="text-sm text-muted-foreground text-center py-8">No alerts</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={220}>
                        <BarChart data={alertTypeData}>
                          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                          <XAxis dataKey="name" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                          <YAxis tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} />
                          <Tooltip contentStyle={tooltipStyle} />
                          <Bar dataKey="value" fill="hsl(var(--destructive))" radius={[4, 4, 0, 0]} maxBarSize={40} name="Alerts" />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>
              </div>

              {/* Alert Summary Table */}
              <div className="glass-card rounded-xl overflow-hidden">
                <div className="border-b border-border/50 px-5 py-4">
                  <h3 className="text-sm font-semibold text-foreground">Alert Summary Table</h3>
                  <p className="text-[11px] text-muted-foreground mt-0.5">Severity breakdown with percentages</p>
                </div>
                {severityData.length === 0 ? (
                  <div className="p-8 text-center text-sm text-muted-foreground">No alerts recorded</div>
                ) : (
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-border/50 bg-accent/30">
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Severity</th>
                        <th className="px-4 py-2.5 text-right text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Count</th>
                        <th className="px-4 py-2.5 text-right text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">% of Total</th>
                        <th className="px-4 py-2.5 text-left text-[10px] font-semibold text-muted-foreground uppercase tracking-wider w-1/3">Distribution</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/30">
                      {severityData.map((d) => {
                        const pct = totalAlerts > 0 ? (d.value / totalAlerts) * 100 : 0;
                        return (
                          <tr key={d.name} className="hover:bg-accent/30 transition-colors">
                            <td className="px-4 py-2.5">
                              <Badge variant="outline" className="text-[10px] capitalize">{d.name}</Badge>
                            </td>
                            <td className="px-4 py-2.5 text-sm font-medium text-foreground text-right tabular-nums">{d.value}</td>
                            <td className="px-4 py-2.5 text-sm text-muted-foreground text-right tabular-nums">{pct.toFixed(1)}%</td>
                            <td className="px-4 py-3">
                              <div className="h-2 w-full rounded-full bg-accent">
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    d.name === "critical" ? "bg-destructive" :
                                    d.name === "high" ? "bg-warning" :
                                    d.name === "medium" ? "bg-primary" : "bg-success"
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </AppLayout>
  );
};

export default ReportsPage;
