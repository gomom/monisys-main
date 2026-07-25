import { AppLayout } from "@/components/layout/AppLayout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Trash2, Loader2, AlertTriangle, CheckCircle2, Save, ShieldAlert } from "lucide-react";
import { StorageUsageWidget } from "@/components/settings/StorageUsageWidget";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/useAuth";
import { useSettings } from "@/hooks/useSupabaseData";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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

const SCREENSHOT_INTERVAL_MIN = 30;
const SCREENSHOT_INTERVAL_MAX = 3600;
const RETENTION_DAYS_MIN = 1;
const RETENTION_DAYS_MAX = 730;
const IDLE_THRESHOLD_MIN = 1;
const IDLE_THRESHOLD_MAX = 1440;

interface AlertRules {
  usb: boolean;
  idle: boolean;
  blacklist: boolean;
  bulk_file: boolean;
}

const DEFAULT_ALERT_RULES: AlertRules = { usb: true, idle: true, blacklist: true, bulk_file: true };

const SettingsPage = () => {
  const { toast } = useToast();
  const { profile, roles } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = roles.includes("admin");

  const { data: settings, isLoading: isSettingsLoading } = useSettings();

  // Draft state — hydrated once from the persisted row, then edited locally
  // until "Save Settings" is clicked.
  const [hydrated, setHydrated] = useState(false);
  const [screenshotCaptureEnabled, setScreenshotCaptureEnabled] = useState(true);
  const [screenshotInterval, setScreenshotInterval] = useState("300");
  const [blacklistedApps, setBlacklistedApps] = useState<string[]>([]);
  const [newApp, setNewApp] = useState("");
  const [alertRules, setAlertRules] = useState<AlertRules>(DEFAULT_ALERT_RULES);
  const [idleThresholdMinutes, setIdleThresholdMinutes] = useState("30");
  const [retentionPreset, setRetentionPreset] = useState("90");
  const [customDays, setCustomDays] = useState("90");

  // Snapshot of the last-saved (or last-loaded) draft, to know whether there
  // are unsaved changes without a deep-equality library.
  const [savedSnapshot, setSavedSnapshot] = useState("");

  const retentionDays = retentionPreset === "custom" ? parseInt(customDays || "90", 10) : parseInt(retentionPreset, 10);

  const currentDraftJson = () =>
    JSON.stringify({
      screenshotCaptureEnabled,
      screenshotInterval,
      blacklistedApps,
      alertRules,
      idleThresholdMinutes,
      retentionDays,
    });
  const isDirty = hydrated && savedSnapshot !== "" && currentDraftJson() !== savedSnapshot;

  // Hydrate the draft from the DB row exactly once — later refetches (e.g. from
  // another tab) shouldn't clobber in-progress edits.
  useEffect(() => {
    if (hydrated || !settings) return;
    setScreenshotCaptureEnabled(settings.screenshot_capture_enabled ?? true);
    setScreenshotInterval(String(settings.screenshot_interval ?? 300));
    setBlacklistedApps(settings.blacklisted_apps ?? []);
    const rules = (settings.alert_rules as Partial<AlertRules> | null) ?? {};
    setAlertRules({
      usb: rules.usb !== false,
      idle: rules.idle !== false,
      blacklist: rules.blacklist !== false,
      bulk_file: rules.bulk_file !== false,
    });
    setIdleThresholdMinutes(String(settings.idle_alert_threshold_minutes ?? 30));
    const days = settings.data_retention_days ?? 90;
    const preset = RETENTION_PRESETS.find((p) => p.value === String(days));
    setRetentionPreset(preset ? preset.value : "custom");
    setCustomDays(String(days));
    setHydrated(true);
  }, [settings, hydrated]);

  // Seed the "saved" snapshot right after hydration so isDirty starts false.
  useEffect(() => {
    if (hydrated && savedSnapshot === "") setSavedSnapshot(currentDraftJson());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  const [selectedTables, setSelectedTables] = useState<string[]>(DATA_TABLES.map((t) => t.id));
  const [isPurging, setIsPurging] = useState(false);
  const [purgeResults, setPurgeResults] = useState<Record<string, number> | null>(null);

  const addApp = () => {
    const trimmed = newApp.trim();
    if (trimmed && !blacklistedApps.some((a) => a.toLowerCase() === trimmed.toLowerCase())) {
      setBlacklistedApps([...blacklistedApps, trimmed]);
      setNewApp("");
    }
  };

  const removeApp = (app: string) => {
    setBlacklistedApps(blacklistedApps.filter((a) => a !== app));
  };

  const toggleTable = (tableId: string) => {
    setSelectedTables((prev) =>
      prev.includes(tableId) ? prev.filter((t) => t !== tableId) : [...prev, tableId]
    );
  };

  const validateDraft = (): string | null => {
    const interval = parseInt(screenshotInterval, 10);
    if (!Number.isFinite(interval) || interval < SCREENSHOT_INTERVAL_MIN || interval > SCREENSHOT_INTERVAL_MAX) {
      return `Screenshot interval must be between ${SCREENSHOT_INTERVAL_MIN} and ${SCREENSHOT_INTERVAL_MAX} seconds.`;
    }
    if (!Number.isFinite(retentionDays) || retentionDays < RETENTION_DAYS_MIN || retentionDays > RETENTION_DAYS_MAX) {
      return `Data retention must be between ${RETENTION_DAYS_MIN} and ${RETENTION_DAYS_MAX} days.`;
    }
    const idleMinutes = parseInt(idleThresholdMinutes, 10);
    if (!Number.isFinite(idleMinutes) || idleMinutes < IDLE_THRESHOLD_MIN || idleMinutes > IDLE_THRESHOLD_MAX) {
      return `Idle alert threshold must be between ${IDLE_THRESHOLD_MIN} and ${IDLE_THRESHOLD_MAX} minutes.`;
    }
    if (blacklistedApps.some((a) => !a.trim())) {
      return "Blacklisted app names can't be blank.";
    }
    return null;
  };

  const saveSettings = useMutation({
    mutationFn: async () => {
      const validationError = validateDraft();
      if (validationError) throw new Error(validationError);
      if (!profile?.company_id) throw new Error("No company on this account — can't save settings.");

      const { data, error } = await supabase
        .from("settings")
        .upsert(
          {
            company_id: profile.company_id,
            screenshot_capture_enabled: screenshotCaptureEnabled,
            screenshot_interval: parseInt(screenshotInterval, 10),
            blacklisted_apps: blacklistedApps,
            alert_rules: alertRules,
            idle_alert_threshold_minutes: parseInt(idleThresholdMinutes, 10),
            data_retention_days: retentionDays,
          },
          { onConflict: "company_id" }
        )
        .select()
        .single();
      if (error) throw error;
      return data;
    },
    onSuccess: () => {
      setSavedSnapshot(currentDraftJson());
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      logAuditAction("update_settings", "settings", profile?.company_id, {
        screenshot_capture_enabled: screenshotCaptureEnabled,
        alert_rules: alertRules,
        data_retention_days: retentionDays,
      });
      toast({ title: "Settings saved", description: "Your changes are now live." });
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't save settings", description: err.message, variant: "destructive" });
    },
  });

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

  const disabled = !isAdmin || isSettingsLoading;

  return (
    <AppLayout title="Settings" subtitle="Platform configuration">
      <div className="max-w-2xl space-y-8">
        {/* Save bar */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex-1 min-w-0">
            {!isAdmin && (
              <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5" /> Only admins can change these settings — you can view them.
              </p>
            )}
            {isAdmin && isDirty && (
              <p className="text-xs text-warning">You have unsaved changes.</p>
            )}
          </div>
          {isAdmin && (
            <Button
              onClick={() => saveSettings.mutate()}
              disabled={isSettingsLoading || saveSettings.isPending || !isDirty}
              size="sm"
              className="gap-1.5"
            >
              {saveSettings.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Save Settings
            </Button>
          )}
        </div>

        {isSettingsLoading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <>
            {/* Screenshot Settings */}
            <section className="glass-card rounded-xl p-6 space-y-4">
              <h3 className="text-sm font-semibold text-foreground">Screenshot Capture</h3>
              <Separator />
              <div className="flex items-center justify-between">
                <div>
                  <Label className="text-sm text-foreground">Enable Screenshots</Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    When off, the server drops any screenshot an agent sends for this company — no image is stored, regardless of that device's local config.
                  </p>
                </div>
                <Switch checked={screenshotCaptureEnabled} onCheckedChange={setScreenshotCaptureEnabled} disabled={disabled} />
              </div>
              <div className="space-y-2">
                <Label className="text-sm text-foreground">Capture Interval (seconds)</Label>
                <Input
                  type="number"
                  min={SCREENSHOT_INTERVAL_MIN}
                  max={SCREENSHOT_INTERVAL_MAX}
                  value={screenshotInterval}
                  onChange={(e) => setScreenshotInterval(e.target.value)}
                  disabled={disabled}
                  className="max-w-32"
                />
                <p className="text-xs text-muted-foreground">
                  Reference value for new agent installs ({SCREENSHOT_INTERVAL_MIN}–{SCREENSHOT_INTERVAL_MAX}s) — each agent still reads its own interval from its local <code className="bg-accent px-1 py-0.5 rounded">config.json</code>, this doesn't push the change to running agents.
                </p>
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
                  disabled={disabled}
                />
                <Button onClick={addApp} size="sm" disabled={disabled || !newApp.trim()}>Add</Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {blacklistedApps.length === 0 && (
                  <p className="text-xs text-muted-foreground">No blacklisted apps — the Blacklisted App Alert below has nothing to match against.</p>
                )}
                {blacklistedApps.map((app) => (
                  <Badge key={app} variant="secondary" className="gap-1 pr-1">
                    {app}
                    <button onClick={() => removeApp(app)} disabled={disabled} className="rounded-full p-0.5 hover:bg-accent transition-colors disabled:pointer-events-none">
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
                  <Switch checked={alertRules.usb} onCheckedChange={(v) => setAlertRules((p) => ({ ...p, usb: v }))} disabled={disabled} />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm text-foreground">Idle Alert</Label>
                    <p className="text-xs text-muted-foreground mt-0.5">Alert after extended idle periods</p>
                  </div>
                  <Switch checked={alertRules.idle} onCheckedChange={(v) => setAlertRules((p) => ({ ...p, idle: v }))} disabled={disabled} />
                </div>
                {alertRules.idle && (
                  <div className="flex items-center justify-between pl-4 border-l-2 border-border/50 ml-1">
                    <Label className="text-xs text-muted-foreground">Idle threshold (minutes)</Label>
                    <Input
                      type="number"
                      min={IDLE_THRESHOLD_MIN}
                      max={IDLE_THRESHOLD_MAX}
                      value={idleThresholdMinutes}
                      onChange={(e) => setIdleThresholdMinutes(e.target.value)}
                      disabled={disabled}
                      className="max-w-24 h-8"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm text-foreground">Blacklisted App Alert</Label>
                    <p className="text-xs text-muted-foreground mt-0.5">Alert when blacklisted applications are used</p>
                  </div>
                  <Switch checked={alertRules.blacklist} onCheckedChange={(v) => setAlertRules((p) => ({ ...p, blacklist: v }))} disabled={disabled} />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm text-foreground">Bulk File Operations</Label>
                    <p className="text-xs text-muted-foreground mt-0.5">Alert on mass file deletion (5+ files in one batch)</p>
                  </div>
                  <Switch checked={alertRules.bulk_file} onCheckedChange={(v) => setAlertRules((p) => ({ ...p, bulk_file: v }))} disabled={disabled} />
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
                  Saved as this company's default via "Save Settings" above; purging below always uses whatever's selected right now.
                </p>
                <div className="flex items-center gap-3">
                  <Select value={retentionPreset} onValueChange={setRetentionPreset} disabled={disabled}>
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
                        min={RETENTION_DAYS_MIN}
                        max={RETENTION_DAYS_MAX}
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                        disabled={disabled}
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
                    disabled={!isAdmin || isPurging || selectedTables.length === 0}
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
          </>
        )}
      </div>
    </AppLayout>
  );
};

export default SettingsPage;
