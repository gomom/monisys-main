import { useAlerts } from "@/hooks/useSupabaseData";
import { AlertTriangle, Usb, FileText, Clock, Ban } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const typeIcons: Record<string, typeof Usb> = { usb: Usb, file: FileText, idle: Clock, blacklist: Ban };
const severityStyles: Record<string, string> = {
  critical: "bg-destructive/10 text-destructive border-destructive/20",
  high: "bg-warning/10 text-warning border-warning/20",
  medium: "bg-primary/10 text-primary border-primary/20",
  low: "bg-muted text-muted-foreground border-border",
};

export function AlertsWidget() {
  const { data: alerts } = useAlerts(false);
  const unresolvedAlerts = alerts ?? [];

  return (
    <div className="glass-card rounded-xl">
      <div className="flex items-center justify-between border-b border-border/50 p-4">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <h3 className="text-sm font-semibold text-foreground">Active Alerts</h3>
        </div>
        <Badge variant="secondary" className="text-xs">{unresolvedAlerts.length}</Badge>
      </div>
      <div className="divide-y divide-border/30">
        {unresolvedAlerts.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">No active alerts</div>
        ) : (
          unresolvedAlerts.slice(0, 5).map((alert) => {
            const Icon = typeIcons[alert.type] ?? Ban;
            const sevStyle = severityStyles[alert.severity] ?? severityStyles.medium;
            return (
              <div key={alert.id} className="flex items-start gap-3 p-4 hover:bg-accent/50 transition-colors">
                <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", sevStyle)}>
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-foreground">{alert.message}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {alert.username ?? "—"} · {new Date(alert.ts * 1000).toLocaleTimeString()}
                  </p>
                </div>
                <Badge className={cn("text-[10px] shrink-0 border", sevStyle)}>{alert.severity}</Badge>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
