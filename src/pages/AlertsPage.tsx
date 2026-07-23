import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AlertTriangle, Bell, Check, Clock, Info, X, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

const severityConfig: Record<string, { color: string; bg: string; border: string; icon: React.ElementType }> = {
  critical: { color: "text-destructive", bg: "bg-destructive/10", border: "border-destructive/30", icon: AlertTriangle },
  high: { color: "text-destructive", bg: "bg-destructive/10", border: "border-destructive/30", icon: AlertTriangle },
  medium: { color: "text-warning", bg: "bg-warning/10", border: "border-warning/30", icon: AlertTriangle },
  low: { color: "text-primary", bg: "bg-primary/10", border: "border-primary/30", icon: Info },
};

const statusStyles: Record<string, string> = {
  active: "bg-destructive/10 text-destructive",
  resolved: "bg-success/10 text-success",
};

const AlertsPage = () => {
  const [statusFilter, setStatusFilter] = useState("all");
  const queryClient = useQueryClient();

  const { data: alerts, isLoading } = useQuery({
    queryKey: ["alerts-page"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("alerts")
        .select("*")
        .order("ts", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const allAlerts = alerts ?? [];
  const counts = {
    active: allAlerts.filter((a) => !a.resolved).length,
    resolved: allAlerts.filter((a) => a.resolved).length,
  };

  const filtered = allAlerts.filter((a) => {
    if (statusFilter === "active") return !a.resolved;
    if (statusFilter === "resolved") return a.resolved;
    return true;
  });

  const updateStatus = async (id: string, resolved: boolean) => {
    await supabase.from("alerts").update({ resolved }).eq("id", id);
    queryClient.invalidateQueries({ queryKey: ["alerts-page"] });
    queryClient.invalidateQueries({ queryKey: ["alerts"] });
    toast.success(resolved ? "Alert resolved" : "Alert reopened");
  };

  return (
    <AppLayout title="Alerts" subtitle="Monitor and manage automated activity alerts">
      <div className="space-y-4">
        {/* Stats */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-card border border-destructive/20 rounded-xl p-3 shadow-card">
            <p className="text-2xl font-bold text-destructive">{counts.active}</p>
            <p className="text-xs text-muted-foreground">Active alerts</p>
          </div>
          <div className="bg-card border border-success/20 rounded-xl p-3 shadow-card">
            <p className="text-2xl font-bold text-success">{counts.resolved}</p>
            <p className="text-xs text-muted-foreground">Resolved</p>
          </div>
          <div className="bg-card border border-border rounded-xl p-3 shadow-card">
            <p className="text-2xl font-bold text-foreground">{allAlerts.length}</p>
            <p className="text-xs text-muted-foreground">Total</p>
          </div>
        </div>

        {/* Filter pills */}
        <div className="flex gap-2">
          {[
            { key: "all", label: "All", count: allAlerts.length },
            { key: "active", label: "Active", count: counts.active },
            { key: "resolved", label: "Resolved", count: counts.resolved },
          ].map((s) => (
            <button
              key={s.key}
              onClick={() => setStatusFilter(s.key)}
              className={`px-4 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors ${
                statusFilter === s.key
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {s.label} ({s.count})
            </button>
          ))}
        </div>

        {/* Alert list */}
        {isLoading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center py-16 text-muted-foreground bg-card border border-border rounded-xl">
            <Bell className="h-10 w-10 opacity-20 mb-3" />
            <p className="text-sm">
              {allAlerts.length === 0
                ? "No alerts yet — alerts are generated automatically by monitoring agents"
                : "No alerts in this category"}
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {filtered.map((alert) => {
              const sev = severityConfig[alert.severity] || severityConfig.low;
              const TypeIcon = sev.icon;
              return (
                <div
                  key={alert.id}
                  className={`bg-card border rounded-xl p-4 shadow-card flex items-start gap-4 ${sev.border} hover:border-opacity-60 transition-all`}
                >
                  <div className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 ${sev.bg}`}>
                    <TypeIcon className={`h-4 w-4 ${sev.color}`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div>
                        <p className="text-sm font-medium text-foreground">{alert.message}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          <span className="text-foreground font-medium">{alert.username || "Unknown"}</span>
                          {" · "}{alert.device_id}{" · "}
                          {new Date(alert.ts * 1000).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase ${
                            alert.resolved ? statusStyles.resolved : statusStyles.active
                          }`}
                        >
                          {alert.resolved ? "resolved" : "active"}
                        </span>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase ${sev.bg} ${sev.color}`}>
                          {alert.severity}
                        </span>
                      </div>
                    </div>
                    {!alert.resolved && (
                      <div className="flex gap-2 mt-3">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-[11px] border-border gap-1"
                          onClick={() => updateStatus(alert.id, true)}
                        >
                          <Check className="h-3 w-3" /> Resolve
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AppLayout>
  );
};

export default AlertsPage;
