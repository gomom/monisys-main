import { useMemo, useState } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { useDevices, useEvents, useMonitoredShares } from "@/hooks/useSupabaseData";
import { useDeviceStatuses } from "@/hooks/useDeviceStatus";
import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { logAuditAction } from "@/lib/audit-log";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  FolderTree, Plus, Trash2, Pencil, Loader2, Search, FolderPlus, FolderMinus,
  FilePlus, FileEdit, FileMinus, Activity, Server, CalendarClock,
} from "lucide-react";

interface ShareRow {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
  scan_interval_seconds: number | null;
  target_device_ids: string[];
}

interface ShareFormState {
  id: string | null;
  name: string;
  path: string;
  enabled: boolean;
  scanInterval: string;
  assignedDevice: string; // "" = all devices
}

const EMPTY_FORM: ShareFormState = { id: null, name: "", path: "", enabled: true, scanInterval: "", assignedDevice: "" };

const ACTION_META: Record<string, { label: string; icon: typeof FilePlus; class: string }> = {
  created: { label: "Created", icon: FilePlus, class: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20" },
  modified: { label: "Modified", icon: FileEdit, class: "bg-primary/10 text-primary border-primary/20" },
  deleted: { label: "Deleted", icon: FileMinus, class: "bg-destructive/10 text-destructive border-destructive/20" },
  renamed: { label: "Renamed", icon: FileEdit, class: "bg-warning/10 text-warning border-warning/20" },
  opened: { label: "Opened", icon: FileEdit, class: "bg-muted-foreground/10 text-muted-foreground border-border" },
};

const isToday = (ts: number) => {
  const d = new Date(ts * 1000);
  const now = new Date();
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
};

const StorageMonitoringPage = () => {
  const { profile, roles } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = roles.includes("admin") || roles.includes("manager");

  const { data: shares, isLoading: sharesLoading } = useMonitoredShares();
  const { data: devices } = useDevices();
  const { statuses: deviceStatuses } = useDeviceStatuses();
  const { data: allFileEvents, isLoading: eventsLoading } = useEvents("file", 2000);

  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ShareFormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<ShareRow | null>(null);

  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("all");
  const [shareFilter, setShareFilter] = useState("all");
  const [deviceFilter, setDeviceFilter] = useState("all");
  const [extFilter, setExtFilter] = useState("all");

  const sharePaths = useMemo(() => (shares ?? []).map((s: ShareRow) => s.path), [shares]);

  // Only events whose path falls under one of this company's configured
  // shares — deliberately scoped narrower than the general File Activity
  // page, which shows every watched path (Desktop/Documents/Downloads too).
  const shareEvents = useMemo(() => {
    if (!allFileEvents || sharePaths.length === 0) return [];
    return (allFileEvents as any[]).filter((e) => {
      const path = String(e.data?.path ?? "");
      return path && sharePaths.some((sp) => path.startsWith(sp));
    });
  }, [allFileEvents, sharePaths]);

  const todayEvents = useMemo(() => shareEvents.filter((e) => isToday(e.ts)), [shareEvents]);
  const countByAction = (action: string, kind?: string) =>
    todayEvents.filter((e) => e.data?.action === action && (!kind || e.data?.kind === kind)).length;

  const activeAgentCount = Object.values(deviceStatuses).filter((s) => s.status === "active" || s.status === "idle").length;

  const filteredEvents = useMemo(() => {
    let list = shareEvents;
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((e) =>
        String(e.data?.file_name ?? "").toLowerCase().includes(q) ||
        String(e.data?.path ?? "").toLowerCase().includes(q)
      );
    }
    if (actionFilter !== "all") list = list.filter((e) => e.data?.action === actionFilter);
    if (deviceFilter !== "all") list = list.filter((e) => e.device_id === deviceFilter);
    if (shareFilter !== "all") list = list.filter((e) => String(e.data?.path ?? "").startsWith(shareFilter));
    if (extFilter !== "all") {
      list = list.filter((e) => {
        const name = String(e.data?.file_name ?? "");
        const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() : "";
        return extFilter === "none" ? !ext : ext === extFilter;
      });
    }
    return list;
  }, [shareEvents, search, actionFilter, deviceFilter, shareFilter, extFilter]);

  const extensionOptions = useMemo(() => {
    const exts = new Set<string>();
    shareEvents.forEach((e) => {
      const name = String(e.data?.file_name ?? "");
      if (name.includes(".")) exts.add(name.split(".").pop()!.toLowerCase());
    });
    return Array.from(exts).sort();
  }, [shareEvents]);

  const deviceLabel = (deviceId: string) => devices?.find((d: any) => d.device_id === deviceId)?.device_id ?? deviceId;

  const openAddDialog = () => {
    setForm(EMPTY_FORM);
    setFormOpen(true);
  };

  const openEditDialog = (share: ShareRow) => {
    setForm({
      id: share.id,
      name: share.name,
      path: share.path,
      enabled: share.enabled,
      scanInterval: share.scan_interval_seconds ? String(share.scan_interval_seconds) : "",
      assignedDevice: share.target_device_ids?.[0] ?? "",
    });
    setFormOpen(true);
  };

  const saveShare = useMutation({
    mutationFn: async () => {
      const name = form.name.trim();
      const path = form.path.trim();
      if (!name) throw new Error("Share name is required");
      if (!path) throw new Error("Path is required");
      if (form.scanInterval) {
        const n = parseInt(form.scanInterval, 10);
        if (!Number.isFinite(n) || n < 30 || n > 86400) {
          throw new Error("Scan interval must be between 30 and 86400 seconds");
        }
      }
      const row = {
        company_id: profile?.company_id,
        name,
        path,
        enabled: form.enabled,
        scan_interval_seconds: form.scanInterval ? parseInt(form.scanInterval, 10) : null,
        target_device_ids: form.assignedDevice ? [form.assignedDevice] : [],
      };
      if (form.id) {
        const { error } = await supabase.from("monitored_shares").update(row).eq("id", form.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("monitored_shares").insert(row);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["monitored-shares"] });
      setFormOpen(false);
      toast.success(form.id ? "Share updated" : "Share added", {
        description: form.id ? undefined : "Assigned agent(s) will pick it up automatically within a couple of minutes.",
      });
      logAuditAction(form.id ? "update_monitored_share" : "create_monitored_share", "monitored_shares", form.id ?? undefined, { name: form.name, path: form.path });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleEnabled = useMutation({
    mutationFn: async (share: ShareRow) => {
      const { error } = await supabase.from("monitored_shares").update({ enabled: !share.enabled }).eq("id", share.id);
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["monitored-shares"] }),
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteShare = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("monitored_shares").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["monitored-shares"] });
      setDeleteTarget(null);
      toast.success("Share removed");
      logAuditAction("delete_monitored_share", "monitored_shares", deleteTarget?.id);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <AppLayout title="Storage Monitoring" subtitle="Network share file & folder activity">
      <div className="space-y-6">
        {/* Summary cards */}
        <div className="flex flex-wrap gap-3">
          {[
            { label: "Monitored Shares", value: (shares ?? []).length, icon: FolderTree },
            { label: "Active Agents", value: activeAgentCount, icon: Server },
            { label: "Events Today", value: todayEvents.length, icon: Activity },
            { label: "Files Created", value: countByAction("created", "file"), icon: FilePlus },
            { label: "Files Modified", value: countByAction("modified", "file"), icon: FileEdit },
            { label: "Files Deleted", value: countByAction("deleted", "file"), icon: FileMinus },
            { label: "Folders Created", value: countByAction("created", "folder"), icon: FolderPlus },
            { label: "Folders Deleted", value: countByAction("deleted", "folder"), icon: FolderMinus },
          ].map((card) => (
            <div key={card.label} className="glass-card rounded-lg px-4 py-2.5 flex items-center gap-2">
              <card.icon className="h-4 w-4 text-primary shrink-0" />
              <span className="text-sm font-semibold text-foreground">{card.value}</span>
              <span className="text-xs text-muted-foreground">{card.label}</span>
            </div>
          ))}
        </div>

        <Tabs defaultValue="shares" className="space-y-4">
          <TabsList>
            <TabsTrigger value="shares">Configure Shares</TabsTrigger>
            <TabsTrigger value="events">Event Log</TabsTrigger>
          </TabsList>

          {/* ── Configure Shares ── */}
          <TabsContent value="shares" className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground max-w-lg">
                Assigned agents poll for changes here every couple of minutes and start/stop watching
                automatically — no need to edit config.json or restart the agent.
              </p>
              {isAdmin && (
                <Button size="sm" className="gap-1.5" onClick={openAddDialog}>
                  <Plus className="h-3.5 w-3.5" /> Add Share
                </Button>
              )}
            </div>

            {sharesLoading ? (
              <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (shares ?? []).length === 0 ? (
              <div className="glass-card rounded-xl p-12 text-center">
                <FolderTree className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
                <p className="text-sm text-muted-foreground">No network shares configured yet.</p>
              </div>
            ) : (
              <div className="glass-card rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-accent/30">
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Name</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Path</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Assigned Agent</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Monitoring</th>
                        {isAdmin && <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {(shares as ShareRow[]).map((share) => (
                        <tr key={share.id} className="border-b border-border/50 hover:bg-accent/20">
                          <td className="p-3 font-medium text-foreground">{share.name}</td>
                          <td className="p-3 font-mono text-xs text-muted-foreground">{share.path}</td>
                          <td className="p-3 text-muted-foreground">
                            {share.target_device_ids.length === 0 ? (
                              <Badge variant="outline" className="text-[10px]">All Devices</Badge>
                            ) : (
                              share.target_device_ids.map((id) => (
                                <Badge key={id} variant="outline" className="text-[10px] font-mono mr-1">{deviceLabel(id)}</Badge>
                              ))
                            )}
                          </td>
                          <td className="p-3">
                            <Switch checked={share.enabled} onCheckedChange={() => toggleEnabled.mutate(share)} disabled={!isAdmin || toggleEnabled.isPending} />
                          </td>
                          {isAdmin && (
                            <td className="p-3">
                              <div className="flex items-center gap-1.5">
                                <button className="p-1.5 text-muted-foreground hover:text-foreground rounded-md hover:bg-muted transition-colors" onClick={() => openEditDialog(share)}>
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button className="p-1.5 text-muted-foreground hover:text-destructive rounded-md hover:bg-destructive/10 transition-colors" onClick={() => setDeleteTarget(share)}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </TabsContent>

          {/* ── Event Log ── */}
          <TabsContent value="events" className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[180px] max-w-sm">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input placeholder="Search file name or path..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 h-8 text-xs" />
              </div>
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="Event Type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Events</SelectItem>
                  {Object.entries(ACTION_META).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={shareFilter} onValueChange={setShareFilter}>
                <SelectTrigger className="w-40 h-8 text-xs"><SelectValue placeholder="Share" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Shares</SelectItem>
                  {(shares ?? []).map((s: ShareRow) => <SelectItem key={s.id} value={s.path}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={deviceFilter} onValueChange={setDeviceFilter}>
                <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="Agent" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Agents</SelectItem>
                  {(devices ?? []).map((d: any) => <SelectItem key={d.device_id} value={d.device_id}>{d.device_id}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={extFilter} onValueChange={setExtFilter}>
                <SelectTrigger className="w-32 h-8 text-xs"><SelectValue placeholder="Extension" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Types</SelectItem>
                  {extensionOptions.map((ext) => <SelectItem key={ext} value={ext}>.{ext}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground ml-auto">{filteredEvents.length} events</p>
            </div>

            {eventsLoading ? (
              <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (shares ?? []).length === 0 ? (
              <div className="glass-card rounded-xl p-12 text-center">
                <p className="text-sm text-muted-foreground">Configure a network share above to start seeing events here.</p>
              </div>
            ) : filteredEvents.length === 0 ? (
              <div className="glass-card rounded-xl p-12 text-center">
                <p className="text-sm text-muted-foreground">No events match your filters yet.</p>
              </div>
            ) : (
              <div className="glass-card rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[600px] overflow-y-auto">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-card z-10">
                      <tr className="border-b border-border bg-accent/30">
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Time</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Event</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Type</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Name</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Path</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">User</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Agent</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Size</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredEvents.slice(0, 500).map((e: any) => {
                        const action = String(e.data?.action ?? "");
                        const meta = ACTION_META[action] ?? { label: action || "—", icon: FileEdit, class: "bg-muted text-muted-foreground border-border" };
                        const Icon = meta.icon;
                        return (
                          <tr key={e.id} className="border-b border-border/50 hover:bg-accent/20">
                            <td className="p-3 text-xs text-muted-foreground font-mono whitespace-nowrap">
                              <CalendarClock className="h-3 w-3 inline mr-1 -mt-0.5" />
                              {new Date(e.ts * 1000).toLocaleString()}
                            </td>
                            <td className="p-3">
                              <Badge variant="outline" className={cn("text-[10px] border gap-1", meta.class)}>
                                <Icon className="h-3 w-3" /> {meta.label}
                              </Badge>
                            </td>
                            <td className="p-3 text-xs text-muted-foreground capitalize">{e.data?.kind ?? "file"}</td>
                            <td className="p-3 text-xs text-foreground font-medium">{e.data?.file_name ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono max-w-[240px] truncate" title={e.data?.path}>{e.data?.path ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground">{e.username ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono">{e.device_id}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono">
                              {e.data?.file_size ? `${Math.round(e.data.file_size / 1024)} KB` : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {filteredEvents.length > 500 && (
                  <p className="text-xs text-muted-foreground text-center py-2 border-t border-border">
                    Showing the most recent 500 of {filteredEvents.length} matching events — narrow with filters above to see more.
                  </p>
                )}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </div>

      {/* Add/Edit Share Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderTree className="h-4 w-4 text-primary" /> {form.id ? "Edit Share" : "Add Network Share"}
            </DialogTitle>
            <DialogDescription>
              The assigned agent(s) will recursively watch this path for file and folder changes.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs">Share Name *</Label>
              <Input placeholder="e.g. Engineering Projects" value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} className="mt-1 h-8 text-xs" />
            </div>
            <div>
              <Label className="text-xs">Path *</Label>
              <Input placeholder="\\nutshell01\project  or  /mnt/share/anas" value={form.path} onChange={(e) => setForm((p) => ({ ...p, path: e.target.value }))} className="mt-1 h-8 text-xs font-mono" />
              <p className="text-[11px] text-muted-foreground mt-1">
                Enter it exactly as the assigned agent's OS should see it — a Windows UNC path and the
                local mount point a Linux/macOS agent already has that same share at are different
                strings, so mixed-OS agents need one share entry per OS.
              </p>
            </div>
            <div>
              <Label className="text-xs">Assigned Agent</Label>
              <Select value={form.assignedDevice || "all"} onValueChange={(v) => setForm((p) => ({ ...p, assignedDevice: v === "all" ? "" : v }))}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Devices</SelectItem>
                  {(devices ?? []).map((d: any) => <SelectItem key={d.device_id} value={d.device_id}>{d.device_id}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Scan Interval <span className="text-muted-foreground">(optional, seconds)</span></Label>
              <Input type="number" min={30} max={86400} placeholder="Reserved for future use" value={form.scanInterval} onChange={(e) => setForm((p) => ({ ...p, scanInterval: e.target.value }))} className="mt-1 h-8 text-xs max-w-40" />
              <p className="text-[11px] text-muted-foreground mt-1">
                Watching is real-time (event-driven), not polling — this is stored for a possible future baseline-rescan fallback and doesn't change current behavior.
              </p>
            </div>
            <div className="flex items-center justify-between pt-1">
              <Label className="text-xs">Enable Monitoring</Label>
              <Switch checked={form.enabled} onCheckedChange={(v) => setForm((p) => ({ ...p, enabled: v }))} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={saveShare.isPending}>Cancel</Button>
            <Button onClick={() => saveShare.mutate()} disabled={saveShare.isPending || !form.name.trim() || !form.path.trim()}>
              {saveShare.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Plus className="h-3.5 w-3.5 mr-1" />}
              {form.id ? "Save Changes" : "Add Share"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove Monitored Share?</AlertDialogTitle>
            <AlertDialogDescription>
              Assigned agent(s) will stop watching <strong>{deleteTarget?.path}</strong> within a couple of
              minutes. Past events already recorded for this path are not deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteTarget && deleteShare.mutate(deleteTarget.id)}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
};

export default StorageMonitoringPage;
