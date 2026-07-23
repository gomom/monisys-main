import { AppLayout } from "@/components/layout/AppLayout";
import { normalizeFileEventAction, useEvents, useFileEventsPage } from "@/hooks/useSupabaseData";
import { supabase } from "@/integrations/supabase/client";
import {
  HardDrive, FolderOpen, FileText, Trash2, FilePlus, Loader2, Search,
  PenLine, Eye, Download, Upload, ArrowUpDown, ChevronLeft, ChevronRight, X, Clock, Monitor, User,
  BarChart3, Activity, FileDown, Zap, Users, Laptop, TrendingUp, TrendingDown,
  File, FileImage, FileSpreadsheet, FileCode, FileArchive, AlertTriangle, CheckCircle2,
  ArrowRight, RefreshCw, Filter, AppWindow, Folder, ExternalLink
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState, useMemo, useEffect } from "react";
import { format, formatDistanceToNow, isToday, isYesterday, subDays } from "date-fns";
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
const actionConfig: Record<string, { icon: typeof FileText; label: string; color: string; bg: string; glow: string }> = {
  created:       { icon: FilePlus,  label: "Created",         color: "text-emerald-400", bg: "bg-emerald-500/10", glow: "shadow-emerald-500/20" },
  modified:      { icon: PenLine,   label: "Modified",        color: "text-blue-400",    bg: "bg-blue-500/10",    glow: "shadow-blue-500/20" },
  deleted:       { icon: Trash2,    label: "Deleted",          color: "text-red-400",     bg: "bg-red-500/10",     glow: "shadow-red-500/20" },
  renamed:       { icon: FileText,  label: "Renamed",         color: "text-amber-400",   bg: "bg-amber-500/10",   glow: "shadow-amber-500/20" },
  opened:        { icon: Eye,       label: "Opened",          color: "text-violet-400",  bg: "bg-violet-500/10",  glow: "shadow-violet-500/20" },
  uploaded:      { icon: Upload,    label: "Uploaded",        color: "text-cyan-400",    bg: "bg-cyan-500/10",    glow: "shadow-cyan-500/20" },
  downloaded:    { icon: Download,  label: "Downloaded",      color: "text-pink-400",    bg: "bg-pink-500/10",    glow: "shadow-pink-500/20" },
  usb_copy_to:   { icon: Upload,    label: "USB Copy To",     color: "text-orange-400",  bg: "bg-orange-500/10",  glow: "shadow-orange-500/20" },
  usb_copy_from: { icon: Download,  label: "USB Copy From",   color: "text-yellow-400",  bg: "bg-yellow-500/10",  glow: "shadow-yellow-500/20" },
  usb_deleted:   { icon: Trash2,    label: "USB Deleted",     color: "text-rose-400",    bg: "bg-rose-500/10",    glow: "shadow-rose-500/20" },
};

const CHART_COLORS = [
  "hsl(var(--success))", "hsl(var(--primary))", "hsl(var(--destructive))",
  "hsl(38, 92%, 50%)", "hsl(var(--chart-4))", "hsl(var(--chart-2))", "hsl(280, 65%, 60%)",
  "hsl(25, 95%, 53%)", "hsl(48, 96%, 53%)", "hsl(350, 89%, 60%)"
];

const allActions = ["created", "modified", "deleted", "renamed", "opened", "uploaded", "downloaded", "usb_copy_to", "usb_copy_from", "usb_deleted"];
const fileTypeOptions = ["PDF", "DOCX", "XLSX", "JPG", "PNG", "TXT", "CSV", "ZIP", "EXE", "PY", "JS", "Other"];
const PAGE_SIZE = 25;
// Paths always filtered (even for "opened" events)
const ALWAYS_NOISY_PATHS = [
  "\\appdata\\",
  "/library/",
  "/caches/",
];

// Paths only filtered for non-opened events
const NOISY_PATH_FRAGMENTS = [
  "\\local storage\\",
  "\\session storage\\",
  "\\leveldb\\",
  "\\code cache\\",
  "\\service worker\\",
  "\\cache\\",
  "\\extensions\\",
  "/application support/google/chrome/",
  "/application support/firefox/",
  "/application support/microsoft edge/",
  "/tmp/",
];

// Extensions to always filter out (even for "opened" events)
const NOISY_EXTENSIONS = [".tmp", ".log", ".etl", ".part", ".lnk", ".swp"];
const NOISY_BASENAMES = ["desktop.ini", "thumbs.db", ".ds_store"];

function getFileIcon(ext: string) {
  const e = ext.toLowerCase();
  if (["jpg", "png", "gif", "svg", "bmp", "webp", "ico"].includes(e)) return FileImage;
  if (["xls", "xlsx", "csv"].includes(e)) return FileSpreadsheet;
  if (["js", "ts", "py", "java", "cpp", "html", "css", "json", "xml", "sql"].includes(e)) return FileCode;
  if (["zip", "rar", "7z", "tar", "gz"].includes(e)) return FileArchive;
  if (["pdf"].includes(e)) return FileText;
  return File;
}

