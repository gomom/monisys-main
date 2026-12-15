import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  Brain, AlertTriangle, TrendingUp, TrendingDown, Shield,
  Clock, Zap, Users, Target, Eye, Monitor, Wifi, WifiOff,
  Activity, HardDrive,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";
import { isDeviceOnline } from "@/lib/deviceStatus";

type InsightLevel = "critical" | "warning" | "positive" | "info";

interface Insight {
  id: string;
  level: InsightLevel;
  icon: React.ReactNode;
  title: string;
  detail: string;
}

function formatDur(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const LEVEL_STYLES: Record<InsightLevel, { border: string; bg: string; icon: string }> = {
  critical: {
    border: "border-destructive/30",
    bg: "bg-destructive/5",
    icon: "text-destructive",
  },
  warning: {
    border: "border-amber-500/30",
    bg: "bg-amber-500/5",
    icon: "text-amber-600 dark:text-amber-400",
  },
  positive: {
    border: "border-emerald-500/30",
    bg: "bg-emerald-500/5",
    icon: "text-emerald-600 dark:text-emerald-400",
  },
  info: {
    border: "border-primary/30",
    bg: "bg-primary/5",
    icon: "text-primary",
  },
};

interface UserStat {
  total: number;
  productive: number;
  sessions: number;
  activeTime: number;
  idleTime: number;
}

interface DailyTrend {
  day: string;
  productive: number;
  unproductive: number;
  neutral: number;
  total: number;
  score: number;
}

interface TopApp {
  name: string;
  duration: number;
  category: string;
}

interface SmartInsightsProps {
  productivityScore: number;
  productiveTime: number;
  unproductiveTime: number;
  neutralTime: number;
  totalAppTime: number;
  activeTime: number;
  totalIdleTime: number;
  totalSessionTime: number;
  totalEvents: number;
  appEvents: number;
  fileEvents: number;
  webEvents: number;
  userStats: Record<string, UserStat>;
  dailyTrend: DailyTrend[];
  topApps: TopApp[];
}

export function SmartInsights(props: SmartInsightsProps) {
  // Pull live cross-table data for always-useful insights
  const { data: devices } = useQuery({
    queryKey: ["smart-devices"],
    queryFn: async () => {
      const { data, error } = await supabase.from("devices").select("device_id, status, last_seen, os, username");
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 30_000,
  });

  const { data: unresolvedAlerts } = useQuery({
    queryKey: ["smart-alerts-unresolved"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("alerts")
        .select("id, severity, type, message, created_at")
        .eq("resolved", false)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 30_000,
  });

  const { data: activeSessions } = useQuery({
    queryKey: ["smart-active-sessions"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sessions")
        .select("id, status, username, device_id, last_activity, idle_time_seconds, login_time")
        .in("status", ["active", "idle"]);
      if (error) throw error;
      return data ?? [];
    },
    staleTime: 30_000,
  });

  const { data: appRules } = useQuery({
    queryKey: ["smart-app-rules-count"],
    queryFn: async () => {
      const { count, error } = await supabase.from("app_rules").select("*", { count: "exact", head: true });
      if (error) throw error;
      return count ?? 0;
    },
    staleTime: 60_000,
  });

  const insights = useMemo(() => {
    const result: Insight[] = [];
    const {
      productivityScore, productiveTime, unproductiveTime, neutralTime,
      totalAppTime, activeTime, totalIdleTime, totalSessionTime,
      totalEvents, userStats, dailyTrend, topApps,
    } = props;

    const devs = devices ?? [];
    const alerts = unresolvedAlerts ?? [];
    const sessions = activeSessions ?? [];
    const rulesCount = appRules ?? 0;
    const users = Object.entries(userStats);

    // ── Infrastructure Health ──
    const onlineDevices = devs.filter((d) => isDeviceOnline(d));
    const offlineDevices = devs.filter((d) => !isDeviceOnline(d));
    const totalDevices = devs.length;

    if (totalDevices > 0 && offlineDevices.length === totalDevices) {
      result.push({
        id: "all-offline",
        level: "critical",
        icon: <WifiOff className="h-4 w-4" />,
        title: `All ${totalDevices} device${totalDevices > 1 ? "s" : ""} are offline`,
        detail: "No agents are reporting. Check network connectivity or agent installation on endpoints.",
      });
    } else if (totalDevices > 2 && offlineDevices.length > totalDevices * 0.5) {
      result.push({
        id: "many-offline",
        level: "warning",
        icon: <WifiOff className="h-4 w-4" />,
        title: `${offlineDevices.length} of ${totalDevices} devices offline`,
        detail: "More than half your fleet is unreachable. Review agent status on affected machines.",
      });
    } else if (onlineDevices.length > 0 && totalDevices > 0) {
      result.push({
        id: "devices-ok",
        level: "positive",
        icon: <Monitor className="h-4 w-4" />,
        title: `${onlineDevices.length}/${totalDevices} devices online`,
        detail: `Fleet coverage at ${Math.round((onlineDevices.length / totalDevices) * 100)}%.`,
      });
    } else if (totalDevices === 0) {
      result.push({
        id: "no-devices",
        level: "info",
        icon: <Monitor className="h-4 w-4" />,
        title: "No devices registered yet",
        detail: "Deploy an agent to start collecting activity data. Check the Docs page for setup instructions.",
      });
    }

    // ── Unresolved Alerts ──
    const critAlerts = alerts.filter((a) => a.severity === "critical" || a.severity === "high");
    if (critAlerts.length > 0) {
      result.push({
        id: "critical-alerts",
        level: "critical",
        icon: <AlertTriangle className="h-4 w-4" />,
        title: `${critAlerts.length} critical alert${critAlerts.length > 1 ? "s" : ""} unresolved`,
        detail: `Latest: "${critAlerts[0].message?.slice(0, 80)}". Review and resolve in the Alerts page.`,
      });
    } else if (alerts.length > 5) {
      result.push({
        id: "many-alerts",
        level: "warning",
        icon: <AlertTriangle className="h-4 w-4" />,
        title: `${alerts.length} unresolved alerts`,
        detail: "Alert backlog is growing. Triage and resolve to keep the signal clean.",
      });
    } else if (alerts.length === 0 && totalDevices > 0) {
      result.push({
        id: "no-alerts",
        level: "positive",
        icon: <Shield className="h-4 w-4" />,
        title: "No unresolved alerts",
        detail: "All clear — no security or policy violations pending review.",
      });
    }

    // ── Active Sessions ──
    const idleSessions = sessions.filter((s) => s.status === "idle");
    if (sessions.length > 0 && idleSessions.length === sessions.length) {
      result.push({
        id: "all-idle",
        level: "warning",
        icon: <Clock className="h-4 w-4" />,
        title: `All ${sessions.length} active session${sessions.length > 1 ? "s" : ""} are idle`,
        detail: "No user is actively working right now. Could indicate end of shift or connectivity issues.",
      });
    } else if (sessions.length > 0) {
      const activeCnt = sessions.filter((s) => s.status === "active").length;
      if (activeCnt > 0) {
        result.push({
          id: "active-sessions",
          level: "positive",
          icon: <Activity className="h-4 w-4" />,
          title: `${activeCnt} active session${activeCnt > 1 ? "s" : ""} right now`,
          detail: `${idleSessions.length > 0 ? `${idleSessions.length} idle. ` : ""}Users are actively working.`,
        });
      }
    }

    // ── Productivity Trend ──
    if (dailyTrend.length >= 3) {
      const recent = dailyTrend.slice(-3);
      const earlier = dailyTrend.slice(0, Math.min(3, dailyTrend.length - 3));
      if (earlier.length > 0) {
        const recentAvg = recent.reduce((s, d) => s + d.score, 0) / recent.length;
        const earlierAvg = earlier.reduce((s, d) => s + d.score, 0) / earlier.length;
        const diff = Math.round(recentAvg - earlierAvg);
        if (diff >= 10) {
          result.push({
            id: "trend-up",
            level: "positive",
            icon: <TrendingUp className="h-4 w-4" />,
            title: `Productivity trending up +${diff}%`,
            detail: `Recent avg ${Math.round(recentAvg)}% vs ${Math.round(earlierAvg)}% earlier.`,
          });
        } else if (diff <= -10) {
          result.push({
            id: "trend-down",
            level: "warning",
            icon: <TrendingDown className="h-4 w-4" />,
            title: `Productivity dropped ${Math.abs(diff)}%`,
            detail: `Recent avg ${Math.round(recentAvg)}% vs ${Math.round(earlierAvg)}% earlier. Investigate the decline.`,
          });
        }
      }
    }

    // ── Idle Time Ratio ──
    if (totalSessionTime > 600) {
      const idleRatio = totalIdleTime / totalSessionTime;
      if (idleRatio > 0.4) {
        result.push({
          id: "high-idle",
          level: "critical",
          icon: <Clock className="h-4 w-4" />,
          title: `${Math.round(idleRatio * 100)}% session time is idle`,
          detail: `${formatDur(totalIdleTime)} idle / ${formatDur(totalSessionTime)} total. Review work patterns.`,
        });
      } else if (idleRatio < 0.1) {
        result.push({
          id: "low-idle",
          level: "positive",
          icon: <Zap className="h-4 w-4" />,
          title: "Under 10% idle — excellent engagement",
          detail: `Only ${formatDur(totalIdleTime)} idle across ${formatDur(totalSessionTime)} of sessions.`,
        });
      }
    }

    // ── Top Time-Wasting App ──
    const unproductiveApps = topApps.filter((a) => a.category === "unproductive");
    if (unproductiveApps.length > 0 && totalAppTime > 0) {
      const worst = unproductiveApps[0];
      const pct = Math.round((worst.duration / totalAppTime) * 100);
      if (pct >= 10) {
        result.push({
          id: "time-sink",
          level: "critical",
          icon: <Eye className="h-4 w-4" />,
          title: `"${worst.name}" consuming ${pct}% of app time`,
          detail: `${formatDur(worst.duration)} on an unproductive app. Consider blocking it.`,
        });
      }
    }

    // ── User Outliers ──
    if (users.length >= 2) {
      const scored = users.map(([name, s]) => ({
        name,
        score: s.total > 0 ? Math.round((s.productive / s.total) * 100) : 0,
        ...s,
      }));
      const avgScore = scored.reduce((s, u) => s + u.score, 0) / scored.length;
      const underperformers = scored.filter((u) => u.score < avgScore - 20 && u.total > 300);
      if (underperformers.length > 0) {
        const names = underperformers.slice(0, 3).map((u) => u.name).join(", ");
        result.push({
          id: "user-outlier",
          level: "warning",
          icon: <Users className="h-4 w-4" />,
          title: `${underperformers.length} user${underperformers.length > 1 ? "s" : ""} below average`,
          detail: `${names} scoring 20%+ below team avg (${Math.round(avgScore)}%).`,
        });
      }
    }

    // ── App Rules Coverage ──
    if (rulesCount < 5 && totalDevices > 0) {
      result.push({
        id: "low-rules",
        level: "info",
        icon: <HardDrive className="h-4 w-4" />,
        title: `Only ${rulesCount} app rule${rulesCount !== 1 ? "s" : ""} configured`,
        detail: "Classify more apps as productive/unproductive in App Rules for accurate scoring.",
      });
    }

    // Sort: critical → warning → info → positive
    const order: InsightLevel[] = ["critical", "warning", "info", "positive"];
    return result.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  }, [props, devices, unresolvedAlerts, activeSessions, appRules]);

  if (insights.length === 0) return null;

  return (
    <div className="glass-card rounded-xl">
      <div className="border-b border-border/50 p-4 flex items-center gap-2">
        <Brain className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-semibold text-foreground">Smart Insights</h3>
        <span className="ml-auto text-[10px] text-muted-foreground font-medium">
          {insights.length} insight{insights.length !== 1 ? "s" : ""}
        </span>
      </div>
      <div className="p-3 grid gap-2 md:grid-cols-2">
        {insights.map((insight) => {
          const s = LEVEL_STYLES[insight.level];
          return (
            <div
              key={insight.id}
              className={cn(
                "flex items-start gap-3 rounded-lg border p-3 transition-colors",
                s.border,
                s.bg,
              )}
            >
              <div className={cn("mt-0.5 shrink-0", s.icon)}>
                {insight.icon}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground leading-tight">
                  {insight.title}
                </p>
                <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                  {insight.detail}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
