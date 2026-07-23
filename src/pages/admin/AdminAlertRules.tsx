import { AppLayout } from "@/components/layout/AppLayout";
import { Bell, Clock, Globe, AlertTriangle, Info } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Link } from "react-router-dom";

interface AlertRule {
  id: string;
  type: string;
  label: string;
  description: string;
  threshold: number;
  unit: string;
  severity: "info" | "warning" | "critical";
  enabled: boolean;
  icon: React.ElementType;
}

const defaultRules: AlertRule[] = [
  { id: "idle_warning", type: "idle", label: "Idle Time Warning", description: "Alert when user is idle", threshold: 20, unit: "minutes", severity: "warning", enabled: true, icon: Clock },
  { id: "idle_critical", type: "idle", label: "Idle Time Critical", description: "Critical alert for extended idle", threshold: 60, unit: "minutes", severity: "critical", enabled: true, icon: Clock },
  { id: "unproductive_warning", type: "unproductive", label: "Unproductive Usage Warning", description: "Alert when unproductive usage exceeds threshold", threshold: 30, unit: "% of session", severity: "warning", enabled: true, icon: Globe },
  { id: "unproductive_critical", type: "unproductive", label: "Unproductive Usage Critical", description: "Critical alert for high unproductive usage", threshold: 50, unit: "% of session", severity: "critical", enabled: false, icon: Globe },
  { id: "overtime", type: "overtime", label: "Overtime Detection", description: "Alert when user works more than threshold hours/day", threshold: 10, unit: "hours/day", severity: "info", enabled: false, icon: Clock },
  { id: "new_device", type: "login", label: "New Device Login", description: "Alert when login is from a new or unrecognized device", threshold: 0, unit: "always", severity: "info", enabled: true, icon: AlertTriangle },
];

const severityColors: Record<string, string> = {
  info: "bg-primary/10 text-primary",
  warning: "bg-warning/10 text-warning",
  critical: "bg-destructive/10 text-destructive",
};

export default function AdminAlertRules() {
  const [rules, setRules] = useState<AlertRule[]>(defaultRules);

  const toggle = (id: string) => setRules(r => r.map(x => x.id === id ? { ...x, enabled: !x.enabled } : x));
  const updateThreshold = (id: string, value: number) => setRules(r => r.map(x => x.id === id ? { ...x, threshold: value } : x));
  const updateSeverity = (id: string, severity: AlertRule["severity"]) => setRules(r => r.map(x => x.id === id ? { ...x, severity } : x));

  const save = () => {
    toast.success("Alert rules saved — rules will apply to new activity events");
  };

  return (
    <AppLayout title="Admin — Alert Rules" subtitle="Configure automatic alert thresholds and conditions">
      <div className="max-w-3xl space-y-4">
        <Link to="/admin" className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1">← Back to Admin Panel</Link>

        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground">{rules.filter(r => r.enabled).length} rules active</p>
          <Button size="sm" className="h-8 text-xs" onClick={save}>Save Configuration</Button>
        </div>

        <div className="bg-primary/5 border border-primary/20 rounded-xl px-4 py-3 flex items-start gap-3">
          <Info className="h-4 w-4 text-primary shrink-0 mt-0.5" />
          <p className="text-xs text-muted-foreground">Alert rules define when the system automatically generates alerts. Monitoring agents evaluate these thresholds and report violations.</p>
        </div>

        <div className="space-y-3">
          {rules.map(rule => (
            <div key={rule.id} className={`bg-card border rounded-xl p-4 shadow-card transition-all ${rule.enabled ? "border-border" : "border-border/50 opacity-60"}`}>
              <div className="flex items-start gap-3">
                <div className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 ${severityColors[rule.severity]}`}>
                  <rule.icon className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-foreground">{rule.label}</p>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold ${severityColors[rule.severity]}`}>{rule.severity}</span>
                    </div>
                    <button
                      onClick={() => toggle(rule.id)}
                      className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors shrink-0 ${rule.enabled ? "bg-primary" : "bg-muted"}`}
                    >
                      <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform shadow ${rule.enabled ? "translate-x-4" : "translate-x-0.5"}`} />
                    </button>
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5">{rule.description}</p>

                  {rule.threshold > 0 && rule.enabled && (
                    <div className="flex items-center gap-3 mt-3">
                      <p className="text-xs text-muted-foreground whitespace-nowrap">Threshold:</p>
                      <input
                        type="number"
                        min={1}
                        value={rule.threshold}
                        onChange={e => updateThreshold(rule.id, Number(e.target.value))}
                        className="w-20 h-7 px-2 text-sm rounded-lg bg-muted border-0 text-foreground font-mono"
                      />
                      <span className="text-xs text-muted-foreground">{rule.unit}</span>
                      <select
                        value={rule.severity}
                        onChange={e => updateSeverity(rule.id, e.target.value as AlertRule["severity"])}
                        className="h-7 px-2 text-xs rounded-lg bg-muted border-0 text-foreground ml-auto"
                      >
                        <option value="info">Info</option>
                        <option value="warning">Warning</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
