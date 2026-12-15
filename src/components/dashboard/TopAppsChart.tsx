import { useEvents } from "@/hooks/useSupabaseData";
import { cn } from "@/lib/utils";

const categoryColors: Record<string, string> = {
  productive: "bg-success",
  unproductive: "bg-destructive",
  neutral: "bg-muted-foreground",
};

export function TopAppsChart() {
  const { data: events } = useEvents("app_usage");
  
  // Aggregate app usage from events
  const appMap = new Map<string, number>();
  (events ?? []).forEach((e) => {
    const appName = String((e.data as Record<string, unknown>)?.app_name ?? (e.data as Record<string, unknown>)?.app ?? "Unknown");
    appMap.set(appName, (appMap.get(appName) ?? 0) + 1);
  });
  
  const topApps = Array.from(appMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, count]) => ({ name, count }));
  
  const maxCount = Math.max(...topApps.map((a) => a.count), 1);

  return (
    <div className="glass-card rounded-xl">
      <div className="border-b border-border/50 p-4">
        <h3 className="text-sm font-semibold text-foreground">Top Applications</h3>
        <p className="text-xs text-muted-foreground mt-0.5">By event count</p>
      </div>
      <div className="p-4 space-y-3">
        {topApps.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">No app usage data yet</p>
        ) : (
          topApps.map((app) => (
            <div key={app.name} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-foreground">{app.name}</span>
                <span className="text-muted-foreground">{app.count} events</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-accent">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${(app.count / maxCount) * 100}%` }}
                />
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
