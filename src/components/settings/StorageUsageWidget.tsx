import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Database, HardDrive, Image, Shield, Usb, Monitor, Loader2 } from "lucide-react";
import { Progress } from "@/components/ui/progress";

type TableStats = {
  name: string;
  label: string;
  icon: React.ReactNode;
  count: number;
  estimatedSizeMB: number;
};

const AVG_ROW_BYTES: Record<string, number> = {
  events: 512,
  alerts: 384,
  screenshots: 256,
  sessions: 320,
  usb_events: 350,
};

export function StorageUsageWidget() {
  const { data: stats, isLoading } = useQuery({
    queryKey: ["storage-usage"],
    queryFn: async () => {
      const [eventsRes, alertsRes, screenshotsRes, sessionsRes, usbRes] = await Promise.all([
        supabase.from("events").select("id", { count: "exact", head: true }),
        supabase.from("alerts").select("id", { count: "exact", head: true }),
        supabase.from("screenshots").select("id", { count: "exact", head: true }),
        supabase.from("sessions").select("id", { count: "exact", head: true }),
        supabase.from("usb_events").select("id", { count: "exact", head: true }),
      ]);

      const tables: TableStats[] = [
        {
          name: "events",
          label: "Activity Events",
          icon: <Monitor className="h-4 w-4" />,
          count: eventsRes.count ?? 0,
          estimatedSizeMB: ((eventsRes.count ?? 0) * AVG_ROW_BYTES.events) / (1024 * 1024),
        },
        {
          name: "alerts",
          label: "Alerts",
          icon: <Shield className="h-4 w-4" />,
          count: alertsRes.count ?? 0,
          estimatedSizeMB: ((alertsRes.count ?? 0) * AVG_ROW_BYTES.alerts) / (1024 * 1024),
        },
        {
          name: "screenshots",
          label: "Screenshots",
          icon: <Image className="h-4 w-4" />,
          count: screenshotsRes.count ?? 0,
          estimatedSizeMB: ((screenshotsRes.count ?? 0) * AVG_ROW_BYTES.screenshots) / (1024 * 1024),
        },
        {
          name: "sessions",
          label: "Sessions",
          icon: <Database className="h-4 w-4" />,
          count: sessionsRes.count ?? 0,
          estimatedSizeMB: ((sessionsRes.count ?? 0) * AVG_ROW_BYTES.sessions) / (1024 * 1024),
        },
        {
          name: "usb_events",
          label: "USB Events",
          icon: <Usb className="h-4 w-4" />,
          count: usbRes.count ?? 0,
          estimatedSizeMB: ((usbRes.count ?? 0) * AVG_ROW_BYTES.usb_events) / (1024 * 1024),
        },
      ];

      const totalMB = tables.reduce((sum, t) => sum + t.estimatedSizeMB, 0);
      const totalRows = tables.reduce((sum, t) => sum + t.count, 0);

      return { tables, totalMB, totalRows };
    },
    staleTime: 60_000,
  });

  const formatSize = (mb: number) => {
    if (mb < 1) return `${(mb * 1024).toFixed(0)} KB`;
    if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
    return `${mb.toFixed(1)} MB`;
  };

  const formatCount = (n: number) => n.toLocaleString();

  if (isLoading) {
    return (
      <section className="glass-card rounded-xl p-6 space-y-4">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Storage Usage</h3>
        </div>
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      </section>
    );
  }

  if (!stats) return null;

  const maxMB = Math.max(...stats.tables.map((t) => t.estimatedSizeMB), 0.001);

  return (
    <section className="glass-card rounded-xl p-6 space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Storage Usage</h3>
        </div>
        <div className="text-right">
          <p className="text-lg font-bold text-foreground">{formatSize(stats.totalMB)}</p>
          <p className="text-xs text-muted-foreground">{formatCount(stats.totalRows)} total records</p>
        </div>
      </div>

      <div className="space-y-3">
        {stats.tables.map((table) => {
          const pct = maxMB > 0 ? (table.estimatedSizeMB / maxMB) * 100 : 0;
          return (
            <div key={table.name} className="space-y-1.5">
              <div className="flex items-center justify-between text-sm">
                <div className="flex items-center gap-2 text-foreground">
                  {table.icon}
                  <span className="font-medium">{table.label}</span>
                </div>
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span>{formatCount(table.count)} rows</span>
                  <span className="font-mono">{formatSize(table.estimatedSizeMB)}</span>
                </div>
              </div>
              <Progress value={pct} className="h-2" />
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-muted-foreground">
        Sizes are estimated based on average row size. Screenshot file storage is not included.
      </p>
    </section>
  );
}
