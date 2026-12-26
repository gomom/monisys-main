import { useDevices } from "@/hooks/useSupabaseData";
import { computeStatus, useDeviceStatuses, getStatusBadgeClasses, getStatusLabel } from "@/hooks/useDeviceStatus";
import { serverNow } from "@/lib/serverClock";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export function OnlineUsersWidget() {
  const { data: devices } = useDevices();
  const { statuses } = useDeviceStatuses();

  const enriched = (devices ?? []).map((d) => ({
    ...d,
    computedStatus: statuses[d.device_id]?.status ?? computeStatus(null, d.last_seen ? new Date(d.last_seen).getTime() : null, serverNow()),
    lastApp: statuses[d.device_id]?.last_app ?? null,
  }));

  const active = enriched.filter((d) => d.computedStatus === "active");
  const idle = enriched.filter((d) => d.computedStatus === "idle");
  const offline = enriched.filter((d) => d.computedStatus === "offline");

  return (
    <div className="glass-card rounded-xl">
      <div className="border-b border-border/50 p-4">
        <h3 className="text-sm font-semibold text-foreground">Device Status</h3>
        <p className="text-xs text-muted-foreground mt-0.5">
          {active.length} active · {idle.length} idle · {offline.length} offline
        </p>
      </div>
      <div className="p-4 space-y-2">
        {enriched.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-4">No devices connected</p>
        ) : (
          [...active, ...idle, ...offline].slice(0, 8).map((device) => (
            <div key={device.id} className="flex items-center gap-3 rounded-lg p-2 hover:bg-accent/50 transition-colors">
              <div className="relative">
                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-xs font-semibold text-foreground">
                  {(device.username ?? device.device_id).slice(0, 2).toUpperCase()}
                </div>
                <div
                  className={cn(
                    "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card",
                    device.computedStatus === "active" ? "bg-emerald-500" :
                    device.computedStatus === "idle" ? "bg-amber-500" : "bg-muted-foreground"
                  )}
                />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-foreground truncate">{device.username ?? device.device_id}</p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {device.lastApp || device.device_id}
                </p>
              </div>
              <Badge variant="outline" className={cn("text-[10px] border", getStatusBadgeClasses(device.computedStatus))}>
                {getStatusLabel(device.computedStatus)}
              </Badge>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
