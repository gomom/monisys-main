import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { normalizeUsbTransferAction, useUsbTransfersPage } from "@/hooks/useSupabaseData";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import {
  Usb, Plug, Unplug, Search, ChevronLeft, ChevronRight, X, Clock,
  Monitor, User, BarChart3, Activity, FileDown, Zap, Users, Laptop,
  Shield, ShieldOff, ShieldCheck, Plus, Trash2, ArrowUpDown,
  TrendingUp, TrendingDown, Filter, RefreshCw, ArrowRight, Loader2,
  Keyboard, Mouse, Smartphone, Speaker, Camera, Printer, Wifi, HardDrive, CircuitBoard,
  Upload, Download, File, FileText
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState, useMemo, useEffect } from "react";
import { format, formatDistanceToNow, isToday, isYesterday, subDays } from "date-fns";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription
} from "@/components/ui/dialog";
import {
  Popover, PopoverContent, PopoverTrigger
} from "@/components/ui/popover";
import { Calendar } from "@/components/ui/calendar";
import { CalendarIcon } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ChartContainer, ChartTooltip, ChartTooltipContent
} from "@/components/ui/chart";
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, PieChart, Pie, Cell, BarChart, Bar
} from "recharts";
import { toast } from "sonner";
import { motion, AnimatePresence } from "framer-motion";

// ─── Config ───
const actionConfig: Record<string, { icon: typeof Plug; label: string; color: string; bg: string }> = {
  connected:    { icon: Plug,   label: "Plugged In", color: "text-emerald-400", bg: "bg-emerald-500/10" },
  disconnected: { icon: Unplug, label: "Removed",    color: "text-red-400",     bg: "bg-red-500/10" },
  removed:      { icon: Unplug, label: "Removed",    color: "text-red-400",     bg: "bg-red-500/10" },
};

const CHART_COLORS = [
  "hsl(var(--success))", "hsl(var(--primary))", "hsl(var(--destructive))",
  "hsl(38, 92%, 50%)", "hsl(var(--chart-4))", "hsl(var(--chart-2))", "hsl(280, 65%, 60%)"
];

function getDeviceTypeIcon(type: string) {
  const t = (type ?? "").toLowerCase();
  if (t === "storage") return HardDrive;
  if (t === "keyboard") return Keyboard;
  if (t === "mouse") return Mouse;
  if (t === "mobile") return Smartphone;
  if (t === "audio") return Speaker;
  if (t === "camera") return Camera;
  if (t === "printer") return Printer;
  if (t === "network") return Wifi;
  if (t === "hub") return CircuitBoard;
  return Usb;
}

const deviceTypeOptions = ["Storage", "Keyboard", "Mouse", "Mobile", "Hub", "Audio", "Camera", "Printer", "Network", "Other"];
const actionOptions = ["connected", "disconnected"];
const PAGE_SIZE = 25;

const chartConfigs = {
  area: {
    connected: { label: "Plugged In", color: "hsl(var(--success))" },
    disconnected: { label: "Removed", color: "hsl(var(--destructive))" },
  },
  bar: { count: { label: "Events", color: "hsl(var(--primary))" } },
  pie: { value: { label: "Count" } },
};

function useUsbEvents() {
  return useQuery({
    queryKey: ["usb-events"],
    queryFn: async () => {
      const { data, error } = await supabase.from("usb_events").select("*").order("ts", { ascending: false }).limit(1000);
      if (error) throw error;
      return data;
    },
  });
}

