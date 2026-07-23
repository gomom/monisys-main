import { AppLayout } from "@/components/layout/AppLayout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Trash2, Loader2, AlertTriangle, CheckCircle2 } from "lucide-react";
import { StorageUsageWidget } from "@/components/settings/StorageUsageWidget";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { useToast } from "@/hooks/use-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";

const RETENTION_PRESETS = [
  { label: "7 days", value: "7" },
  { label: "14 days", value: "14" },
  { label: "30 days", value: "30" },
  { label: "60 days", value: "60" },
  { label: "90 days", value: "90" },
  { label: "180 days", value: "180" },
  { label: "365 days", value: "365" },
  { label: "Custom", value: "custom" },
];

const DATA_TABLES = [
  { id: "events", label: "Activity Events", description: "App usage, web activity, file events, searches" },
  { id: "alerts", label: "Alerts", description: "System alerts and notifications" },
  { id: "screenshots", label: "Screenshots", description: "Captured screen images" },
  { id: "sessions", label: "Sessions", description: "Completed login/logout sessions" },
  { id: "usb_events", label: "USB Events", description: "USB device connection history" },
];

const SettingsPage = () => {
  const { toast } = useToast();
  const [blacklistedApps, setBlacklistedApps] = useState([
    "BitTorrent",
    "uTorrent",
    "TikTok",
  ]);
  const [newApp, setNewApp] = useState("");

  // Data retention state
  const [retentionPreset, setRetentionPreset] = useState("90");
  const [customDays, setCustomDays] = useState("90");
  const [selectedTables, setSelectedTables] = useState<string[]>(
    DATA_TABLES.map((t) => t.id)
  );
  const [isPurging, setIsPurging] = useState(false);
  const [purgeResults, setPurgeResults] = useState<Record<string, number> | null>(null);

  const retentionDays = retentionPreset === "custom" ? parseInt(customDays || "90", 10) : parseInt(retentionPreset, 10);

  const addApp = () => {
    if (newApp.trim() && !blacklistedApps.includes(newApp.trim())) {
      setBlacklistedApps([...blacklistedApps, newApp.trim()]);
      setNewApp("");
    }
  };

  const removeApp = (app: string) => {
    setBlacklistedApps(blacklistedApps.filter((a) => a !== app));
  };

  const toggleTable = (tableId: string) => {
    setSelectedTables((prev) =>
      prev.includes(tableId)
        ? prev.filter((t) => t !== tableId)
        : [...prev, tableId]
    );
  };

  const handlePurge = async () => {
    if (selectedTables.length === 0) {
      toast({ title: "No tables selected", description: "Select at least one data category to purge.", variant: "destructive" });
      return;
    }
    setIsPurging(true);
    setPurgeResults(null);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      if (!token) {
        toast({ title: "Authentication required", description: "Please log in to perform this action.", variant: "destructive" });
        return;
      }

      const response = await supabase.functions.invoke("purge-old-data", {
        body: {
          retention_days: retentionDays,
          tables: selectedTables,
        },
      });

      if (response.error) {
        throw new Error(response.error.message || "Purge failed");
      }

      const result = response.data;
      setPurgeResults(result.deleted);
      logAuditAction("purge_data", "settings", undefined, { retention_days: retentionDays, tables: selectedTables, total_deleted: result.total_deleted });
      toast({
        title: "Data purged successfully",
        description: `Removed ${result.total_deleted} records older than ${retentionDays} days.`,
      });
    } catch (err: any) {
      toast({
        title: "Purge failed",
        description: err.message || "An error occurred while purging data.",
        variant: "destructive",
      });
    } finally {
      setIsPurging(false);
    }
  };

  return (
    <AppLayout title="Settings" subtitle="Platform configuration">
      <div className="max-w-2xl space-y-8">
        {/* Screenshot Settings */}
        <section className="glass-card rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-foreground">Screenshot Capture</h3>
          <Separator />
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm text-foreground">Enable Screenshots</Label>
              <p className="text-xs text-muted-foreground mt-0.5">Capture periodic screenshots from monitored devices</p>
            </div>
            <Switch defaultChecked />
          </div>
          <div className="space-y-2">
            <Label className="text-sm text-foreground">Capture Interval (minutes)</Label>
            <Input type="number" defaultValue={5} className="max-w-32" />
          </div>
        </section>

        {/* App Blacklist */}
        <section className="glass-card rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-foreground">Application Blacklist</h3>
          <Separator />
          <div className="flex gap-2">
            <Input
              placeholder="Add application name..."
              value={newApp}
              onChange={(e) => setNewApp(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && addApp()}
            />
            <Button onClick={addApp} size="sm">Add</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {blacklistedApps.map((app) => (
              <Badge key={app} variant="secondary" className="gap-1 pr-1">
                {app}
                <button onClick={() => removeApp(app)} className="rounded-full p-0.5 hover:bg-accent transition-colors">
                  <X className="h-3 w-3" />
                </button>
              </Badge>
            ))}
          </div>
        </section>

        {/* Alert Rules */}
        <section className="glass-card rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-semibold text-foreground">Alert Rules</h3>
          <Separator />
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm text-foreground">USB Detection</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Alert when USB devices are connected</p>
              </div>
              <Switch defaultChecked />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm text-foreground">Idle Alert</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Alert after extended idle periods</p>
              </div>
              <Switch defaultChecked />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm text-foreground">Blacklisted App Alert</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Alert when blacklisted applications are used</p>
              </div>
              <Switch defaultChecked />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <Label className="text-sm text-foreground">Bulk File Operations</Label>
                <p className="text-xs text-muted-foreground mt-0.5">Alert on mass file deletion or modification</p>
              </div>
              <Switch defaultChecked />
            </div>
          </div>
        </section>

        {/* Storage Usage */}
        <StorageUsageWidget />

        {/* Data Retention & Purge */}
        <section className="glass-card rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-destructive" />
            <h3 className="text-sm font-semibold text-foreground">Data Retention & Cleanup</h3>
          </div>
          <Separator />

          {/* Retention Period */}
          <div className="space-y-2">
            <Label className="text-sm text-foreground">Retention Period</Label>
            <p className="text-xs text-muted-foreground">
              Data older than this period will be deleted when you purge.
            </p>
            <div className="flex items-center gap-3">
              <Select value={retentionPreset} onValueChange={setRetentionPreset}>
                <SelectTrigger className="max-w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RETENTION_PRESETS.map((p) => (
                    <SelectItem key={p.value} value={p.value}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {retentionPreset === "custom" && (
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={1}
                    max={730}
                    value={customDays}
                    onChange={(e) => setCustomDays(e.target.value)}
                    className="max-w-24"
                  />
                  <span className="text-xs text-muted-foreground">days</span>
                </div>
              )}
            </div>
          </div>

          {/* Select Tables */}
          <div className="space-y-3">
            <Label className="text-sm text-foreground">Data Categories to Purge</Label>
            <div className="space-y-2">
              {DATA_TABLES.map((table) => (
                <label
                  key={table.id}
                  className="flex items-center gap-3 p-2.5 rounded-lg border border-border/50 hover:bg-accent/30 transition-colors cursor-pointer"
                >
                  <Checkbox
                    checked={selectedTables.includes(table.id)}
                    onCheckedChange={() => toggleTable(table.id)}
                  />
                  <div className="flex-1 min-w-0">
                    <span className="text-sm font-medium text-foreground">{table.label}</span>
                    <p className="text-xs text-muted-foreground">{table.description}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Purge Results */}
          {purgeResults && (
            <div className="rounded-lg border border-border bg-accent/20 p-4 space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <CheckCircle2 className="h-4 w-4 text-primary" />
                Purge Complete
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {Object.entries(purgeResults).map(([table, count]) => (
                  <div key={table} className="flex justify-between text-xs">
                    <span className="text-muted-foreground capitalize">{table.replace("_", " ")}</span>
                    <span className="font-mono text-foreground">
                      {count >= 0 ? `${count} deleted` : "error"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Purge Button */}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                variant="destructive"
                className="w-full"
                disabled={isPurging || selectedTables.length === 0}
              >
                {isPurging ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Purging data...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4 mr-2" />
                    Purge Data Older Than {retentionDays} Days
                  </>
                )}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5 text-destructive" />
                  Confirm Data Purge
                </AlertDialogTitle>
                <AlertDialogDescription className="space-y-2">
                  <p>
                    This will permanently delete all data older than{" "}
                    <strong>{retentionDays} days</strong> from the following categories:
                  </p>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {selectedTables.map((t) => (
                      <li key={t} className="capitalize">{t.replace("_", " ")}</li>
                    ))}
                  </ul>
                  <p className="font-semibold text-destructive">
                    This action cannot be undone.
                  </p>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={handlePurge} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                  Yes, Purge Data
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </section>
      </div>
    </AppLayout>
  );
};

export default SettingsPage;