function getFileExtension(path: string) {
  const ext = path.split(".").pop()?.toUpperCase() ?? "";
  return ext.length <= 5 ? ext : "";
}
function getFileName(path: string) {
  return path.split(/[\\/]/).pop() ?? path;
}

function isNoisyFile(path: string, action?: string) {
  const normalizedPath = path.toLowerCase();
  const baseName = normalizedPath.split(/[\\/]/).pop() ?? "";

  // Always filter noisy extensions & basenames (even for "opened")
  if (NOISY_EXTENSIONS.some((ext) => baseName.endsWith(ext))) return true;
  if (NOISY_BASENAMES.includes(baseName)) return true;
  if (baseName.startsWith("~$")) return true;

  // Always filter AppData and similar system paths
  if (ALWAYS_NOISY_PATHS.some((fragment) => normalizedPath.includes(fragment))) return true;

  // For "opened" events, don't filter remaining path fragments
  if (action === "opened") return false;

  return NOISY_PATH_FRAGMENTS.some((fragment) => normalizedPath.includes(fragment));
}

function formatSize(bytes: unknown): string {
  const n = Number(bytes);
  if (!n || isNaN(n)) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

type ParsedEvent = {
  id: string; ts: number; device_id: string; username: string | null;
  filePath: string; action: string; fileName: string; ext: string;
  size: unknown; status: string; message: string; data: Record<string, unknown>;
  browserName: string | null;
  openedBy: string | null;
  kind: "file" | "folder";
  destinationUrl: string | null;
};

function inferKind(data: Record<string, unknown>, fileName: string, ext: string): "file" | "folder" {
  const explicit = (data.kind as string) ?? "";
  if (explicit === "directory" || explicit === "folder") return "folder";
  if (explicit === "file") return "file";
  // No extension + no dot in name → likely a folder
  if (!ext && !fileName.includes(".")) return "folder";
  return "file";
}

function parseEvent(e: any): ParsedEvent {
  const data = (e.data as Record<string, unknown>) ?? {};
  const filePath = (data.file_path as string) ?? (data.path as string) ?? "";
  const action = normalizeFileEventAction((data.action as string) ?? "modified");
  const fileName = (data.file_name as string) ?? getFileName(filePath);
  const ext = getFileExtension(fileName || filePath);
  const size = data.file_size ?? data.size;
  const status = ((data.status as string) ?? "success").toLowerCase();
  const message = (data.message as string) ?? `${action} ${fileName}`;
  const browserName = (data.browser_name as string) ?? null;
  const openedBy = (data.opened_by as string) ?? browserName ?? null;
  const kind = inferKind(data, fileName, ext);
  const destinationUrl = (data.destination_url as string) ?? null;
  return { ...e, filePath, action, fileName, ext, size, status, message, data, browserName, openedBy, kind, destinationUrl };
}

const APP_DISPLAY_NAMES: Record<string, string> = {
  chrome: "Chrome", firefox: "Firefox", msedge: "Edge", edge: "Edge",
  brave: "Brave", opera: "Opera", vivaldi: "Vivaldi", safari: "Safari",
  arc: "Arc", librewolf: "LibreWolf", waterfox: "Waterfox",
  excel: "Excel", winword: "Word", powerpnt: "PowerPoint",
  acrord32: "Acrobat", acrobat: "Acrobat", notepad: "Notepad",
  "notepad++": "Notepad++", code: "VS Code", wordpad: "WordPad",
  mspaint: "Paint", photos: "Photos", vlc: "VLC", wmplayer: "WMP",
  preview: "Preview", textedit: "TextEdit", pages: "Pages",
  numbers: "Numbers", keynote: "Keynote", skim: "Skim",
  "quicktime player": "QuickTime", finder: "Finder",
  "microsoft word": "Word", "microsoft excel": "Excel",
  "microsoft powerpoint": "PowerPoint", "adobe acrobat": "Acrobat",
  "acrobat reader": "Acrobat", "google chrome": "Chrome",
  "brave browser": "Brave", "microsoft edge": "Edge",
};

function getAppDisplayName(raw: string | null): string | null {
  if (!raw) return null;
  return APP_DISPLAY_NAMES[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1);
}

const chartConfigs = {
  area: {
    created: { label: "Created", color: "hsl(var(--success))" },
    modified: { label: "Modified", color: "hsl(var(--primary))" },
    deleted: { label: "Deleted", color: "hsl(var(--destructive))" },
  },
  bar: { count: { label: "Activities", color: "hsl(var(--primary))" } },
  pie: { value: { label: "Count" } },
};

function exportCSV(data: ParsedEvent[]) {
  const headers = ["User", "Device", "File Name", "File Path", "Type", "Action", "Size", "Timestamp", "Status"];
  const rows = data.map(e => [
    e.username ?? "", e.device_id, e.fileName, e.filePath, e.ext,
    e.action, formatSize(e.size), new Date(e.ts * 1000).toISOString(), e.status
  ]);
  const csv = [headers.join(","), ...rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `file_activity_${format(new Date(), "yyyy-MM-dd")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  toast.success("CSV exported successfully");
}

function dayLabel(ts: number) {
  const d = new Date(ts * 1000);
  if (isToday(d)) return "Today";
  if (isYesterday(d)) return "Yesterday";
  return format(d, "EEEE, MMMM d");
}

// ─── Stat Card ───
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
        <div className={cn("flex h-9 w-9 items-center justify-center rounded-lg")} style={{ backgroundColor: `${color}15` }}>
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
function LiveEventRow({ event, isNew }: { event: ParsedEvent; isNew: boolean }) {
  const config = actionConfig[event.action] ?? actionConfig.modified;
  const Icon = config.icon;
  const FileIcon = getFileIcon(event.ext);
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
          <FileIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="text-sm font-medium truncate">{event.fileName}</span>
          {event.ext && (
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 shrink-0">{event.ext}</Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">{event.filePath}</p>
      </div>
      <div className="flex items-center gap-3 shrink-0">
        <div className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border", config.bg, config.color, "border-current/20")}>
          <Icon className="h-3.5 w-3.5" />
          {config.label}
        </div>
        <div className="text-right hidden sm:block">
          <p className="text-xs font-medium">{event.username ?? "—"}</p>
          <p className="text-[10px] text-muted-foreground">{event.device_id.length > 12 ? event.device_id.slice(0, 12) + "…" : event.device_id}</p>
        </div>
        <span className="text-[11px] text-muted-foreground w-16 text-right">
          {formatDistanceToNow(new Date(event.ts * 1000), { addSuffix: false })}
        </span>
      </div>
    </motion.div>
  );
}

const StorageActivityPage = () => {
  const { data: recentEvents, isLoading: isRecentLoading, refetch: refetchRecent } = useEvents("file", 1000);

  const [liveEvents, setLiveEvents] = useState<any[]>([]);
  useEffect(() => {
    const channel = supabase
      .channel("file-events-realtime")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "events", filter: "type=eq.file" }, (payload) => {
        setLiveEvents(prev => [payload.new, ...prev].slice(0, 50));
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<string[]>([]);
  const [deviceFilter, setDeviceFilter] = useState<string[]>([]);
  const [userFilter, setUserFilter] = useState<string[]>([]);
  const [fileTypeFilter, setFileTypeFilter] = useState<string[]>([]);
  const [appFilter, setAppFilter] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState<Date | undefined>();
  const [dateTo, setDateTo] = useState<Date | undefined>();
  const [sortField, setSortField] = useState<"ts" | "action" | "filename">("ts");
  const [sortAsc, setSortAsc] = useState(false);
  const [page, setPage] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState<ParsedEvent | null>(null);
  const [activeTab, setActiveTab] = useState("overview");

  const {
    data: pagedResult,
    isLoading: isTableLoading,
    isFetching: isTableFetching,
    refetch: refetchTable,
  } = useFileEventsPage({
    page,
    pageSize: PAGE_SIZE,
    search,
    actionFilter,
    deviceFilter,
    userFilter,
    dateFrom,
    dateTo,
  });

  const handleRefresh = () => {
    void refetchRecent();
    void refetchTable();
  };

  const allEvents = useMemo(() => {
    const fetched = recentEvents ?? [];
    const existingIds = new Set(fetched.map(e => e.id));
    const newLive = liveEvents.filter(e => !existingIds.has(e.id));
    return [...newLive, ...fetched];
  }, [recentEvents, liveEvents]);

  const parsed = useMemo(
    () => allEvents.map(parseEvent).filter((event) => !isNoisyFile(event.filePath, event.action)),
    [allEvents]
  );
  const pagedEvents = useMemo(
    () => (pagedResult?.data ?? []).map(parseEvent).filter((event) => !isNoisyFile(event.filePath, event.action)),
    [pagedResult]
  );
  const uniqueDevices = useMemo(
    () => Array.from(new Set([...parsed, ...pagedEvents].map((event) => event.device_id))).sort(),
    [parsed, pagedEvents]
  );
  const uniqueUsers = useMemo(
    () => Array.from(new Set([...parsed, ...pagedEvents].flatMap((event) => event.username ? [event.username] : []))).sort(),
    [parsed, pagedEvents]
  );

  const uniqueApps = useMemo(
    () => Array.from(new Set([...parsed, ...pagedEvents].flatMap(e => e.openedBy ? [getAppDisplayName(e.openedBy)!] : []))).sort(),
    [parsed, pagedEvents]
  );

  const filtered = useMemo(() => {
    let list = [...parsed];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(e => e.fileName.toLowerCase().includes(q) || e.filePath.toLowerCase().includes(q) || (e.username ?? "").toLowerCase().includes(q));
    }
    if (actionFilter.length) list = list.filter(e => actionFilter.includes(e.action));
    if (deviceFilter.length) list = list.filter(e => deviceFilter.includes(e.device_id));
    if (userFilter.length) list = list.filter(e => userFilter.includes(e.username ?? ""));
    if (appFilter.length) list = list.filter(e => {
      const display = getAppDisplayName(e.openedBy);
      return display ? appFilter.includes(display) : false;
    });
    if (fileTypeFilter.length) {
      list = list.filter(e => {
        const ext = e.ext.toUpperCase();
        if (fileTypeFilter.includes("Other")) return fileTypeFilter.includes(ext) || !fileTypeOptions.slice(0, -1).includes(ext);
        return fileTypeFilter.includes(ext);
      });
    }
    if (dateFrom) list = list.filter(e => e.ts * 1000 >= dateFrom.getTime());
    if (dateTo) {
      const end = new Date(dateTo); end.setHours(23, 59, 59, 999);
      list = list.filter(e => e.ts * 1000 <= end.getTime());
    }
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === "ts") cmp = a.ts - b.ts;
      else if (sortField === "action") cmp = a.action.localeCompare(b.action);
      else cmp = a.fileName.localeCompare(b.fileName);
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [parsed, search, actionFilter, deviceFilter, userFilter, appFilter, fileTypeFilter, dateFrom, dateTo, sortField, sortAsc]);

  // Stats
  const stats = useMemo(() => {
    const now = new Date();
    const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
    const yesterdayStart = subDays(todayStart, 1);
    const todayTs = todayStart.getTime() / 1000;
    const yesterdayTs = yesterdayStart.getTime() / 1000;
    const todayEvents = parsed.filter(e => e.ts >= todayTs);
    const yesterdayEvents = parsed.filter(e => e.ts >= yesterdayTs && e.ts < todayTs);
    const trend = yesterdayEvents.length > 0
      ? Math.round(((todayEvents.length - yesterdayEvents.length) / yesterdayEvents.length) * 100)
      : 0;
    return {
      total: filtered.length,
      totalToday: todayEvents.length,
      created: filtered.filter(e => e.action === "created").length,
      modified: filtered.filter(e => e.action === "modified").length,
      deleted: filtered.filter(e => e.action === "deleted").length,
      activeUsers: new Set(filtered.map(e => e.username).filter(Boolean)).size,
      activeDevices: new Set(filtered.map(e => e.device_id)).size,
      trend,
    };
  }, [filtered, parsed]);

  // Chart data
  const areaData = useMemo(() => {
    const buckets: Record<string, { time: string; created: number; modified: number; deleted: number }> = {};
    filtered.forEach(e => {
      const hour = format(new Date(e.ts * 1000), "MMM d HH:00");
      if (!buckets[hour]) buckets[hour] = { time: hour, created: 0, modified: 0, deleted: 0 };
      if (e.action === "created") buckets[hour].created++;
      else if (e.action === "modified") buckets[hour].modified++;
      else if (e.action === "deleted") buckets[hour].deleted++;
    });
    return Object.values(buckets).slice(-24);
  }, [filtered]);

  const pieData = useMemo(() => {
    const counts: Record<string, number> = {};
    filtered.forEach(e => { counts[e.action] = (counts[e.action] || 0) + 1; });
    return Object.entries(counts).map(([name, value]) => ({ name: name.charAt(0).toUpperCase() + name.slice(1), value }));
  }, [filtered]);

  const topExtensions = useMemo(() => {
    const counts: Record<string, number> = {};
    filtered.forEach(e => { if (e.ext) counts[e.ext] = (counts[e.ext] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, count]) => ({ name, count }));
  }, [filtered]);

  const recentActivity = useMemo(() => {
    const grouped: { day: string; items: ParsedEvent[] }[] = [];
    for (const entry of filtered.slice(0, 100)) {
      const day = dayLabel(entry.ts);
      const last = grouped[grouped.length - 1];
      if (last && last.day === day) last.items.push(entry);
      else grouped.push({ day, items: [entry] });
    }
    return grouped;
  }, [filtered]);

  const fullLogRows = useMemo(() => {
    let list = [...pagedEvents];
    if (appFilter.length) {
      list = list.filter(e => {
        const display = getAppDisplayName(e.openedBy);
        return display ? appFilter.includes(display) : false;
      });
    }
    if (fileTypeFilter.length) {
      list = list.filter((event) => {
        const ext = event.ext.toUpperCase();
        if (fileTypeFilter.includes("Other")) {
          return fileTypeFilter.includes(ext) || !fileTypeOptions.slice(0, -1).includes(ext);
        }
        return fileTypeFilter.includes(ext);
      });
    }
    list.sort((a, b) => {
      let cmp = 0;
      if (sortField === "ts") cmp = a.ts - b.ts;
      else if (sortField === "action") cmp = a.action.localeCompare(b.action);
      else cmp = a.fileName.localeCompare(b.fileName);
      return sortAsc ? cmp : -cmp;
    });
    return list;
  }, [pagedEvents, appFilter, fileTypeFilter, sortField, sortAsc]);
  const totalPages = Math.max(1, Math.ceil((pagedResult?.count ?? 0) / PAGE_SIZE));
  const hasActiveFilters = search || actionFilter.length || deviceFilter.length || userFilter.length || appFilter.length || fileTypeFilter.length || dateFrom || dateTo;
  const [liveSearch, setLiveSearch] = useState("");
  const [liveActionFilter, setLiveActionFilter] = useState<string[]>([]);
  const [liveDeviceFilter, setLiveDeviceFilter] = useState<string[]>([]);
  const liveFeed = useMemo(() => {
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    // Show all events from the last 24 hours (persisted in DB, survives page reloads)
    let feed = parsed.filter(e => e.ts * 1000 >= oneDayAgo);
    if (liveSearch) {
      const q = liveSearch.toLowerCase();
      feed = feed.filter(e => e.fileName.toLowerCase().includes(q) || e.filePath.toLowerCase().includes(q) || (e.username ?? "").toLowerCase().includes(q));
    }
    if (liveActionFilter.length) {
      feed = feed.filter(e => liveActionFilter.includes(e.action));
    }
    if (liveDeviceFilter.length) {
      feed = feed.filter(e => liveDeviceFilter.includes(e.device_id));
    }
    return feed;
  }, [parsed, liveSearch, liveActionFilter, liveDeviceFilter]);

  function toggleSort(field: typeof sortField) {
    if (sortField === field) setSortAsc(!sortAsc);
    else { setSortField(field); setSortAsc(false); }
  }
  function clearFilters() {
    setSearch(""); setActionFilter([]); setDeviceFilter([]); setUserFilter([]); setAppFilter([]); setFileTypeFilter([]);
    setDateFrom(undefined); setDateTo(undefined); setPage(0);
  }
  function toggleFilter(arr: string[], val: string, setter: (v: string[]) => void) {
    setter(arr.includes(val) ? arr.filter(v => v !== val) : [...arr, val]);
    setPage(0);
  }

  useEffect(() => {
    setPage((currentPage) => Math.min(currentPage, Math.max(0, totalPages - 1)));
  }, [totalPages]);

  return (
    <AppLayout title="File Activity" subtitle="Monitor every file operation across your organization">
      <div className="space-y-5">
        {/* Header with tabs */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
            <div className="flex items-center justify-between flex-wrap gap-3">
              <TabsList className="bg-card/80 border border-border/50">
                <TabsTrigger value="overview" className="gap-1.5 text-xs"><BarChart3 className="h-3.5 w-3.5" />Overview</TabsTrigger>
                <TabsTrigger value="live" className="gap-1.5 text-xs"><Zap className="h-3.5 w-3.5" />Live Feed</TabsTrigger>
                <TabsTrigger value="table" className="gap-1.5 text-xs"><FileText className="h-3.5 w-3.5" />Full Log</TabsTrigger>
              </TabsList>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={handleRefresh}>
                  <RefreshCw className="h-3 w-3" /> Refresh
                </Button>
                <Button variant="outline" size="sm" className="gap-1.5 text-xs h-8" onClick={() => exportCSV(filtered)}>
                  <FileDown className="h-3.5 w-3.5" /> Export
                </Button>
              </div>
            </div>

            {/* ━━━ OVERVIEW TAB ━━━ */}
            <TabsContent value="overview" className="space-y-5 mt-5">
              {/* User / Device filter bar for Overview */}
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
                <RichStatCard title="Created" value={stats.created} icon={FilePlus} color="hsl(var(--success))" />
                <RichStatCard title="Modified" value={stats.modified} icon={PenLine} color="hsl(var(--primary))" />
                <RichStatCard title="Deleted" value={stats.deleted} icon={Trash2} color="hsl(var(--destructive))" />
                <RichStatCard title="Users" value={stats.activeUsers} icon={Users} color="hsl(var(--chart-4))" />
                <RichStatCard title="Devices" value={stats.activeDevices} icon={Laptop} color="hsl(var(--chart-3))" />
              </div>

              {/* Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Activity Trend - spans 2 cols */}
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
                          <linearGradient id="fillCreated" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--success))" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="hsl(var(--success))" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="fillModified" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="fillDeleted" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="hsl(var(--destructive))" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="hsl(var(--destructive))" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" className="stroke-border/20" />
                        <XAxis dataKey="time" tick={{ fontSize: 10 }} className="text-muted-foreground" />
                        <YAxis tick={{ fontSize: 10 }} />
                        <ChartTooltip content={<ChartTooltipContent />} />
                        <Area type="monotone" dataKey="created" stroke="hsl(var(--success))" fill="url(#fillCreated)" strokeWidth={2} />
                        <Area type="monotone" dataKey="modified" stroke="hsl(var(--primary))" fill="url(#fillModified)" strokeWidth={2} />
                        <Area type="monotone" dataKey="deleted" stroke="hsl(var(--destructive))" fill="url(#fillDeleted)" strokeWidth={2} />
                      </AreaChart>
                    </ChartContainer>
                  ) : (
                    <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data available</div>
                  )}
                </div>

                {/* Action Distribution */}
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                  <h3 className="text-sm font-semibold text-foreground mb-1">Action Breakdown</h3>
                  <p className="text-xs text-muted-foreground mb-4">Distribution of file operations</p>
                  {pieData.length > 0 ? (
                    <>
                      <ChartContainer config={chartConfigs.pie} className="h-[160px] w-full">
                        <PieChart>
                          <ChartTooltip content={<ChartTooltipContent />} />
                          <Pie data={pieData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={40} outerRadius={70} paddingAngle={2}>
                            {pieData.map((_, i) => (
                              <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                            ))}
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
                  ) : (
                    <div className="h-[240px] flex items-center justify-center text-muted-foreground text-sm">No data</div>
                  )}
                </div>
              </div>

              {/* File types + Recent grouped */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                {/* Top file types */}
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5">
                  <h3 className="text-sm font-semibold text-foreground mb-1">Top File Types</h3>
                  <p className="text-xs text-muted-foreground mb-4">Most active file extensions</p>
                  {topExtensions.length > 0 ? (
                    <div className="space-y-2">
                      {topExtensions.map((ext, i) => {
                        const maxCount = topExtensions[0]?.count || 1;
                        const pct = (ext.count / maxCount) * 100;
                        const ExtIcon = getFileIcon(ext.name);
                        return (
                          <div key={ext.name} className="flex items-center gap-2">
                            <ExtIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <span className="text-xs font-medium w-10">.{ext.name.toLowerCase()}</span>
                            <div className="flex-1 h-5 rounded-md bg-muted/50 overflow-hidden">
                              <motion.div
                                initial={{ width: 0 }}
                                animate={{ width: `${pct}%` }}
                                transition={{ duration: 0.5, delay: i * 0.05 }}
                                className="h-full rounded-md"
                                style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] + "40", borderLeft: `3px solid ${CHART_COLORS[i % CHART_COLORS.length]}` }}
                              />
                            </div>
                            <span className="text-xs text-muted-foreground w-8 text-right">{ext.count}</span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No data</p>
                  )}
                </div>

                {/* Recent Activity grouped by day */}
                <div className="lg:col-span-2 rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm p-5 max-h-[400px] overflow-y-auto">
                  <div className="flex items-center justify-between mb-4">
                    <div>
                      <h3 className="text-sm font-semibold text-foreground">Recent Activity</h3>
                      <p className="text-xs text-muted-foreground mt-0.5">Latest file operations</p>
                    </div>
                    <Button variant="ghost" size="sm" className="text-xs gap-1 h-7" onClick={() => setActiveTab("table")}>
                      View all <ArrowRight className="h-3 w-3" />
                    </Button>
                  </div>
                  {recentActivity.length === 0 ? (
                    <div className="py-12 text-center">
                      <HardDrive className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" />
                      <p className="text-sm text-muted-foreground">No activity yet</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {recentActivity.slice(0, 3).map(group => (
                        <div key={group.day}>
                          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2">{group.day}</p>
                          <div className="space-y-1">
                            {group.items.slice(0, 8).map(event => {
                              const config = actionConfig[event.action] ?? actionConfig.modified;
                              const Icon = config.icon;
                              return (
                                <div key={event.id} className="flex items-center gap-2.5 py-1.5 px-2 rounded-md hover:bg-accent/30 transition-colors cursor-pointer" onClick={() => setSelectedEvent(event)}>
                                  <div className={cn("flex h-6 w-6 items-center justify-center rounded-md", config.bg)}>
                                    <Icon className={cn("h-3 w-3", config.color)} />
                                  </div>
                                  <span className="text-xs font-medium truncate flex-1">{event.fileName}</span>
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

            {/* ━━━ LIVE FEED TAB ━━━ */}
            <TabsContent value="live" className="space-y-4 mt-5">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center gap-3">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                  </span>
                  <span className="text-sm font-semibold text-foreground">Real-Time File Activity</span>
                </div>
              </div>

              {/* Live feed filters */}
              <div className="flex items-center gap-3 flex-wrap">
                <div className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input placeholder="Search file name…" value={liveSearch} onChange={e => setLiveSearch(e.target.value)} className="pl-9 h-8 text-xs bg-background/50" />
                </div>
                <div className="flex gap-1.5 items-center flex-wrap">
                  {allActions.map(a => {
                    const cfg = actionConfig[a];
                    const active = liveActionFilter.includes(a);
                    return (
                      <button key={a} onClick={() => setLiveActionFilter(prev => prev.includes(a) ? prev.filter(v => v !== a) : [...prev, a])}
                        className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all duration-200",
                          active ? cn(cfg?.bg, cfg?.color, "ring-1 ring-current") : "bg-muted/50 text-muted-foreground hover:bg-muted"
                        )}
                      >{a.charAt(0).toUpperCase() + a.slice(1)}</button>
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
                {isRecentLoading ? (
                  <div className="flex justify-center py-16"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
                ) : liveFeed.length === 0 ? (
                  <div className="py-16 text-center">
                    <Zap className="h-8 w-8 text-muted-foreground/20 mx-auto mb-2" />
                    <p className="text-sm text-muted-foreground">{(liveSearch || liveActionFilter.length || liveDeviceFilter.length) ? "No events match your filters" : "Waiting for file activity…"}</p>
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
                    <Input placeholder="Search files, paths, or users…" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} className="pl-9 h-9 text-sm bg-background/50" />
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
                  {allActions.map(a => {
                    const cfg = actionConfig[a];
                    const active = actionFilter.includes(a);
                    return (
                      <button key={a} onClick={() => toggleFilter(actionFilter, a, setActionFilter)}
                        className={cn(
                          "rounded-full px-3 py-1 text-[11px] font-medium transition-all duration-200",
                          active ? cn(cfg?.bg, cfg?.color, "ring-1 ring-current") : "bg-muted/50 text-muted-foreground hover:bg-muted"
                        )}
                      >
                        {a.charAt(0).toUpperCase() + a.slice(1)}
                      </button>
                    );
                  })}
                </div>

                {/* Device + Type filters */}
                <div className="flex gap-4 flex-wrap">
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
                  {uniqueApps.length > 0 && (
                    <div className="flex gap-1.5 flex-wrap items-center">
                      <AppWindow className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                      {uniqueApps.slice(0, 8).map(app => (
                        <button key={app} onClick={() => toggleFilter(appFilter, app, setAppFilter)}
                          className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", appFilter.includes(app) ? "bg-violet-500/15 text-violet-400 ring-1 ring-violet-400/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                        >{app}</button>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-1.5 flex-wrap items-center">
                    <File className="h-3.5 w-3.5 text-muted-foreground mr-0.5" />
                    {fileTypeOptions.map(ft => (
                      <button key={ft} onClick={() => toggleFilter(fileTypeFilter, ft, setFileTypeFilter)}
                        className={cn("rounded-full px-2.5 py-1 text-[11px] font-medium transition-all", fileTypeFilter.includes(ft) ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted")}
                      >{ft}</button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  {(pagedResult?.count ?? 0)} matching event{(pagedResult?.count ?? 0) !== 1 ? "s" : ""}
                  {fileTypeFilter.length > 0 ? ` · ${fullLogRows.length} shown on this page after type filter` : ""}
                </p>
                {isTableFetching && !isTableLoading && (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Updating…
                  </div>
                )}
              </div>

              {isTableLoading ? (
                <div className="flex justify-center p-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : fullLogRows.length === 0 ? (
                <div className="rounded-xl border border-border/50 bg-card/80 p-16 text-center">
                  <HardDrive className="h-10 w-10 text-muted-foreground/20 mx-auto mb-3" />
                  <p className="text-sm font-medium text-muted-foreground">No file activity matches your filters</p>
                  <p className="text-xs text-muted-foreground mt-1">Try adjusting your search or filter criteria</p>
                </div>
              ) : (
                <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="w-[100px]">User</TableHead>
                        <TableHead className="w-[100px]">Device</TableHead>
                        <TableHead className="cursor-pointer" onClick={() => toggleSort("filename")}><span className="flex items-center gap-1">File <ArrowUpDown className="h-3 w-3" /></span></TableHead>
                        <TableHead>Path</TableHead>
                        <TableHead className="w-[50px]">Type</TableHead>
                        <TableHead className="w-[55px]">Kind</TableHead>
                        <TableHead className="cursor-pointer w-[90px]" onClick={() => toggleSort("action")}><span className="flex items-center gap-1">Action <ArrowUpDown className="h-3 w-3" /></span></TableHead>
                        <TableHead className="w-[80px]">App</TableHead>
                        <TableHead className="w-[55px]">Size</TableHead>
                        <TableHead className="cursor-pointer w-[130px]" onClick={() => toggleSort("ts")}><span className="flex items-center gap-1">Time <ArrowUpDown className="h-3 w-3" /></span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {fullLogRows.map(event => {
                        const config = actionConfig[event.action] ?? actionConfig.modified;
                        const Icon = config.icon;
                        const FileTypeIcon = getFileIcon(event.ext);
                        return (
                          <TableRow key={event.id} className="cursor-pointer hover:bg-accent/30 transition-colors" onClick={() => setSelectedEvent(event)}>
                            <TableCell className="text-xs font-medium">{event.username ?? "—"}</TableCell>
                            <TableCell className="text-[11px] text-muted-foreground font-mono">{event.device_id.length > 12 ? event.device_id.slice(0, 12) + "…" : event.device_id}</TableCell>
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <FileTypeIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                <span className="text-xs font-medium truncate max-w-[140px]">{event.fileName}</span>
                              </div>
                            </TableCell>
                            <TableCell className="text-[11px] font-mono text-muted-foreground truncate max-w-[180px]" title={event.filePath}>{event.filePath || "—"}</TableCell>
                            <TableCell>{event.ext && <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">{event.ext}</Badge>}</TableCell>
                            <TableCell>
                              <span className={cn("inline-flex items-center gap-1 text-[10px] font-medium", event.kind === "folder" ? "text-amber-500" : "text-muted-foreground")}>
                                {event.kind === "folder" ? <Folder className="h-3 w-3" /> : <File className="h-3 w-3" />}
                                {event.kind === "folder" ? "Folder" : "File"}
                              </span>
                            </TableCell>
                            <TableCell>
                              <div className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium", config.bg, config.color)}>
                                <Icon className="h-2.5 w-2.5" />
                                {config.label}
                              </div>
                            </TableCell>
                            <TableCell>
                              {event.destinationUrl ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground max-w-[180px] truncate" title={event.destinationUrl}>
                                  <ExternalLink className="h-3 w-3 shrink-0" />
                                  {(() => { try { return new URL(event.destinationUrl).hostname; } catch { return event.destinationUrl; } })()}
                                </span>
                              ) : getAppDisplayName(event.openedBy) ? (
                                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                  <AppWindow className="h-3 w-3 shrink-0" />
                                  {getAppDisplayName(event.openedBy)}
                                </span>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="text-[11px] text-muted-foreground">{formatSize(event.size)}</TableCell>
                            <TableCell className="text-[11px] text-muted-foreground">{format(new Date(event.ts * 1000), "MMM d, HH:mm")}</TableCell>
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
          </Tabs>
        </div>
      </div>

      {/* Detail Dialog */}
      <Dialog open={!!selectedEvent} onOpenChange={open => !open && setSelectedEvent(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10">
                <FileText className="h-4 w-4 text-primary" />
              </div>
              File Event Details
            </DialogTitle>
            <DialogDescription>Complete information for this file operation</DialogDescription>
          </DialogHeader>
          {selectedEvent && (() => {
            const config = actionConfig[selectedEvent.action] ?? actionConfig.modified;
            const Icon = config.icon;
            const FileTypeIcon = getFileIcon(selectedEvent.ext);
            return (
              <div className="space-y-4 mt-2">
                {/* File info */}
                <div className="rounded-lg border border-border/50 bg-muted/20 p-4 space-y-3">
                  <div className="flex items-center gap-2 mb-2">
                    <FileTypeIcon className="h-5 w-5 text-muted-foreground" />
                    <h4 className="text-sm font-semibold">{selectedEvent.fileName}</h4>
                    {selectedEvent.ext && <Badge variant="outline" className="text-[10px]">{selectedEvent.ext}</Badge>}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-sm">
                    <div><p className="text-[11px] text-muted-foreground mb-0.5">Full Path</p><p className="font-mono text-xs break-all">{selectedEvent.filePath}</p></div>
                    <div><p className="text-[11px] text-muted-foreground mb-0.5">File Size</p><p className="text-sm font-medium">{formatSize(selectedEvent.size)}</p></div>
                  </div>
                </div>
                {/* Action */}
                <div className="flex items-center gap-3 rounded-lg border border-border/50 bg-muted/20 p-4">
                  <div className={cn("flex h-10 w-10 items-center justify-center rounded-xl", config.bg)}>
                    <Icon className={cn("h-5 w-5", config.color)} />
                  </div>
                  <div>
                    <p className="text-sm font-semibold">{config.label}{getAppDisplayName(selectedEvent.openedBy) ? ` via ${getAppDisplayName(selectedEvent.openedBy)}` : ""}</p>
                    <p className="text-xs text-muted-foreground">{format(new Date(selectedEvent.ts * 1000), "EEEE, MMMM d yyyy · HH:mm:ss")}</p>
                  </div>
                  <div className={cn("ml-auto flex items-center gap-1 text-xs font-medium", selectedEvent.status === "failed" ? "text-red-400" : "text-emerald-400")}>
                    {selectedEvent.status === "failed" ? <AlertTriangle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                    {selectedEvent.status === "failed" ? "Failed" : "Success"}
                  </div>
                </div>
                {/* User & Device */}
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
    </AppLayout>
  );
};

export default StorageActivityPage;