function useBlockedDevices() {
  return useQuery({
    queryKey: ["usb-blocked-devices"],
    queryFn: async () => {
      const { data, error } = await supabase.from("usb_blocked_devices").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

// useUsbFileTransfers removed — replaced by server-side useUsbTransfersPage

function exportCSV(data: any[]) {
  const headers = ["User", "Device", "USB Device", "Type", "VID", "PID", "Serial", "Action", "Timestamp"];
  const rows = data.map(e => [
    e.username ?? "", e.device_id, e.usb_device_name ?? "", e.usb_device_type ?? "",
    e.vendor_id ?? "", e.product_id ?? "", e.serial_number ?? "",
    e.action, new Date(e.ts * 1000).toISOString()
  ]);
  const csv = [headers.join(","), ...rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `usb_activity_${format(new Date(), "yyyy-MM-dd")}.csv`;
  a.click(); URL.revokeObjectURL(url);
  toast.success("CSV exported successfully");
}

function dayLabel(ts: number) {
  const d = new Date(ts * 1000);
  if (isToday(d)) return "Today";
  if (isYesterday(d)) return "Yesterday";
  return format(d, "EEEE, MMMM d");
}

// ─── Rich Stat Card ───
function RichStatCard({ title, value, subtitle, icon: Icon, trend, color }: {
  title: string; value: number | string; subtitle?: string;
  icon: typeof Activity; trend?: number; color: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(
        "relative overflow-hidden rounded-xl border border-border/50 p-4",
        "bg-card/80 backdrop-blur-sm hover:border-border transition-all duration-300",
        "group hover:shadow-lg"
      )}
    >
      <div className="absolute top-0 right-0 w-20 h-20 rounded-bl-[60px] opacity-[0.04] group-hover:opacity-[0.08] transition-opacity" style={{ backgroundColor: color }} />
      <div className="flex items-start justify-between">
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">{title}</p>
          <p className="text-2xl font-bold tracking-tight text-foreground">{value}</p>
          {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
        </div>
        <div className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ backgroundColor: `${color}15` }}>
          <Icon className="h-4 w-4" style={{ color }} />
        </div>
      </div>
      {trend !== undefined && (
        <div className={cn("flex items-center gap-1 mt-2 text-[11px] font-medium", trend >= 0 ? "text-emerald-500" : "text-red-400")}>
          {trend >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
          {Math.abs(trend)}% vs yesterday
        </div>
      )}
    </motion.div>
  );
}

// ─── Live Event Row ───
function LiveEventRow({ event, isNew }: { event: any; isNew: boolean }) {
  const config = actionConfig[event.action] ?? actionConfig.connected;
  const Icon = config.icon;
  const TypeIcon = getDeviceTypeIcon(event.usb_device_type);
  const deviceName = event.usb_device_name && event.usb_device_name !== "Unknown USB Device" ? event.usb_device_name : "Unknown USB Device";
  return (
    <motion.div
      initial={isNew ? { opacity: 0, x: -20 } : false}
      animate={{ opacity: 1, x: 0 }}
      className={cn(
        "flex items-center gap-3 px-4 py-3 border-b border-border/30 hover:bg-accent/30 transition-colors",
        isNew && "bg-success/5"
      )}
    >
      <div className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border/50", config.bg)}>
        <Icon className={cn("h-3.5 w-3.5", config.color)} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <TypeIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="text-sm font-medium truncate">{deviceName}</span>
          <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 shrink-0">{event.usb_device_type ?? "unknown"}</Badge>
        </div>
        <div className="flex items-center gap-3 text-xs text-muted-foreground mt-0.5">
          {event.vendor_id && event.product_id && <span className="font-mono">{event.vendor_id}:{event.product_id}</span>}
          {event.serial_number && <span className="font-mono truncate max-w-[100px]">SN: {event.serial_number}</span>}
        </div>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className="text-right hidden sm:block">
          <p className="text-xs font-medium">{event.username ?? "—"}</p>
          <p className="text-[10px] text-muted-foreground">{(event.device_id ?? "").length > 12 ? event.device_id.slice(0, 12) + "…" : event.device_id}</p>
        </div>
        <div className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", config.bg, config.color)}>
          <Icon className="h-2.5 w-2.5" />
          {config.label}
        </div>
        <span className="text-[11px] text-muted-foreground w-16 text-right">
          {formatDistanceToNow(new Date(event.ts * 1000), { addSuffix: false })}
        </span>
      </div>
    </motion.div>
  );
}

// ─── USB File Transfers Section ───
const TRANSFER_PAGE_SIZE = 20;
const transferActionConfig: Record<string, { icon: typeof Upload; label: string; color: string; bg: string }> = {
  usb_copy_to:   { icon: Upload,   label: "Copied To USB",   color: "text-orange-400",  bg: "bg-orange-500/10" },
  usb_copy_from: { icon: Download, label: "Copied From USB", color: "text-yellow-400",  bg: "bg-yellow-500/10" },
  usb_deleted:   { icon: Trash2,   label: "Deleted on USB",  color: "text-red-400",     bg: "bg-red-500/10" },
};

function formatTransferSize(bytes: unknown): string {
  const n = Number(bytes);
  if (!n || isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function UsbFileTransfersSection() {
  const [search, setSearch] = useState("");
  const [dirFilter, setDirFilter] = useState<"all" | "usb_copy_to" | "usb_copy_from" | "usb_deleted">("all");
  const [tPage, setTPage] = useState(0);

  const { data: result, isLoading, isFetching } = useUsbTransfersPage({
    page: tPage,
    pageSize: TRANSFER_PAGE_SIZE,
    search,
    dirFilter,
  });

  const transfers = result?.data ?? [];
  const totalCount = result?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / TRANSFER_PAGE_SIZE));

  const parsed = useMemo(() => {
    return transfers.map((e: any) => {
      const data = (e.data as Record<string, unknown>) ?? {};
      const filePath = (data.file_path as string) ?? (data.path as string) ?? "";
      const action = normalizeUsbTransferAction(data.action) ?? String(data.action ?? "").toLowerCase();
      const fileName = (data.file_name as string) ?? filePath.split(/[\\/]/).pop() ?? filePath;
      const size = data.file_size ?? data.size;
      const usbDeviceName = (data.usb_device_name as string) ?? "Unknown USB";
      const message = (data.message as string) ?? "";
      return { ...e, filePath, action, fileName, size, usbDeviceName, message };
    });
  }, [transfers]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
        <RichStatCard title="Total Transfers" value={totalCount} icon={File} color="hsl(var(--primary))" />
        <RichStatCard title="Showing" value={parsed.length} icon={FileText} color="hsl(var(--chart-4))" subtitle={`page ${tPage + 1} of ${totalPages}`} />
        <RichStatCard title="Activity" value={dirFilter === "all" ? "All" : dirFilter === "usb_copy_to" ? "To USB" : dirFilter === "usb_copy_from" ? "From USB" : "Deleted"} icon={ArrowUpDown} color="hsl(var(--chart-3))" />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search files, USB devices, users…"
            value={search}
            onChange={e => { setSearch(e.target.value); setTPage(0); }}
            className="pl-9 h-8 text-xs bg-card/80"
          />
        </div>
        <div className="flex gap-1">
          {(["all", "usb_copy_to", "usb_copy_from", "usb_deleted"] as const).map(v => (
            <button
              key={v}
              onClick={() => { setDirFilter(v); setTPage(0); }}
              className={cn(
                "rounded-full px-3 py-1 text-[11px] font-medium transition-all",
                dirFilter === v ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted"
              )}
            >
              {v === "all" ? "All" : v === "usb_copy_to" ? "To USB" : v === "usb_copy_from" ? "From USB" : "Deleted"}
            </button>
          ))}
        </div>
        {isFetching && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      </div>

      {/* Table */}
      <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
        {parsed.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
            <File className="h-10 w-10 mb-3 opacity-30" />
            <p className="text-sm font-medium">No USB file activity found</p>
            <p className="text-xs mt-1">File copy and delete events involving USB drives will appear here</p>
          </div>
        ) : (
          <>
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-xs">Action</TableHead>
                  <TableHead className="text-xs">File Name</TableHead>
                  <TableHead className="text-xs hidden md:table-cell">Path</TableHead>
                  <TableHead className="text-xs">Size</TableHead>
                  <TableHead className="text-xs">USB Device</TableHead>
                  <TableHead className="text-xs hidden sm:table-cell">User</TableHead>
                  <TableHead className="text-xs hidden sm:table-cell">Device</TableHead>
                  <TableHead className="text-xs">Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {parsed.map((e: any) => {
                  const cfg = transferActionConfig[e.action] ?? transferActionConfig.usb_copy_to;
                  const Icon = cfg.icon;
                  return (
                    <TableRow key={e.id} className="group">
                      <TableCell>
                        <div className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", cfg.bg, cfg.color)}>
                          <Icon className="h-2.5 w-2.5" />
                          {cfg.label}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-xs font-medium truncate max-w-[200px]">{e.fileName || "—"}</span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <span className="text-xs text-muted-foreground font-mono truncate max-w-[250px] block">{e.filePath || "—"}</span>
                      </TableCell>
                      <TableCell><span className="text-xs font-mono">{formatTransferSize(e.size)}</span></TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <HardDrive className="h-3 w-3 text-muted-foreground" />
                          <span className="text-xs truncate max-w-[120px]">{e.usbDeviceName}</span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell"><span className="text-xs">{e.username ?? "—"}</span></TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <span className="text-xs font-mono text-muted-foreground">
                          {(e.device_id ?? "").length > 12 ? e.device_id.slice(0, 12) + "…" : e.device_id}
                        </span>
                      </TableCell>
                      <TableCell><span className="text-[11px] text-muted-foreground">{format(new Date(e.ts * 1000), "MMM d HH:mm")}</span></TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-border/30">
                <span className="text-xs text-muted-foreground">{totalCount} transfers · Page {tPage + 1}/{totalPages}</span>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={tPage === 0} onClick={() => setTPage(p => p - 1)}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={tPage >= totalPages - 1} onClick={() => setTPage(p => p + 1)}>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}



const UsbActivityPage = () => {
  const { data: usbEvents, isLoading, refetch } = useUsbEvents();
  const { data: blockedDevices, refetch: refetchBlocked } = useBlockedDevices();
  const { roles, profile, user } = useAuth();
  const isAdmin = roles.includes("admin");

  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  useEffect(() => {
    const channel = supabase
      .channel("usb-events-realtime")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "usb_events" }, (payload) => {
        setLiveEvents(prev => [payload.new, ...prev].slice(0, 50));
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<string[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string[]>([]);
  const [userFilter, setUserFilter] = useState<string[]>([]);
  const [typeFilter, setTypeFilter] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState<Date | undefined>();
  const [dateTo, setDateTo] = useState<Date | undefined>();
  const [sortField, setSortField] = useState<"ts" | "action" | "device">("ts");
  const [sortAsc, setSortAsc] = useState(false);
  const [page, setPage] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState<any | null>(null);
  const [activeTab, setActiveTab] = useState("overview");
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [blockForm, setBlockForm] = useState({ vendor_id: "", product_id: "", serial_number: "", usb_device_name: "", reason: "", target_device_ids: [] as string[] });
  const [blockScope, setBlockScope] = useState<"all" | "specific">("all");

  const allEvents = useMemo(() => {
    const fetched = usbEvents ?? [];
    const existingIds = new Set(fetched.map(e => e.id));
    const newLive = liveEvents.filter(e => !existingIds.has(e.id));
    return [...newLive, ...fetched];
  }, [usbEvents, liveEvents]);

  const uniqueDevices = useMemo(() => Array.from(new Set(allEvents.map(e => e.device_id))), [allEvents]);
  const uniqueUsers = useMemo(() => Array.from(new Set(allEvents.filter(e => e.username).map(e => e.username!))), [allEvents]);

  // Known USB devices for the block dialog picker
  const knownUsbDevices = useMemo(() => {
    if (!allEvents) return [];
    const map = new Map<string, { usb_device_name: string; vendor_id: string | null; product_id: string | null; serial_number: string | null; usb_device_type: string | null; count: number; lastSeen: number }>();
    allEvents.forEach(e => {
      const key = `${e.vendor_id ?? ""}|${e.product_id ?? ""}|${e.serial_number ?? ""}|${e.usb_device_name ?? ""}`;
      if (key === "|||") return;
      const existing = map.get(key);
      if (existing) {
        existing.count++;
        if (e.ts > existing.lastSeen) existing.lastSeen = e.ts;
      } else {
        map.set(key, {
          usb_device_name: e.usb_device_name ?? "Unknown USB Device",
          vendor_id: e.vendor_id,
          product_id: e.product_id,
          serial_number: e.serial_number,
          usb_device_type: e.usb_device_type,
          count: 1,
          lastSeen: e.ts,
        });
      }
    });
    return Array.from(map.values()).sort((a, b) => b.lastSeen - a.lastSeen);
  }, [allEvents]);

  const filtered = useMemo(() => {
    let list = [...allEvents];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(e =>
        (e.usb_device_name ?? "").toLowerCase().includes(q) ||
        (e.serial_number ?? "").toLowerCase().includes(q) ||
        (e.username ?? "").toLowerCase().includes(q)
      );
    }
    if (actionFilter.length) list = list.filter(e => actionFilter.includes(e.action));
    if (deviceFilter.length) list = list.filter(e => deviceFilter.includes(e.device_id));
    if (userFilter.length) list = list.filter(e => userFilter.includes(e.username ?? ""));
    if (typeFilter.length) list = list.filter(e => typeFilter.some(t => (e.usb_device_type ?? "").toLowerCase() === t.toLowerCase()));
    if (dateFrom) list = list.filter(e => e.ts * 1000 >= dateFrom.getTime());
    if (dateTo) { const end = new Date(dateTo); end.setHours(23, 59, 59, 999); list = list.filter(e => e.ts * 1000 <= end.getTime()); }
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === "ts") cmp = a.ts - b.ts;
      else if (sortField === "action") cmp = (a.action ?? "").localeCompare(b.action ?? "");
      else cmp = (a.usb_device_name ?? "").localeCompare(b.usb_device_name ?? "");
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [allEvents, search, actionFilter, deviceFilter, userFilter, typeFilter, dateFrom, dateTo, sortField, sortAsc]);

  // Stats
  const stats = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
    const yesterdayStart = subDays(todayStart, 1);
    const todayTs = todayStart.getTime() / 1000;
    const yesterdayTs = yesterdayStart.getTime() / 1000;
    const todayEvents = allEvents.filter(e => e.ts >= todayTs);
    const yesterdayEvents = allEvents.filter(e => e.ts >= yesterdayTs && e.ts < todayTs);
    const trend = yesterdayEvents.length > 0
      ? Math.round(((todayEvents.length - yesterdayEvents.length) / yesterdayEvents.length) * 100)
      : 0;
    return {
      total: filtered.length,
      totalToday: todayEvents.length,
      pluggedIn: filtered.filter(e => e.action === "connected").length,
      removed: filtered.filter(e => e.action === "disconnected" || e.action === "removed").length,
      activeUsb: filtered.filter(e => e.status === "active").length,
      uniqueUsers: new Set(filtered.map(e => e.username).filter(Boolean)).size,
      uniqueDevices: new Set(filtered.map(e => e.device_id)).size,
      trend,
    };
  }, [filtered, allEvents]);

  // Charts
  const areaData = useMemo(() => {
    const buckets: Record<string, { time: string; connected: number; disconnected: number }> = {};
    filtered.forEach(e => {
      const hour = format(new Date(e.ts * 1000), "MMM d HH:00");
      if (!buckets[hour]) buckets[hour] = { time: hour, connected: 0, disconnected: 0 };
      if (e.action === "connected") buckets[hour].connected++;
      else buckets[hour].disconnected++;
    });
    return Object.values(buckets).slice(-24);
  }, [filtered]);

  const pieData = useMemo(() => {
    const counts: Record<string, number> = {};
    filtered.forEach(e => { const t = e.usb_device_type ?? "unknown"; counts[t] = (counts[t] || 0) + 1; });
    return Object.entries(counts).map(([name, value]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), value }));
  }, [filtered]);

  const topDeviceTypes = useMemo(() => {
    const counts: Record<string, number> = {};
    filtered.forEach(e => { const t = e.usb_device_type ?? "unknown"; counts[t] = (counts[t] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  const recentActivity = useMemo(() => {
    const grouped: { day: string; items: any[] }[] = [];
    for (const entry of filtered.slice(0, 100)) {
      const day = dayLabel(entry.ts);
      const last = grouped[grouped.length - 1];
      if (last && last.day === day) last.items.push(entry);
      else grouped.push({ day, items: [entry] });
    }
    return grouped;
  }, [filtered]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const hasActiveFilters = search || actionFilter.length || deviceFilter.length || userFilter.length || typeFilter.length || dateFrom || dateTo;
  const [liveSearch, setLiveSearch] = useState("");
  const [liveActionFilter, setLiveActionFilter] = useState<string[]>([]);
  const [liveDeviceFilter, setLiveDeviceFilter] = useState<string[]>([]);
  const liveFeed = useMemo(() => {
    let feed = [...allEvents].slice(0, 50);
    if (liveSearch) {
      const q = liveSearch.toLowerCase();
      feed = feed.filter(e => (e.usb_device_name ?? "").toLowerCase().includes(q));
    }
    if (liveActionFilter.length) {
      feed = feed.filter(e => liveActionFilter.includes(e.action));
    }
    if (liveDeviceFilter.length) {
      feed = feed.filter(e => liveDeviceFilter.includes(e.device_id));
    }
    return feed.slice(0, 25);
  }, [allEvents, liveSearch, liveActionFilter, liveDeviceFilter]);

  function toggleSort(field: typeof sortField) {
    if (sortField === field) setSortAsc(!sortAsc);
    else { setSortField(field); setSortAsc(false); }
  }
  function clearFilters() {
    setSearch(""); setActionFilter([]); setDeviceFilter([]); setUserFilter([]); setTypeFilter([]);
    setDateFrom(undefined); setDateTo(undefined); setPage(0);
  }
  function toggleFilter(arr: string[], val: string, setter: (v: string[]) => void) {
    setter(arr.includes(val) ? arr.filter(v => v !== val) : [...arr, val]);
    setPage(0);
  }

  async function handleBlockDevice() {
    if (!profile?.company_id) return;
    const targetIds = blockScope === "specific" ? blockForm.target_device_ids : [];
    const { error } = await supabase.from("usb_blocked_devices").insert({
      company_id: profile.company_id,
      vendor_id: blockForm.vendor_id || null,
      product_id: blockForm.product_id || null,
      serial_number: blockForm.serial_number || null,
      usb_device_name: blockForm.usb_device_name || null,
      reason: blockForm.reason || null,
      blocked_by: user?.id ?? null,
      status: "blocked",
      target_device_ids: targetIds,
    } as any);
    if (error) { toast.error("Failed to block device"); return; }
    toast.success(targetIds.length > 0 ? `Device blocked on ${targetIds.length} computer(s)` : "Device blocked company-wide");
    logAuditAction("block_usb_device", "usb_blocked_devices", blockForm.usb_device_name || blockForm.vendor_id || "unknown", {
      vendor_id: blockForm.vendor_id, product_id: blockForm.product_id, reason: blockForm.reason, scope: targetIds.length > 0 ? "specific" : "company-wide"
    });
    setBlockDialogOpen(false);
    setBlockForm({ vendor_id: "", product_id: "", serial_number: "", usb_device_name: "", reason: "", target_device_ids: [] });
    setBlockScope("all");
    refetchBlocked();
  }

  async function handleUnblockDevice(id: string) {
    const { error } = await supabase.from("usb_blocked_devices").delete().eq("id", id);
    if (error) { toast.error("Failed to unblock device"); return; }
    toast.success("Device unblocked");
    logAuditAction("unblock_usb_device", "usb_blocked_devices", id);
    refetchBlocked();
  }

  return (
    <AppLayout title="USB Activity" subtitle="Monitor USB device connections across your organization">
      <div className="space-y-5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <TabsList className="bg-card/80 border border-border/50">
                <TabsTrigger value="overview" className="gap-1.5 text-xs"><BarChart3 className="h-3.5 w-3.5" />Overview</TabsTrigger>
                <TabsTrigger value="transfers" className="gap-1.5 text-xs"><File className="h-3.5 w-3.5" />File Transfers</TabsTrigger>
                <TabsTrigger value="live" className="gap-1.5 text-xs"><Zap className="h-3.5 w-3.5" />Live Feed</TabsTrigger>
                <TabsTrigger value="table" className="gap-1.5 text-xs"><Usb className="h-3.5 w-3.5" />Full Log</TabsTrigger>
                {isAdmin && <TabsTrigger value="control" className="gap-1.5 text-xs"><Shield className="h-3.5 w-3.5" />USB Control</TabsTrigger>}
              </TabsList>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={() => refetch()}>
                  <RefreshCw className="h-3 w-3" /> Refresh
                </Button>
                <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={() => exportCSV(filtered)}>
                  <FileDown className="h-3.5 w-3.5" /> Export
                </Button>
              </div>
            </div>

            {/* ━━━ OVERVIEW TAB ━━━ */}
            <TabsContent value="overview" className="space-y-5 mt-5">
              {/* User / Device filter bar */}
              <div className="flex items-center gap-2 flex-wrap">
                <Filter className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-xs text-muted-foreground mr-1">User:</span>
                {uniqueUsers.slice(0, 8).map(u => (
                  <button key={u} onClick={() => toggleFilter(userFilter, u, setUserFilter)}
                    className={cn("rounded-full px-3 py-1 text-[11px] font-medium transition-all", userFilter.includes(u) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                  >{u}</button>
                ))}
                <span className="text-xs text-muted-foreground ml-2 mr-1">Device:</span>
                {uniqueDevices.slice(0, 5).map(d => (
                  <button key={d} onClick={() => toggleFilter(deviceFilter, d, setDeviceFilter)}
                    className={cn("rounded-full px-3 py-1 text-[11px] font-medium transition-all", deviceFilter.includes(d) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                  >{d.length > 14 ? d.slice(0, 14) + "…" : d}</button>
                ))}
                {(userFilter.length > 0 || deviceFilter.length > 0) && (
                  <button onClick={() => { setUserFilter([]); setDeviceFilter([]); }} className="rounded-full px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/10 transition-all flex items-center gap-1">
                    <X className="h-3 w-3" /> Clear
                  </button>
                )}
              </div>

              {/* KPI Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
                <RichStatCard title="Total Events" value={stats.total} icon={Activity} color="hsl(var(--primary))" trend={stats.trend} />
                <RichStatCard title="Today" value={stats.totalToday} icon={Clock} color="hsl(var(--chart-1))" subtitle="events today" />
                <RichStatCard title="Plugged In" value={stats.pluggedIn} icon={Plug} color="hsl(var(--success))" />
                <RichStatCard title="Removed" value={stats.removed} icon={Unplug} color="hsl(var(--destructive))" />
                <RichStatCard title="Active USB" value={stats.activeUsb} icon={Usb} color="hsl(var(--chart-3))" />
                <RichStatCard title="Users" value={stats.uniqueUsers} icon={Users} color="hsl(var(--chart-4))" />
                <RichStatCard title="Devices" value={stats.uniqueDevices} icon={Laptop} color="hsl(var(--chart-2))" />
              </div>

              {/* Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Activity Trend */}
                <div className="lg:col-span-2 rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">USB Activity Trend</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">Connections & disconnections over time</p>
                    </div>
                    <div className="flex items-center gap-4 text-[11px]">
                      <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" />Plugged In</span>
                      <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-red-500" />Removed</span>
                    </div>
                  </div>
                  {areaData.length > 0 ? (
                    <ChartContainer config={chartConfigs.area} className="h-[240px] w-full">
                      <AreaChart data={areaData}>
                        <defs>
                          <linearGradient id="fillConnected" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--success))" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="hsl(var(--success))" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="fillDisconnected" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--destructive))" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="hsl(var(--destructive))" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border/20" />
                        <XAxis dataKey="time" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <ChartTooltip content={<ChartTooltipContent />} />
                        <Area type="monotone" dataKey="connected" stroke="hsl(var(--success))" fill="url(#fillConnected)" strokeWidth={2} />
                        <Area type="monotone" dataKey="disconnected" stroke="hsl(var(--destructive))" fill="url(#fillDisconnected)" strokeWidth={2} />
                      </AreaChart>
                    </ChartContainer>
                  ) : <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data available</div>}
                </div>

                {/* Device Type Distribution */}
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                  <h3 className="text-sm font-semibold text-foreground mb-1">Device Types</h3>
                  <p className="text-xs text-muted-foreground mb-4">Distribution by USB device category</p>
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
                            <div className="flex items-center gap-2">
                              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
                              <span className="text-muted-foreground">{item.name}</span>
                            </div>
                            <span className="font-medium">{item.value}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data</div>}
                </div>
              </div>

              {/* Device types bar + Recent activity */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                  <h3 className="text-sm font-semibold text-foreground mb-1">Top Device Types</h3>
                  <p className="text-xs text-muted-foreground mb-4">Most common USB device categories</p>
                  {topDeviceTypes.length > 0 ? (
                    <div className="space-y-2">
                      {topDeviceTypes.map((dt, i) => {
                        const maxCount = topDeviceTypes[0]?.count || 1;
                        const pct = (dt.count / maxCount) * 100;
                        const TypeIcon = getDeviceTypeIcon(dt.name);
                        return (
                          <div key={dt.name} className="flex items-center gap-2">
                            <TypeIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <span className="text-xs font-medium w-16 capitalize">{dt.name}</span>
                            <div className="flex-1 h-5 rounded-md bg-muted/50 overflow-hidden">
                              <motion.div
                                initial={{ width: 0 }}
                                animate={{ width: `${pct}%` }}
                                transition={{ duration: 0.5, delay: i * 0.05 }}
                                className="h-full rounded-md"
                                style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] + "40", borderLeft: `3px solid ${CHART_COLORS[i % CHART_COLORS.length]}` }}
                              />
                            </div>
                            <span className="text-xs text-muted-foreground w-8 text-right">{dt.count}</span>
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
                      <p className="text-xs text-muted-foreground mt-0.5">Latest USB operations</p>
                    </div>
                    <Button variant="ghost" size="sm" className="text-xs gap-1 h-7" onClick={() => setActiveTab("table")}>
                      View all <ArrowRight className="h-3 w-3" />
                    </Button>
                  </div>
                  {recentActivity.length === 0 ? (
                    <div className="py-12 text-center">
                      <Usb className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" />
                      <p className="text-sm text-muted-foreground">No USB activity yet</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {recentActivity.slice(0, 3).map(group => (
                        <div key={group.day}>
                          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">{group.day}</p>
                          <div className="space-y-1">
                            {group.items.slice(0, 8).map(event => {
                              const config = actionConfig[event.action] ?? actionConfig.connected;
                              const Icon = config.icon;
                              const deviceName = event.usb_device_name && event.usb_device_name !== "Unknown USB Device" ? event.usb_device_name : "Unknown USB";
                              return (
                                <div key={event.id} className="flex items-center gap-2.5 py-1.5 px-2 rounded-md hover:bg-accent/30 transition-colors cursor-pointer" onClick={() => setSelectedEvent(event)}>
                                  <div className={cn("flex h-6 w-6 items-center justify-center rounded-md", config.bg)}>
                                    <Icon className={cn("h-3 w-3", config.color)} />
                                  </div>
                                  <span className="text-xs font-medium truncate flex-1">{deviceName}</span>
                                  <Badge variant="outline" className="text-[9px] px-1 py-0 h-3.5">{event.usb_device_type ?? "unknown"}</Badge>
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
            </TabsContent>

            {/* ━━━ FILE TRANSFERS TAB ━━━ */}
            <TabsContent value="transfers" className="space-y-5 mt-5">
              <UsbFileTransfersSection />
            </TabsContent>

            {/* ━━━ LIVE FEED TAB ━━━ */}
            <TabsContent value="live" className="space-y-4 mt-5">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-3">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                  </span>
                  <span className="text-sm font-semibold text-foreground">Real-Time USB Activity</span>
                </div>
              </div>

              {/* Live feed filters */}
              <div className="flex items-center gap-3 flex-wrap">
                <div className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input placeholder="Search USB device name…" value={liveSearch} onChange={e => setLiveSearch(e.target.value)} className="pl-9 h-8 text-xs bg-background/50" />
                </div>
                <div className="flex gap-1.5 items-center flex-wrap">
                  {actionOptions.map(a => {
                    const cfg = actionConfig[a];
                    const active = liveActionFilter.includes(a);
                    return (
                      <button key={a} onClick={() => setLiveActionFilter(prev => prev.includes(a) ? prev.filter(v => v !== a) : [...prev, a])}
                        className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all duration-200",
                          active ? cn(cfg?.bg, cfg?.color, "ring-1 ring-current") : "bg-muted/50 text-muted-foreground hover:bg-muted"
                        )}
                      >{cfg?.label ?? a}</button>
                    );
                  })}
                </div>
                {uniqueDevices.length > 0 && (
                  <div className="flex gap-1.5 items-center flex-wrap">
                    <Laptop className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                    {uniqueDevices.slice(0, 5).map(d => (
                      <button key={d} onClick={() => setLiveDeviceFilter(prev => prev.includes(d) ? prev.filter(v => v !== d) : [...prev, d])}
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
                {isLoading ? (
                  <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
                ) : liveFeed.length === 0 ? (
                  <div className="py-16 text-center">
                    <Zap className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">{(liveSearch || liveActionFilter.length || liveDeviceFilter.length) ? "No events match your filters" : "Waiting for USB activity…"}</p>
                  </div>
                ) : (
                  <AnimatePresence>
                    {liveFeed.map((event, i) => (
                      <LiveEventRow key={event.id} event={event} isNew={i < liveEvents.length} />
                    ))}
                  </AnimatePresence>
                )}
              </div>
            </TabsContent>

            {/* ━━━ FULL LOG TAB ━━━ */}
            <TabsContent value="table" className="space-y-4 mt-5">
              {/* Filters */}
              <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-4 space-y-3">
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input placeholder="Search USB device, serial, or user…" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} className="pl-9 h-9 text-sm bg-background/50" />
                  </div>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm" className="h-9 gap-2 text-xs">
                        <CalendarIcon className="h-3.5 w-3.5" />{dateFrom ? format(dateFrom, "MMM d") : "From"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar mode="single" selected={dateFrom} onSelect={d => { setDateFrom(d); setPage(0); }} className="p-3 pointer-events-auto" />
                    </PopoverContent>
                  </Popover>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="sm" className="h-9 gap-2 text-xs">
                        <CalendarIcon className="h-3.5 w-3.5" />{dateTo ? format(dateTo, "MMM d") : "To"}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar mode="single" selected={dateTo} onSelect={d => { setDateTo(d); setPage(0); }} className="p-3 pointer-events-auto" />
                    </PopoverContent>
                  </Popover>
                  {hasActiveFilters && (
                    <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9 text-xs gap-1 text-destructive hover:text-destructive"><X className="h-3.5 w-3.5" /> Clear all</Button>
                  )}
                </div>

                {/* Action pills */}
                <div className="flex gap-1.5 flex-wrap items-center">
                  <Filter className="h-3.5 w-3.5 text-muted-foreground mr-1" />
                  {actionOptions.map(a => {
                    const cfg = actionConfig[a];
                    const active = actionFilter.includes(a);
                    return (
                      <button key={a} onClick={() => toggleFilter(actionFilter, a, setActionFilter)}
                        className={cn("rounded-full px-3 py-1 text-[11px] font-medium transition-all duration-200",
                          active ? cn(cfg?.bg, cfg?.color, "ring-1 ring-current") : "bg-muted/50 text-muted-foreground hover:bg-muted"
                        )}
                      >{cfg?.label ?? a}</button>
                    );
                  })}
                </div>

                {/* Device type + endpoint filters */}
                <div className="flex gap-4 flex-wrap">
                  <div className="flex gap-1.5 flex-wrap items-center">
                    <Usb className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                    {deviceTypeOptions.map(t => (
                      <button key={t} onClick={() => toggleFilter(typeFilter, t, setTypeFilter)}
                        className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", typeFilter.includes(t) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                      >{t}</button>
                    ))}
                  </div>
                  {uniqueDevices.length > 0 && (
                    <div className="flex gap-1.5 flex-wrap items-center">
                      <Laptop className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                      {uniqueDevices.slice(0, 5).map(d => (
                        <button key={d} onClick={() => toggleFilter(deviceFilter, d, setDeviceFilter)}
                          className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", deviceFilter.includes(d) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                        >{d.length > 14 ? d.slice(0, 14) + "…" : d}</button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">{filtered.length} event{filtered.length !== 1 ? "s" : ""} found</p>
              </div>

              {isLoading ? (
                <div className="flex justify-center p-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : filtered.length === 0 ? (
                <div className="rounded-xl border border-border/50 bg-card/80 p-16 text-center">
                  <Usb className="h-10 w-10 text-muted-foreground/20 mx-auto mb-3" />
                  <p className="text-sm font-medium text-muted-foreground">No USB activity matches your filters</p>
                  <p className="text-xs text-muted-foreground mt-1">Try adjusting your search or filter criteria</p>
                </div>
              ) : (
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-[90px]">User</TableHead>
                        <TableHead className="w-[100px]">Endpoint</TableHead>
                        <TableHead>USB Device</TableHead>
                        <TableHead className="w-[80px]">Type</TableHead>
                        <TableHead className="w-[80px]">VID:PID</TableHead>
                        <TableHead className="w-[90px]">Serial</TableHead>
                        <TableHead className="cursor-pointer w-[90px]" onClick={() => toggleSort("action")}><span className="flex items-center gap-1">Action <ArrowUpDown className="h-3 w-3" /></span></TableHead>
                        <TableHead className="cursor-pointer w-[130px]" onClick={() => toggleSort("ts")}><span className="flex items-center gap-1">Time <ArrowUpDown className="h-3 w-3" /></span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paged.map(e => {
                        const config = actionConfig[e.action] ?? actionConfig.connected;
                        const Icon = config.icon;
                        const TypeIcon = getDeviceTypeIcon(e.usb_device_type);
                        const deviceName = e.usb_device_name && e.usb_device_name !== "Unknown USB Device" ? e.usb_device_name : "Unknown";
                        return (
                          <TableRow key={e.id} className="cursor-pointer hover:bg-accent/30 transition-colors" onClick={() => setSelectedEvent(e)}>
                            <TableCell className="text-xs font-medium">{e.username ?? "—"}</TableCell>
                            <TableCell className="text-[11px] text-muted-foreground font-mono">{(e.device_id ?? "").length > 12 ? e.device_id.slice(0, 12) + "…" : e.device_id}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <TypeIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                <span className="text-xs font-medium truncate max-w-[140px]">{deviceName}</span>
                              </div>
                            </TableCell>
                            <TableCell><Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">{e.usb_device_type ?? "unknown"}</Badge></TableCell>
                            <TableCell className="text-[11px] font-mono text-muted-foreground">{e.vendor_id && e.product_id ? `${e.vendor_id}:${e.product_id}` : "—"}</TableCell>
                            <TableCell className="text-[11px] font-mono text-muted-foreground truncate max-w-[90px]">{e.serial_number ?? "—"}</TableCell>
                            <TableCell>
                              <div className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", config.bg, config.color)}>
                                <Icon className="h-2.5 w-2.5" />
                                {config.label}
                              </div>
                            </TableCell>
                            <TableCell className="text-[11px] text-muted-foreground">{format(new Date(e.ts * 1000), "MMM d, HH:mm")}</TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  {totalPages > 1 && (
                    <div className="flex items-center justify-between px-4 py-3 border-t border-border/30">
                      <p className="text-xs text-muted-foreground">Page {page + 1} of {totalPages} · {filtered.length} total</p>
                      <div className="flex gap-1">
                        <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage(p => p - 1)} className="h-7 w-7 p-0"><ChevronLeft className="h-4 w-4" /></Button>
                        <Button variant="ghost" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)} className="h-7 w-7 p-0"><ChevronRight className="h-4 w-4" /></Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>

            {/* ━━━ USB CONTROL TAB ━━━ */}
            {isAdmin && (
              <TabsContent value="control" className="space-y-4 mt-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">Blocked USB Devices</h3>
                    <p className="text-xs text-muted-foreground mt-0.5">Manage your organization's USB blocklist — block company-wide or on specific computers</p>
                  </div>
                  <Button size="sm" className="gap-1.5" onClick={() => setBlockDialogOpen(true)}>
                    <Plus className="h-3.5 w-3.5" /> Block Device
                  </Button>
                </div>

                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-xs">USB Device</TableHead>
                        <TableHead className="text-xs">VID</TableHead>
                        <TableHead className="text-xs">PID</TableHead>
                        <TableHead className="text-xs">Serial</TableHead>
                        <TableHead className="text-xs">Scope</TableHead>
                        <TableHead className="text-xs">Reason</TableHead>
                        <TableHead className="text-xs">Status</TableHead>
                        <TableHead className="text-xs">Added</TableHead>
                        <TableHead className="text-xs w-12"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(!blockedDevices || blockedDevices.length === 0) ? (
                        <TableRow><TableCell colSpan={9} className="text-center py-12">
                          <ShieldCheck className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" />
                          <p className="text-sm text-muted-foreground">No blocked devices. All USB devices are allowed.</p>
                        </TableCell></TableRow>
                      ) : blockedDevices.map(d => {
                        const targets = (d as any).target_device_ids as string[] | null;
                        const isCompanyWide = !targets || targets.length === 0;
                        return (
                          <TableRow key={d.id} className="hover:bg-accent/30">
                            <TableCell className="text-xs font-medium">{d.usb_device_name ?? "Any"}</TableCell>
                            <TableCell className="text-xs font-mono">{d.vendor_id ?? "—"}</TableCell>
                            <TableCell className="text-xs font-mono">{d.product_id ?? "—"}</TableCell>
                            <TableCell className="text-xs text-muted-foreground font-mono">{d.serial_number ?? "—"}</TableCell>
                            <TableCell>
                              {isCompanyWide ? (
                                <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 bg-primary/5 text-primary border-primary/20">All Devices</Badge>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 bg-warning/5 text-warning border-warning/20">
                                    <Laptop className="h-2.5 w-2.5 mr-0.5" />{targets!.length} device{targets!.length > 1 ? "s" : ""}
                                  </Badge>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{d.reason ?? "—"}</TableCell>
                            <TableCell>
                              <div className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium bg-red-500/10 text-red-400">
                                <ShieldOff className="h-2.5 w-2.5" />{d.status}
                              </div>
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">{format(new Date(d.created_at), "MMM d, yyyy")}</TableCell>
                            <TableCell>
                              <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-destructive hover:text-destructive" onClick={() => handleUnblockDevice(d.id)}>
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </TabsContent>
            )}
          </Tabs>
        </div>
      </div>

      {/* Detail Dialog */}
      <Dialog open={!!selectedEvent} onOpenChange={() => setSelectedEvent(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <Usb className="h-4 w-4 text-primary" />
              </div>
              USB Event Details
            </DialogTitle>
            <DialogDescription>Complete metadata for this USB event</DialogDescription>
          </DialogHeader>
          {selectedEvent && (() => {
            const config = actionConfig[selectedEvent.action] ?? actionConfig.connected;
            const Icon = config.icon;
            const TypeIcon = getDeviceTypeIcon(selectedEvent.usb_device_type);
            const deviceName = selectedEvent.usb_device_name && selectedEvent.usb_device_name !== "Unknown USB Device" ? selectedEvent.usb_device_name : "Unknown USB Device";
            return (
              <div className="space-y-4 mt-2">
                <div className="rounded-lg border border-border/50 bg-muted/20 p-4 space-y-3">
                  <div className="flex items-center gap-2 mb-2">
                    <TypeIcon className="h-5 w-5 text-muted-foreground" />
                    <h4 className="text-sm font-semibold">{deviceName}</h4>
                    <Badge variant="outline" className="text-[10px]">{selectedEvent.usb_device_type ?? "unknown"}</Badge>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-sm">
                    <div><p className="text-[11px] text-muted-foreground mb-0.5">Vendor ID</p><p className="font-mono text-sm font-medium">{selectedEvent.vendor_id ?? "—"}</p></div>
                    <div><p className="text-[11px] text-muted-foreground mb-0.5">Product ID</p><p className="font-mono text-sm font-medium">{selectedEvent.product_id ?? "—"}</p></div>
                    <div><p className="text-[11px] text-muted-foreground mb-0.5">Serial</p><p className="font-mono text-xs break-all">{selectedEvent.serial_number ?? "—"}</p></div>
                  </div>
                </div>
                <div className="flex items-center gap-3 rounded-lg border border-border/50 bg-muted/20 p-4">
                  <div className={cn("flex h-10 w-10 items-center justify-center rounded-xl", config.bg)}>
                    <Icon className={cn("h-5 w-5", config.color)} />
                  </div>
                  <div>
                    <p className="text-sm font-semibold">{config.label}</p>
                    <p className="text-xs text-muted-foreground">{format(new Date(selectedEvent.ts * 1000), "EEEE, MMMM d yyyy · HH:mm:ss")}</p>
                  </div>
                  {selectedEvent.duration_seconds > 0 && (
                    <Badge variant="outline" className="ml-auto text-xs">
                      <Clock className="h-3 w-3 mr-1" />{selectedEvent.duration_seconds}s
                    </Badge>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="flex items-center gap-2.5 rounded-lg border border-border/50 bg-muted/20 p-3">
                    <User className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <p className="text-[11px] text-muted-foreground">User</p>
                      <p className="text-sm font-medium">{selectedEvent.username ?? "Unknown"}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 rounded-lg border border-border/50 bg-muted/20 p-3">
                    <Monitor className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <p className="text-[11px] text-muted-foreground">Device</p>
                      <p className="text-sm font-medium font-mono">{selectedEvent.device_id}</p>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Block Dialog — Smart Device Picker */}
      <Dialog open={blockDialogOpen} onOpenChange={setBlockDialogOpen}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-destructive/10">
                <ShieldOff className="h-4 w-4 text-destructive" />
              </div>
              Block USB Device
            </DialogTitle>
            <DialogDescription>Select a known USB device or enter details manually</DialogDescription>
          </DialogHeader>

          {/* Known devices from USB event history */}
          {(() => {
            const isAlreadyBlocked = (d: typeof knownUsbDevices[0]) => {
              return (blockedDevices ?? []).some(b =>
                (b.vendor_id && b.vendor_id === d.vendor_id) &&
                (b.product_id && b.product_id === d.product_id)
              );
            };

            const selectDevice = (d: typeof knownUsbDevices[0]) => {
              setBlockForm({
                usb_device_name: d.usb_device_name,
                vendor_id: d.vendor_id ?? "",
                product_id: d.product_id ?? "",
                serial_number: d.serial_number ?? "",
                reason: "",
                target_device_ids: [],
              });
            };

            return (
              <div className="space-y-4 mt-2">
                {knownUsbDevices.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-2">Select from known devices:</p>
                    <div className="max-h-48 overflow-y-auto rounded-lg border border-border/50 divide-y divide-border/30">
                      {knownUsbDevices.map((d, i) => {
                        const TypeIcon = getDeviceTypeIcon(d.usb_device_type ?? "");
                        const blocked = isAlreadyBlocked(d);
                        const isSelected = blockForm.vendor_id === (d.vendor_id ?? "") && blockForm.product_id === (d.product_id ?? "") && blockForm.usb_device_name === d.usb_device_name;
                        return (
                          <button
                            key={i}
                            onClick={() => !blocked && selectDevice(d)}
                            disabled={blocked}
                            className={cn(
                              "w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors",
                              blocked ? "opacity-40 cursor-not-allowed bg-muted/30" :
                              isSelected ? "bg-primary/10 border-l-2 border-l-primary" :
                              "hover:bg-accent/50"
                            )}
                          >
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-muted shrink-0">
                              <TypeIcon className="h-4 w-4 text-muted-foreground" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-foreground truncate">{d.usb_device_name}</p>
                              <p className="text-[10px] text-muted-foreground">
                                {d.vendor_id && `VID: ${d.vendor_id}`}{d.product_id && ` · PID: ${d.product_id}`}
                                {d.serial_number && ` · S/N: ${d.serial_number.slice(0, 12)}${d.serial_number.length > 12 ? "…" : ""}`}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              {blocked ? (
                                <Badge variant="outline" className="text-[9px] text-destructive border-destructive/30">Blocked</Badge>
                              ) : (
                                <span className="text-[10px] text-muted-foreground">{d.count} events</span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="border-t border-border/50 pt-3">
                  <p className="text-xs font-medium text-muted-foreground mb-2">
                    {knownUsbDevices.length > 0 ? "Selected device details (or enter manually):" : "Enter device details:"}
                  </p>
                  <div className="space-y-2.5">
                    <Input placeholder="USB Device Name" value={blockForm.usb_device_name} onChange={e => setBlockForm(f => ({ ...f, usb_device_name: e.target.value }))} className="bg-background/50 h-9 text-sm" />
                    <div className="grid grid-cols-2 gap-2">
                      <Input placeholder="Vendor ID (VID)" value={blockForm.vendor_id} onChange={e => setBlockForm(f => ({ ...f, vendor_id: e.target.value }))} className="bg-background/50 h-9 text-sm font-mono" />
                      <Input placeholder="Product ID (PID)" value={blockForm.product_id} onChange={e => setBlockForm(f => ({ ...f, product_id: e.target.value }))} className="bg-background/50 h-9 text-sm font-mono" />
                    </div>
                    <Input placeholder="Serial Number (optional)" value={blockForm.serial_number} onChange={e => setBlockForm(f => ({ ...f, serial_number: e.target.value }))} className="bg-background/50 h-9 text-sm font-mono" />
                    <Input placeholder="Reason for blocking (e.g. Unauthorized storage device)" value={blockForm.reason} onChange={e => setBlockForm(f => ({ ...f, reason: e.target.value }))} className="bg-background/50 h-9 text-sm" />

                    {/* Blocking Scope */}
                    <div className="rounded-lg border border-border/50 p-3 space-y-2">
                      <p className="text-xs font-medium text-foreground">Blocking scope</p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => { setBlockScope("all"); setBlockForm(f => ({ ...f, target_device_ids: [] })); }}
                          className={cn("flex-1 rounded-lg border px-3 py-2 text-left transition-all", blockScope === "all" ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border/50 hover:bg-accent/30")}
                        >
                          <div className="flex items-center gap-2">
                            <Shield className="h-4 w-4 text-primary" />
                            <div>
                              <p className="text-xs font-medium">All Computers</p>
                              <p className="text-[10px] text-muted-foreground">Block on every device in the organization</p>
                            </div>
                          </div>
                        </button>
                        <button
                          onClick={() => setBlockScope("specific")}
                          className={cn("flex-1 rounded-lg border px-3 py-2 text-left transition-all", blockScope === "specific" ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border/50 hover:bg-accent/30")}
                        >
                          <div className="flex items-center gap-2">
                            <Laptop className="h-4 w-4 text-primary" />
                            <div>
                              <p className="text-xs font-medium">Specific Computers</p>
                              <p className="text-[10px] text-muted-foreground">Choose which computers to block on</p>
                            </div>
                          </div>
                        </button>
                      </div>

                      {blockScope === "specific" && (
                        <div className="mt-2">
                          <p className="text-[11px] text-muted-foreground mb-1.5">Select target computers:</p>
                          <div className="max-h-32 overflow-y-auto rounded-lg border border-border/30 divide-y divide-border/20">
                            {uniqueDevices.length === 0 ? (
                              <p className="text-xs text-muted-foreground p-3 text-center">No computers found</p>
                            ) : uniqueDevices.map(deviceId => {
                              const isSelected = blockForm.target_device_ids.includes(deviceId);
                              return (
                                <button
                                  key={deviceId}
                                  onClick={() => setBlockForm(f => ({
                                    ...f,
                                    target_device_ids: isSelected
                                      ? f.target_device_ids.filter(d => d !== deviceId)
                                      : [...f.target_device_ids, deviceId]
                                  }))}
                                  className={cn("w-full flex items-center gap-2 px-3 py-2 text-left transition-colors", isSelected ? "bg-primary/10" : "hover:bg-accent/30")}
                                >
                                  <div className={cn("h-4 w-4 rounded border flex items-center justify-center", isSelected ? "bg-primary border-primary" : "border-muted-foreground/30")}>
                                    {isSelected && <svg className="h-3 w-3 text-primary-foreground" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><polyline points="20 6 9 17 4 12" /></svg>}
                                  </div>
                                  <Monitor className="h-3.5 w-3.5 text-muted-foreground" />
                                  <span className="text-xs font-mono">{deviceId}</span>
                                </button>
                              );
                            })}
                          </div>
                          {blockForm.target_device_ids.length > 0 && (
                            <p className="text-[10px] text-primary mt-1">{blockForm.target_device_ids.length} computer(s) selected</p>
                          )}
                        </div>
                      )}
                    </div>

                    <Button className="w-full gap-1.5" onClick={handleBlockDevice} disabled={(!blockForm.usb_device_name && !blockForm.vendor_id && !blockForm.serial_number) || (blockScope === "specific" && blockForm.target_device_ids.length === 0)}>
                      <ShieldOff className="h-4 w-4" /> {blockScope === "all" ? "Block Company-Wide" : `Block on ${blockForm.target_device_ids.length} Computer(s)`}
                    </Button>
                  </div>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
};

export default UsbActivityPage;
