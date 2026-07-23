import { useEvents } from "@/hooks/useSupabaseData";
import { Activity, FileText, Usb, Camera, Heart, Globe } from "lucide-react";
import { cn } from "@/lib/utils";

const typeConfig: Record<string, { icon: typeof Activity; color: string }> = {
  app_usage: { icon: Activity, color: "text-primary bg-primary/10" },
  file: { icon: FileText, color: "text-warning bg-warning/10" },
  usb: { icon: Usb, color: "text-destructive bg-destructive/10" },
  screenshot: { icon: Camera, color: "text-chart-4 bg-chart-4/10" },
  heartbeat: { icon: Heart, color: "text-success bg-success/10" },
  web_activity: { icon: Globe, color: "text-chart-2 bg-chart-2/10" },
};

export function ActivityFeed() {
  const { data: events } = useEvents();
  const recentEvents = (events ?? []).slice(0, 8);

  return (
    <div className="glass-card rounded-xl">
      <div className="flex items-center justify-between border-b border-border/50 p-4">
        <h3 className="text-sm font-semibold text-foreground">Live Activity</h3>
        <span className="flex items-center gap-1.5 text-xs text-success">
          <span className="h-1.5 w-1.5 rounded-full bg-success animate-pulse" />
          Real-time
        </span>
      </div>
      <div className="divide-y divide-border/30">
        {recentEvents.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">No recent activity</div>
        ) : (
          recentEvents.map((event) => {
            const config = typeConfig[event.type] ?? typeConfig.heartbeat;
            const Icon = config.icon;
            const data = (event.data as Record<string, unknown>) ?? {};
            const message = (data.message as string) ??
              (event.type === "app_usage" ? `Active: ${data.app_name || data.name || "App"}` :
               event.type === "web_activity" ? `Browsing: ${data.title || data.url || "Web"}` :
               event.type === "file" ? `${data.action || "change"}: ${data.path || "file"}` :
               event.type === "usb" ? `USB ${data.action || "event"}: ${data.usb_device_name || data.name || "device"}` :
               `${event.type} event`);
            return (
              <div key={event.id} className="flex items-start gap-3 p-4 hover:bg-accent/50 transition-colors">
                <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", config.color)}>
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground truncate">{message}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {event.username ?? "—"} · {new Date(event.ts * 1000).toLocaleTimeString()}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
