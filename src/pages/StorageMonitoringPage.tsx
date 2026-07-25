import { useEffect, useMemo, useState } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { useDevices, useEvents, useMonitoredShares, normalizeFileEventAction } from "@/hooks/useSupabaseData";
import { useDeviceStatuses } from "@/hooks/useDeviceStatus";
import { supabase } from "@/integrations/supabase/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { logAuditAction } from "@/lib/audit-log";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { format, formatDistanceToNow, isToday, isYesterday, subDays } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ChartContainer, ChartTooltip, ChartTooltipContent,
} from "@/components/ui/chart";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, PieChart, Pie, Cell } from "recharts";
import {
  FolderTree, Plus, Trash2, Pencil, Loader2, Search, FolderPlus, FolderMinus,
  FilePlus, FileEdit, FileMinus, Activity, Server, CalendarClock, BarChart3, Zap,
  FileText, RefreshCw, FileDown, Filter, Laptop, Users, Clock, X, ArrowRight,
  CheckCircle2, AlertTriangle, HelpCircle, CalendarIcon, File, Folder, Eye,
} from "lucide-react";

interface ShareRow {
  id: string;
  name: string;
  path: string;
  enabled: boolean;
  scan_interval_seconds: number | null;
  target_device_ids: string[];
  last_watch_status: string | null;
  last_watch_error: string | null;
  last_reported_by: string | null;
  last_reported_at: string | null;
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

const ACTION_META: Record<string, { label: string; icon: typeof FilePlus; color: string; bg: string }> = {
  created:  { label: "Created",  icon: FilePlus,  color: "text-emerald-500", bg: "bg-emerald-500/10 border-emerald-500/20" },
  modified: { label: "Modified", icon: FileEdit,  color: "text-primary",     bg: "bg-primary/10 border-primary/20" },
  deleted:  { label: "Deleted",  icon: FileMinus, color: "text-destructive", bg: "bg-destructive/10 border-destructive/20" },
  renamed:  { label: "Renamed",  icon: FileEdit,  color: "text-warning",     bg: "bg-warning/10 border-warning/20" },
  opened:   { label: "Opened",   icon: Eye,       color: "text-muted-foreground", bg: "bg-muted-foreground/10 border-border" },
};
const ALL_ACTIONS = ["created", "modified", "deleted", "renamed", "opened"];
const CHART_COLORS = ["hsl(var(--success))", "hsl(var(--primary))", "hsl(var(--destructive))", "hsl(38, 92%, 50%)", "hsl(var(--chart-4))"];

const chartConfigs = {
  area: {
    created: { label: "Created", color: "hsl(var(--success))" },
    modified: { label: "Modified", color: "hsl(var(--primary))" },
    deleted: { label: "Deleted", color: "hsl(var(--destructive))" },
  },
  pie: { value: { label: "Count" } },
};

function dayLabel(ts: number) {
  const d = new Date(ts * 1000);
  if (isToday(d)) return "Today";
  if (isYesterday(d)) return "Yesterday";
  return format(d, "EEEE, MMMM d");
}

function formatSize(bytes: unknown): string {
  const n = Number(bytes);
  if (!n || isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function exportCSV(rows: any[]) {
  const headers = ["Time", "Event", "Type", "Name", "Path", "User", "Agent", "Size"];
  const csvRows = rows.map((e) => [
    new Date(e.ts * 1000).toISOString(), e.data?.action ?? "", e.data?.kind ?? "file",
    e.data?.file_name ?? "", e.data?.path ?? "", e.username ?? "", e.device_id, formatSize(e.data?.file_size),
  ]);
  const csv = [headers.join(","), ...csvRows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `storage_monitoring_${format(new Date(), "yyyy-MM-dd")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success("CSV exported");
}

function ShareStatusBadge({ share }: { share: ShareRow }) {
  if (!share.enabled) {
    return <Badge variant="outline" className="text-[10px] bg-muted text-muted-foreground border-border">Disabled</Badge>;
  }
  if (share.last_watch_status === "watching") {
    return (
      <Badge variant="outline" className="text-[10px] gap-1 bg-emerald-500/10 text-emerald-500 border-emerald-500/20">
        <CheckCircle2 className="h-3 w-3" /> Watching
      </Badge>
    );
  }
  if (share.last_watch_status === "error") {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Badge variant="outline" className="text-[10px] gap-1 bg-destructive/10 text-destructive border-destructive/20 cursor-help">
              <AlertTriangle className="h-3 w-3" /> Error
            </Badge>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs max-w-xs">
            {share.last_watch_error || "Unknown error"}
            {share.last_reported_by && <div className="text-muted-foreground mt-1">Reported by {share.last_reported_by}</div>}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }
  return (
    <Badge variant="outline" className="text-[10px] gap-1 bg-muted text-muted-foreground border-border">
      <HelpCircle className="h-3 w-3" /> Pending
    </Badge>
  );
}

const StorageMonitoringPage = () => {
  const { profile, roles } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = roles.includes("admin") || roles.includes("manager");

  const { data: shares, isLoading: sharesLoading, refetch: refetchShares } = useMonitoredShares();
  const { data: devices } = useDevices();
  const { statuses: deviceStatuses } = useDeviceStatuses();
  const { data: allFileEvents, isLoading: eventsLoading, refetch: refetchEvents } = useEvents("file", 2000);

  const [activeTab, setActiveTab] = useState("overview");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ShareFormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<ShareRow | null>(null);

  // Full Log filters
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState("all");
  const [shareFilter, setShareFilter] = useState("all");
  const [deviceFilter, setDeviceFilter] = useState("all");
  const [userFilter, setUserFilter] = useState("all");
  const [extFilter, setExtFilter] = useState("all");
  const [dateFrom, setDateFrom] = useState<Date | undefined>();
  const [dateTo, setDateTo] = useState<Date | undefined>();

  // Overview chip filters
  const [ovUserFilter, setOvUserFilter] = useState<string[]>([]);
  const [ovDeviceFilter, setOvDeviceFilter] = useState<string[]>([]);

  // Live feed filters
  const [liveSearch, setLiveSearch] = useState("");
  const [liveActionFilter, setLiveActionFilter] = useState<string[]>([]);
  const [liveDeviceFilter, setLiveDeviceFilter] = useState<string[]>([]);

  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  useEffect(() => {
    const channel = supabase
      .channel("storage-monitoring-realtime")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "events", filter: "type=eq.file" }, (payload) => {
        setLiveEvents((prev) => [payload.new, ...prev].slice(0, 50));
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  const sharePaths = useMemo(() => (shares ?? []).map((s: ShareRow) => s.path), [shares]);

  // Only events whose path falls under one of this company's configured
  // shares — deliberately narrower than File Activity, which shows every
  // watched path (Desktop/Documents/Downloads too).
  const shareEvents = useMemo(() => {
    if (!allFileEvents || sharePaths.length === 0) return [];
    const merged = [...liveEvents.filter((le) => !allFileEvents.some((e: any) => e.id === le.id)), ...allFileEvents];
    return merged
      .filter((e: any) => {
        const path = String(e.data?.path ?? "");
        return path && sharePaths.some((sp) => path.startsWith(sp));
      })
      .map((e: any) => ({ ...e, _action: normalizeFileEventAction(e.data?.action) }));
  }, [allFileEvents, liveEvents, sharePaths]);

  const deviceLabel = (deviceId: string) => devices?.find((d: any) => d.device_id === deviceId)?.device_id ?? deviceId;

  const uniqueUsers = useMemo(() => Array.from(new Set(shareEvents.map((e) => e.username).filter(Boolean))).sort() as string[], [shareEvents]);
  const uniqueDevices = useMemo(() => Array.from(new Set(shareEvents.map((e) => e.device_id))).sort(), [shareEvents]);
  const extensionOptions = useMemo(() => {
    const exts = new Set<string>();
    shareEvents.forEach((e) => {
      const name = String(e.data?.file_name ?? "");
      if (name.includes(".")) exts.add(name.split(".").pop()!.toLowerCase());
    });
    return Array.from(exts).sort();
  }, [shareEvents]);

  // ── Overview stats (respects the User/Device chip filters) ──
  const overviewEvents = useMemo(() => {
    let list = shareEvents;
    if (ovUserFilter.length) list = list.filter((e) => ovUserFilter.includes(e.username ?? ""));
    if (ovDeviceFilter.length) list = list.filter((e) => ovDeviceFilter.includes(e.device_id));
    return list;
  }, [shareEvents, ovUserFilter, ovDeviceFilter]);

  const todayEvents = useMemo(() => overviewEvents.filter((e) => isToday(new Date(e.ts * 1000))), [overviewEvents]);
  const yesterdayEvents = useMemo(() => {
    const y = subDays(new Date(), 1);
    return overviewEvents.filter((e) => {
      const d = new Date(e.ts * 1000);
      return d.getFullYear() === y.getFullYear() && d.getMonth() === y.getMonth() && d.getDate() === y.getDate();
    });
  }, [overviewEvents]);
  const eventsTrend = yesterdayEvents.length > 0 ? Math.round(((todayEvents.length - yesterdayEvents.length) / yesterdayEvents.length) * 100) : 0;
  const countByAction = (action: string, kind?: string) =>
    todayEvents.filter((e) => e._action === action && (!kind || (e.data?.kind ?? "file") === kind)).length;
  const activeAgentCount = Object.values(deviceStatuses).filter((s) => s.status === "active" || s.status === "idle").length;

  const areaData = useMemo(() => {
    const buckets: Record<string, { time: string; created: number; modified: number; deleted: number }> = {};
    overviewEvents.forEach((e) => {
      const hour = format(new Date(e.ts * 1000), "MMM d HH:00");
      if (!buckets[hour]) buckets[hour] = { time: hour, created: 0, modified: 0, deleted: 0 };
      if (e._action === "created") buckets[hour].created++;
      else if (e._action === "modified") buckets[hour].modified++;
      else if (e._action === "deleted") buckets[hour].deleted++;
    });
    return Object.values(buckets).slice(-24);
  }, [overviewEvents]);

  const pieData = useMemo(() => {
    const counts: Record<string, number> = {};
    overviewEvents.forEach((e) => { counts[e._action] = (counts[e._action] || 0) + 1; });
    return Object.entries(counts).map(([name, value]) => ({ name: ACTION_META[name]?.label ?? name, value }));
  }, [overviewEvents]);

  const topExtensions = useMemo(() => {
    const counts: Record<string, number> = {};
    overviewEvents.forEach((e) => {
      const name = String(e.data?.file_name ?? "");
      if (name.includes(".")) {
        const ext = name.split(".").pop()!.toLowerCase();
        counts[ext] = (counts[ext] || 0) + 1;
      }
    });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8);
  }, [overviewEvents]);

  const recentActivity = useMemo(() => {
    const sorted = [...overviewEvents].sort((a, b) => b.ts - a.ts).slice(0, 60);
    const grouped: { day: string; items: typeof sorted }[] = [];
    for (const entry of sorted) {
      const day = dayLabel(entry.ts);
      const last = grouped[grouped.length - 1];
      if (last && last.day === day) last.items.push(entry);
      else grouped.push({ day, items: [entry] });
    }
    return grouped;
  }, [overviewEvents]);

  // ── Live Feed ──
  const liveFeed = useMemo(() => {
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    let feed = shareEvents.filter((e) => e.ts * 1000 >= oneDayAgo);
    if (liveSearch) {
      const q = liveSearch.toLowerCase();
      feed = feed.filter((e) => String(e.data?.file_name ?? "").toLowerCase().includes(q) || String(e.data?.path ?? "").toLowerCase().includes(q));
    }
    if (liveActionFilter.length) feed = feed.filter((e) => liveActionFilter.includes(e._action));
    if (liveDeviceFilter.length) feed = feed.filter((e) => liveDeviceFilter.includes(e.device_id));
    return feed.sort((a, b) => b.ts - a.ts).slice(0, 100);
  }, [shareEvents, liveSearch, liveActionFilter, liveDeviceFilter]);

  // ── Full Log ──
  const filteredEvents = useMemo(() => {
    let list = shareEvents;
    if (search) {
      const q = search.toLowerCase();
      list = list.filter((e) => String(e.data?.file_name ?? "").toLowerCase().includes(q) || String(e.data?.path ?? "").toLowerCase().includes(q));
    }
    if (actionFilter !== "all") list = list.filter((e) => e._action === actionFilter);
    if (deviceFilter !== "all") list = list.filter((e) => e.device_id === deviceFilter);
    if (userFilter !== "all") list = list.filter((e) => (e.username ?? "") === userFilter);
    if (shareFilter !== "all") list = list.filter((e) => String(e.data?.path ?? "").startsWith(shareFilter));
    if (extFilter !== "all") {
      list = list.filter((e) => {
        const name = String(e.data?.file_name ?? "");
        const ext = name.includes(".") ? name.split(".").pop()?.toLowerCase() : "";
        return extFilter === "none" ? !ext : ext === extFilter;
      });
    }
    if (dateFrom) list = list.filter((e) => e.ts * 1000 >= dateFrom.getTime());
    if (dateTo) {
      const end = new Date(dateTo); end.setHours(23, 59, 59, 999);
      list = list.filter((e) => e.ts * 1000 <= end.getTime());
    }
    return list.sort((a, b) => b.ts - a.ts);
  }, [shareEvents, search, actionFilter, deviceFilter, userFilter, shareFilter, extFilter, dateFrom, dateTo]);

  const hasActiveFilters = search || actionFilter !== "all" || deviceFilter !== "all" || userFilter !== "all" || shareFilter !== "all" || extFilter !== "all" || dateFrom || dateTo;
  const clearFilters = () => {
    setSearch(""); setActionFilter("all"); setDeviceFilter("all"); setUserFilter("all");
    setShareFilter("all"); setExtFilter("all"); setDateFrom(undefined); setDateTo(undefined);
  };

  const handleRefresh = () => { void refetchEvents(); void refetchShares(); };

  // ── Configure Shares CRUD ──
  const openAddDialog = () => { setForm(EMPTY_FORM); setFormOpen(true); };
  const openEditDialog = (share: ShareRow) => {
    setForm({
      id: share.id, name: share.name, path: share.path, enabled: share.enabled,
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
        // Path changed → the previous watch status is no longer meaningful;
        // clear it so the UI shows "Pending" instead of a stale "Watching".
        const { data: prior } = await supabase.from("monitored_shares").select("path").eq("id", form.id).single();
        const clearStatus = prior && prior.path !== path;
        const { error } = await supabase.from("monitored_shares").update(
          clearStatus ? { ...row, last_watch_status: null, last_watch_error: null } : row
        ).eq("id", form.id);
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

  function StatCard({ title, value, icon: Icon, color, subtitle }: { title: string; value: number | string; icon: typeof Activity; color: string; subtitle?: string }) {
    return (
      <div className="relative overflow-hidden rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-4 hover:border-border transition-all">
        <div className="flex items-start justify-between">
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">{title}</p>
            <p className="text-2xl font-bold tracking-tight text-foreground">{value}</p>
            {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
          </div>
          <div className="flex h-9 w-9 items-center justify-center rounded-lg shrink-0" style={{ backgroundColor: `${color}15` }}>
            <Icon className="h-4 w-4" style={{ color }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <AppLayout title="Storage Monitoring" subtitle="Monitor file & folder activity on configured network shares">
      <div className="space-y-5">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <TabsList className="bg-card/80 border border-border/50">
              <TabsTrigger value="overview" className="gap-1.5 text-xs"><BarChart3 className="h-3.5 w-3.5" />Overview</TabsTrigger>
              <TabsTrigger value="live" className="gap-1.5 text-xs"><Zap className="h-3.5 w-3.5" />Live Feed</TabsTrigger>
              <TabsTrigger value="log" className="gap-1.5 text-xs"><FileText className="h-3.5 w-3.5" />Full Log</TabsTrigger>
              <TabsTrigger value="shares" className="gap-1.5 text-xs"><FolderTree className="h-3.5 w-3.5" />Configure Shares</TabsTrigger>
            </TabsList>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={handleRefresh}>
                <RefreshCw className="h-3 w-3" /> Refresh
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={() => exportCSV(filteredEvents)}>
                <FileDown className="h-3.5 w-3.5" /> Export
              </Button>
            </div>
          </div>

          {/* ━━━ OVERVIEW ━━━ */}
          <TabsContent value="overview" className="space-y-5 mt-5">
            {(shares ?? []).length === 0 ? (
              <div className="rounded-xl border border-border/50 bg-card/80 p-12 text-center">
                <FolderTree className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
                <p className="text-sm text-muted-foreground">Configure a network share to start seeing activity here.</p>
                <Button size="sm" className="gap-1.5 mt-3" onClick={() => setActiveTab("shares")}><Plus className="h-3.5 w-3.5" /> Configure Shares</Button>
              </div>
            ) : (
              <>
                {(uniqueUsers.length > 0 || uniqueDevices.length > 0) && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <Filter className="h-3.5 w-3.5 text-muted-foreground" />
                    {uniqueUsers.length > 0 && <span className="text-xs text-muted-foreground mr-1">User:</span>}
                    {uniqueUsers.slice(0, 8).map((u) => (
                      <button key={u} onClick={() => setOvUserFilter((p) => p.includes(u) ? p.filter((v) => v !== u) : [...p, u])}
                        className={cn("rounded-full px-3 py-1 text-[11px] font-medium transition-all", ovUserFilter.includes(u) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                      >{u}</button>
                    ))}
                    {uniqueDevices.length > 0 && <span className="text-xs text-muted-foreground ml-2 mr-1">Device:</span>}
                    {uniqueDevices.slice(0, 5).map((d) => (
                      <button key={d} onClick={() => setOvDeviceFilter((p) => p.includes(d) ? p.filter((v) => v !== d) : [...p, d])}
                        className={cn("rounded-full px-3 py-1 text-[11px] font-medium transition-all", ovDeviceFilter.includes(d) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                      >{d.length > 14 ? d.slice(0, 14) + "…" : d}</button>
                    ))}
                    {(ovUserFilter.length > 0 || ovDeviceFilter.length > 0) && (
                      <button onClick={() => { setOvUserFilter([]); setOvDeviceFilter([]); }} className="rounded-full px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/10 flex items-center gap-1">
                        <X className="h-3 w-3" /> Clear
                      </button>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-4 xl:grid-cols-8 gap-3">
                  <StatCard title="Monitored Shares" value={(shares ?? []).length} icon={FolderTree} color="hsl(var(--primary))" />
                  <StatCard title="Active Agents" value={activeAgentCount} icon={Server} color="hsl(var(--chart-4))" />
                  <StatCard title="Events Today" value={todayEvents.length} icon={Activity} color="hsl(var(--chart-1))" subtitle={eventsTrend !== 0 ? `${eventsTrend > 0 ? "+" : ""}${eventsTrend}% vs yesterday` : undefined} />
                  <StatCard title="Files Created" value={countByAction("created", "file")} icon={FilePlus} color="hsl(var(--success))" />
                  <StatCard title="Files Modified" value={countByAction("modified", "file")} icon={FileEdit} color="hsl(var(--primary))" />
                  <StatCard title="Files Deleted" value={countByAction("deleted", "file")} icon={FileMinus} color="hsl(var(--destructive))" />
                  <StatCard title="Folders Created" value={countByAction("created", "folder")} icon={FolderPlus} color="hsl(38, 92%, 50%)" />
                  <StatCard title="Folders Deleted" value={countByAction("deleted", "folder")} icon={FolderMinus} color="hsl(350, 89%, 60%)" />
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="lg:col-span-2 rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">Activity Trend</h3>
                        <p className="text-xs text-muted-foreground mt-0.5">File operations over time</p>
                      </div>
                      <div className="flex items-center gap-4 text-[11px]">
                        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Created</span>
                        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-blue-500" />Modified</span>
                        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-500" />Deleted</span>
                      </div>
                    </div>
                    {areaData.length > 0 ? (
                      <ChartContainer config={chartConfigs.area} className="h-[240px] w-full">
                        <AreaChart data={areaData}>
                          <defs>
                            <linearGradient id="smCreated" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--success))" stopOpacity={0.3} /><stop offset="95%" stopColor="hsl(var(--success))" stopOpacity={0} /></linearGradient>
                            <linearGradient id="smModified" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} /><stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient>
                            <linearGradient id="smDeleted" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="hsl(var(--destructive))" stopOpacity={0.3} /><stop offset="95%" stopColor="hsl(var(--destructive))" stopOpacity={0} /></linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" className="stroke-border/20" />
                          <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                          <YAxis tick={{ fontSize: 10 }} />
                          <ChartTooltip content={<ChartTooltipContent />} />
                          <Area type="monotone" dataKey="created" stroke="hsl(var(--success))" fill="url(#smCreated)" strokeWidth={2} />
                          <Area type="monotone" dataKey="modified" stroke="hsl(var(--primary))" fill="url(#smModified)" strokeWidth={2} />
                          <Area type="monotone" dataKey="deleted" stroke="hsl(var(--destructive))" fill="url(#smDeleted)" strokeWidth={2} />
                        </AreaChart>
                      </ChartContainer>
                    ) : <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data available</div>}
                  </div>

                  <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                    <h3 className="text-sm font-semibold text-foreground mb-1">Action Breakdown</h3>
                    <p className="text-xs text-muted-foreground mb-4">Distribution of operations</p>
                    {pieData.length > 0 ? (
                      <>
                        <ChartContainer config={chartConfigs.pie} className="h-[160px] w-full">
                          <PieChart>
                            <ChartTooltip content={<ChartTooltipContent />} />
                            <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={40} outerRadius={70} paddingAngle={2}>
                              {pieData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                            </Pie>
                          </PieChart>
                        </ChartContainer>
                        <div className="space-y-1.5 mt-3">
                          {pieData.map((item, i) => (
                            <div key={item.name} className="flex items-center justify-between text-xs">
                              <div className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} /><span className="text-muted-foreground">{item.name}</span></div>
                              <span className="font-medium">{item.value}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data</div>}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                    <h3 className="text-sm font-semibold text-foreground mb-1">Top File Types</h3>
                    <p className="text-xs text-muted-foreground mb-4">Most active file extensions</p>
                    {topExtensions.length > 0 ? (
                      <div className="space-y-2">
                        {topExtensions.map(([name, count], i) => {
                          const maxCount = topExtensions[0]?.[1] || 1;
                          const pct = (count / maxCount) * 100;
                          return (
                            <div key={name} className="flex items-center gap-2">
                              <File className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                              <span className="text-xs font-medium w-10">.{name}</span>
                              <div className="flex-1 h-5 rounded-md bg-muted/50 overflow-hidden">
                                <div className="h-full rounded-md" style={{ width: `${pct}%`, backgroundColor: CHART_COLORS[i % CHART_COLORS.length] + "40", borderLeft: `3px solid ${CHART_COLORS[i % CHART_COLORS.length]}` }} />
                              </div>
                              <span className="text-xs text-muted-foreground w-8 text-right">{count}</span>
                            </div>
                          );
                        })}
                      </div>
                    ) : <p className="text-sm text-muted-foreground">No data</p>}
                  </div>

                  <div className="lg:col-span-2 rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5 max-h-[400px] overflow-y-auto">
                    <div className="flex items-center justify-between mb-4">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">Recent Activity</h3>
                        <p className="text-xs text-muted-foreground mt-0.5">Latest operations on monitored shares</p>
                      </div>
                      <Button variant="ghost" size="sm" className="text-xs gap-1 h-7" onClick={() => setActiveTab("log")}>View all <ArrowRight className="h-3 w-3" /></Button>
                    </div>
                    {recentActivity.length === 0 ? (
                      <div className="py-12 text-center"><FolderTree className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" /><p className="text-sm text-muted-foreground">No activity yet</p></div>
                    ) : (
                      <div className="space-y-4">
                        {recentActivity.slice(0, 3).map((group) => (
                          <div key={group.day}>
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">{group.day}</p>
                            <div className="space-y-1">
                              {group.items.slice(0, 8).map((event) => {
                                const meta = ACTION_META[event._action] ?? ACTION_META.modified;
                                const Icon = meta.icon;
                                return (
                                  <div key={event.id} className="flex items-center gap-2.5 py-1.5 px-2 rounded-md hover:bg-accent/30 transition-colors">
                                    <div className={cn("flex h-6 w-6 items-center justify-center rounded-md", meta.bg)}><Icon className={cn("h-3 w-3", meta.color)} /></div>
                                    <span className="text-xs font-medium truncate flex-1">{event.data?.file_name ?? "—"}</span>
                                    <span className="text-[10px] text-muted-foreground">{event.username}</span>
                                    <span className="text-[10px] text-muted-foreground">{format(new Date(event.ts * 1000), "HH:mm")}</span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </TabsContent>

          {/* ━━━ LIVE FEED ━━━ */}
          <TabsContent value="live" className="space-y-4 mt-5">
            <div className="flex items-center gap-3">
              <span className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
              </span>
              <span className="text-sm font-semibold text-foreground">Real-Time Share Activity</span>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <div className="relative min-w-[200px] flex-1 max-w-xs">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input placeholder="Search file name or path…" value={liveSearch} onChange={(e) => setLiveSearch(e.target.value)} className="pl-9 h-8 text-xs bg-background/50" />
              </div>
              <div className="flex gap-1.5 items-center flex-wrap">
                {ALL_ACTIONS.map((a) => {
                  const meta = ACTION_META[a];
                  const active = liveActionFilter.includes(a);
                  return (
                    <button key={a} onClick={() => setLiveActionFilter((p) => p.includes(a) ? p.filter((v) => v !== a) : [...p, a])}
                      className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", active ? cn(meta.bg, meta.color, "ring-1 ring-current") : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                    >{meta.label}</button>
                  );
                })}
              </div>
              {uniqueDevices.length > 0 && (
                <div className="flex gap-1.5 items-center flex-wrap">
                  <Laptop className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                  {uniqueDevices.slice(0, 5).map((d) => (
                    <button key={d} onClick={() => setLiveDeviceFilter((p) => p.includes(d) ? p.filter((v) => v !== d) : [...p, d])}
                      className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", liveDeviceFilter.includes(d) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                    >{d.length > 14 ? d.slice(0, 14) + "…" : d}</button>
                  ))}
                </div>
              )}
              {(liveSearch || liveActionFilter.length > 0 || liveDeviceFilter.length > 0) && (
                <button onClick={() => { setLiveSearch(""); setLiveActionFilter([]); setLiveDeviceFilter([]); }} className="rounded-full px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/10 flex items-center gap-1">
                  <X className="h-3 w-3" /> Clear all
                </button>
              )}
            </div>

            <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
              {eventsLoading ? (
                <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              ) : liveFeed.length === 0 ? (
                <div className="py-16 text-center"><Zap className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" /><p className="text-sm text-muted-foreground">{(liveSearch || liveActionFilter.length || liveDeviceFilter.length) ? "No events match your filters" : "Waiting for share activity…"}</p></div>
              ) : (
                liveFeed.map((event) => {
                  const meta = ACTION_META[event._action] ?? ACTION_META.modified;
                  const Icon = meta.icon;
                  return (
                    <div key={event.id} className="flex items-center gap-3 px-4 py-3 border-b border-border/30 hover:bg-accent/30 transition-colors last:border-b-0">
                      <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", meta.bg)}><Icon className={cn("h-3.5 w-3.5", meta.color)} /></div>
                      <div className="flex-1 min-w-0">
                        <span className="text-sm font-medium truncate block">{event.data?.file_name ?? "—"}</span>
                        <p className="text-xs text-muted-foreground truncate mt-0.5">{event.data?.path ?? "—"}</p>
                      </div>
                      <div className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border shrink-0", meta.bg, meta.color)}>
                        <Icon className="h-3.5 w-3.5" />{meta.label}
                      </div>
                      <div className="text-right hidden sm:block shrink-0">
                        <p className="text-xs font-medium">{event.username ?? "—"}</p>
                        <p className="text-[10px] text-muted-foreground">{event.device_id.length > 12 ? event.device_id.slice(0, 12) + "…" : event.device_id}</p>
                      </div>
                      <span className="text-[11px] text-muted-foreground w-16 text-right shrink-0">{formatDistanceToNow(new Date(event.ts * 1000), { addSuffix: false })}</span>
                    </div>
                  );
                })
              )}
            </div>
          </TabsContent>

          {/* ━━━ FULL LOG ━━━ */}
          <TabsContent value="log" className="space-y-4 mt-5">
            <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-4 space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input placeholder="Search file name or path…" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 h-8 text-xs" />
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 gap-2 text-xs"><CalendarIcon className="h-3.5 w-3.5" />{dateFrom ? format(dateFrom, "MMM d") : "From"}</Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start"><Calendar mode="single" selected={dateFrom} onSelect={setDateFrom} className="p-3 pointer-events-auto" /></PopoverContent>
                </Popover>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 gap-2 text-xs"><CalendarIcon className="h-3.5 w-3.5" />{dateTo ? format(dateTo, "MMM d") : "To"}</Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start"><Calendar mode="single" selected={dateTo} onSelect={setDateTo} className="p-3 pointer-events-auto" /></PopoverContent>
                </Popover>
                <Select value={actionFilter} onValueChange={setActionFilter}>
                  <SelectTrigger className="w-32 h-8 text-xs"><SelectValue placeholder="Event Type" /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All Events</SelectItem>{ALL_ACTIONS.map((a) => <SelectItem key={a} value={a}>{ACTION_META[a].label}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={shareFilter} onValueChange={setShareFilter}>
                  <SelectTrigger className="w-36 h-8 text-xs"><SelectValue placeholder="Share" /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All Shares</SelectItem>{(shares ?? []).map((s: ShareRow) => <SelectItem key={s.id} value={s.path}>{s.name}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={deviceFilter} onValueChange={setDeviceFilter}>
                  <SelectTrigger className="w-32 h-8 text-xs"><SelectValue placeholder="Agent" /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All Agents</SelectItem>{uniqueDevices.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={userFilter} onValueChange={setUserFilter}>
                  <SelectTrigger className="w-28 h-8 text-xs"><SelectValue placeholder="User" /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All Users</SelectItem>{uniqueUsers.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                </Select>
                <Select value={extFilter} onValueChange={setExtFilter}>
                  <SelectTrigger className="w-28 h-8 text-xs"><SelectValue placeholder="Extension" /></SelectTrigger>
                  <SelectContent><SelectItem value="all">All Types</SelectItem>{extensionOptions.map((ext) => <SelectItem key={ext} value={ext}>.{ext}</SelectItem>)}</SelectContent>
                </Select>
                {hasActiveFilters && <Button variant="ghost" size="sm" onClick={clearFilters} className="h-8 text-xs gap-1 text-destructive"><X className="h-3.5 w-3.5" /> Clear</Button>}
              </div>
              <p className="text-xs text-muted-foreground">{filteredEvents.length} matching event{filteredEvents.length !== 1 ? "s" : ""}</p>
            </div>

            {eventsLoading ? (
              <div className="flex justify-center p-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (shares ?? []).length === 0 ? (
              <div className="rounded-xl border border-border/50 bg-card/80 p-16 text-center"><p className="text-sm text-muted-foreground">Configure a share to start seeing events here.</p></div>
            ) : filteredEvents.length === 0 ? (
              <div className="rounded-xl border border-border/50 bg-card/80 p-16 text-center"><p className="text-sm text-muted-foreground">No events match your filters.</p></div>
            ) : (
              <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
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
                      {filteredEvents.slice(0, 500).map((e) => {
                        const meta = ACTION_META[e._action] ?? { label: e._action || "—", icon: FileEdit, color: "text-muted-foreground", bg: "bg-muted border-border" };
                        const Icon = meta.icon;
                        return (
                          <tr key={e.id} className="border-b border-border/50 hover:bg-accent/20">
                            <td className="p-3 text-xs text-muted-foreground font-mono whitespace-nowrap"><CalendarClock className="h-3 w-3 inline mr-1 -mt-0.5" />{new Date(e.ts * 1000).toLocaleString()}</td>
                            <td className="p-3"><Badge variant="outline" className={cn("text-[10px] border gap-1", meta.bg, meta.color)}><Icon className="h-3 w-3" /> {meta.label}</Badge></td>
                            <td className="p-3 text-xs text-muted-foreground">
                              <span className={cn("inline-flex items-center gap-1", (e.data?.kind ?? "file") === "folder" ? "text-amber-500" : "text-muted-foreground")}>
                                {(e.data?.kind ?? "file") === "folder" ? <Folder className="h-3 w-3" /> : <File className="h-3 w-3" />}
                                {(e.data?.kind ?? "file") === "folder" ? "Folder" : "File"}
                              </span>
                            </td>
                            <td className="p-3 text-xs text-foreground font-medium">{e.data?.file_name ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono max-w-[240px] truncate" title={e.data?.path}>{e.data?.path ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground">{e.username ?? "—"}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono">{e.device_id}</td>
                            <td className="p-3 text-xs text-muted-foreground font-mono">{formatSize(e.data?.file_size)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {filteredEvents.length > 500 && (
                  <p className="text-xs text-muted-foreground text-center py-2 border-t border-border">Showing the most recent 500 of {filteredEvents.length} matching events — narrow with filters above to see more.</p>
                )}
              </div>
            )}
          </TabsContent>

          {/* ━━━ CONFIGURE SHARES ━━━ */}
          <TabsContent value="shares" className="space-y-4 mt-5">
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground max-w-lg">
                Assigned agents poll for changes here every couple of minutes and start/stop watching
                automatically — no need to edit config.json or restart the agent.
              </p>
              {isAdmin && <Button size="sm" className="gap-1.5" onClick={openAddDialog}><Plus className="h-3.5 w-3.5" /> Add Share</Button>}
            </div>

            {sharesLoading ? (
              <div className="flex justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
            ) : (shares ?? []).length === 0 ? (
              <div className="rounded-xl border border-border/50 bg-card/80 p-12 text-center"><FolderTree className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" /><p className="text-sm text-muted-foreground">No network shares configured yet.</p></div>
            ) : (
              <div className="rounded-xl border border-border/50 bg-card/80 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-accent/30">
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Name</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Path</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Assigned Agent</th>
                        <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Status</th>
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
                            {share.target_device_ids.length === 0
                              ? <Badge variant="outline" className="text-[10px]">All Devices</Badge>
                              : share.target_device_ids.map((id) => <Badge key={id} variant="outline" className="text-[10px] font-mono mr-1">{deviceLabel(id)}</Badge>)}
                          </td>
                          <td className="p-3"><ShareStatusBadge share={share} /></td>
                          <td className="p-3"><Switch checked={share.enabled} onCheckedChange={() => toggleEnabled.mutate(share)} disabled={!isAdmin || toggleEnabled.isPending} /></td>
                          {isAdmin && (
                            <td className="p-3">
                              <div className="flex items-center gap-1.5">
                                <button className="p-1.5 text-muted-foreground hover:text-foreground rounded-md hover:bg-muted transition-colors" onClick={() => openEditDialog(share)}><Pencil className="h-3.5 w-3.5" /></button>
                                <button className="p-1.5 text-muted-foreground hover:text-destructive rounded-md hover:bg-destructive/10 transition-colors" onClick={() => setDeleteTarget(share)}><Trash2 className="h-3.5 w-3.5" /></button>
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
        </Tabs>
      </div>

      {/* Add/Edit Share Dialog */}
      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><FolderTree className="h-4 w-4 text-primary" /> {form.id ? "Edit Share" : "Add Network Share"}</DialogTitle>
            <DialogDescription>The assigned agent(s) will recursively watch this path for file and folder changes.</DialogDescription>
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
                Enter it exactly as the assigned agent's OS should see it. Point this at a specific
                subfolder, not the root of a large share — recursively watching a very large directory
                tree can exceed the OS's file-watch limit, which will show as an Error status below.
              </p>
            </div>
            <div>
              <Label className="text-xs">Assigned Agent</Label>
              <Select value={form.assignedDevice || "all"} onValueChange={(v) => setForm((p) => ({ ...p, assignedDevice: v === "all" ? "" : v }))}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="all">All Devices</SelectItem>{(devices ?? []).map((d: any) => <SelectItem key={d.device_id} value={d.device_id}>{d.device_id}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Baseline Re-scan <span className="text-muted-foreground">(optional, seconds)</span></Label>
              <Input type="number" min={30} max={86400} placeholder="Off by default" value={form.scanInterval} onChange={(e) => setForm((p) => ({ ...p, scanInterval: e.target.value }))} className="mt-1 h-8 text-xs max-w-40" />
              <p className="text-[11px] text-muted-foreground mt-1">
                Watching is real-time and doesn't need this — set it as a safety net that periodically
                walks the whole tree and reports anything real-time watching missed (e.g. a temporary
                watch-limit hit or the agent being restarted mid-change). Off unless set.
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
            <AlertDialogDescription>Assigned agent(s) will stop watching <strong>{deleteTarget?.path}</strong> within a couple of minutes. Past events already recorded for this path are not deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={() => deleteTarget && deleteShare.mutate(deleteTarget.id)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
};

export default StorageMonitoringPage;
