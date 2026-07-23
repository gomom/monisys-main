import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { useQuery } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import { format, formatDistanceToNow } from "date-fns";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from "@/components/ui/table";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription
} from "@/components/ui/dialog";
import { motion } from "framer-motion";
import {
  HeartPulse, Search, Monitor, Cpu, MemoryStick, Wifi, WifiOff,
  HardDrive, Eye, FileSearch, Usb, Activity, RefreshCw, Loader2,
  ChevronLeft, ChevronRight, CheckCircle2, XCircle, Clock, Server
} from "lucide-react";

const PAGE_SIZE = 20;

function useDevicesWithHealth() {
  return useQuery({
    queryKey: ["agent-health-devices"],
    queryFn: async () => {
      const { data: devices, error } = await supabase
        .from("devices")
        .select("*")
        .order("last_seen", { ascending: false });
      if (error) throw error;
      return devices ?? [];
    },
    refetchInterval: 30000,
  });
}

function useLatestHeartbeats(deviceIds: string[]) {
  return useQuery({
    queryKey: ["agent-heartbeats", deviceIds],
    enabled: deviceIds.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("type", "heartbeat")
        .in("device_id", deviceIds)
        .order("ts", { ascending: false })
        .limit(deviceIds.length * 2);
      if (error) throw error;

      const map = new Map<string, any>();
      for (const ev of data ?? []) {
        if (!map.has(ev.device_id)) map.set(ev.device_id, ev);
      }
      return map;
    },
    refetchInterval: 30000,
  });
}

function useMonitoringStatus(deviceIds: string[]) {
  return useQuery({
    queryKey: ["agent-monitoring-status", deviceIds],
    enabled: deviceIds.length > 0,
    queryFn: async () => {
      const tenMinAgo = Math.floor((Date.now() - 10 * 60 * 1000) / 1000);
      const results = new Map<string, { file: boolean; search: boolean; usb: boolean }>();

      const { data: fileEvts } = await supabase
        .from("events")
        .select("device_id")
        .eq("type", "file")
        .gte("ts", tenMinAgo)
        .in("device_id", deviceIds)
        .limit(200);

      const { data: searchEvts } = await supabase
        .from("events")
        .select("device_id")
        .eq("type", "search_query")
        .gte("ts", tenMinAgo)
        .in("device_id", deviceIds)
        .limit(200);

      const { data: usbEvts } = await supabase
        .from("usb_events")
        .select("device_id")
        .gte("ts", tenMinAgo)
        .in("device_id", deviceIds)
        .limit(200);

      const fileSet = new Set((fileEvts ?? []).map(e => e.device_id));
      const searchSet = new Set((searchEvts ?? []).map(e => e.device_id));
      const usbSet = new Set((usbEvts ?? []).map(e => e.device_id));

      for (const id of deviceIds) {
        results.set(id, {
          file: fileSet.has(id),
          search: searchSet.has(id),
          usb: usbSet.has(id),
        });
      }
      return results;
    },
    refetchInterval: 60000,
  });
}

function StatusDot({ status }: { status: string }) {
  const isOnline = status === "online";
  const isIdle = status === "idle";
  return (
    <span className={cn(
      "inline-block h-2.5 w-2.5 rounded-full ring-2 ring-background",
      isOnline ? "bg-emerald-500" : isIdle ? "bg-amber-500" : "bg-muted-foreground/40"
    )} />
  );
}

function MonitorFlag({ active, label, icon: Icon }: { active: boolean; label: string; icon: typeof Activity }) {
  return (
    <div className={cn(
      "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-medium transition-all",
      active
        ? "bg-emerald-500/10 text-emerald-500"
        : "bg-muted/50 text-muted-foreground"
    )}>
      <Icon className="h-3 w-3" />
      {label}
      {active ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3 opacity-50" />}
    </div>
  );
}

function StatCard({ title, value, icon: Icon, color }: {
  title: string; value: string | number; icon: typeof Activity; color: string;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      className="relative overflow-hidden rounded-xl border border-border/50 p-4 bg-card/80 backdrop-blur-sm"
    >
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium text-muted-foreground">{title}</p>
          <p className="text-2xl font-bold tracking-tight text-foreground mt-1">{value}</p>
        </div>
        <div className="flex h-9 w-9 items-center justify-center rounded-lg" style={{ backgroundColor: `${color}15` }}>
          <Icon className="h-4 w-4" style={{ color }} />
        </div>
      </div>
    </motion.div>
  );
}

const AgentHealthPage = () => {
  const { roles } = useAuth();
  const { data: devices, isLoading, refetch } = useDevicesWithHealth();
  const deviceIds = useMemo(() => (devices ?? []).map(d => d.device_id), [devices]);
  const { data: heartbeats } = useLatestHeartbeats(deviceIds);
  const { data: monitoringStatus } = useMonitoringStatus(deviceIds);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "online" | "idle" | "offline">("all");
  const [page, setPage] = useState(0);
  const [selectedDevice, setSelectedDevice] = useState<any>(null);

  const filtered = useMemo(() => {
    let list = [...(devices ?? [])];
    if (statusFilter !== "all") list = list.filter(d => d.status === statusFilter);
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(d =>
        (d.device_id ?? "").toLowerCase().includes(q) ||
        (d.username ?? "").toLowerCase().includes(q) ||
        (d.os ?? "").toLowerCase().includes(q) ||
        (d.ip_address ?? "").toLowerCase().includes(q)
      );
    }
    return list;
  }, [devices, statusFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const onlineCount = (devices ?? []).filter(d => d.status === "online").length;
  const idleCount = (devices ?? []).filter(d => d.status === "idle").length;
  const offlineCount = (devices ?? []).filter(d => d.status === "offline").length;

  return (
    <AppLayout title="Agent Health" subtitle="Monitor agent heartbeats, versions, and active watchers per device">
      <div className="space-y-6 p-4 md:p-6">
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={() => refetch()} className="gap-2">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard title="Total Agents" value={devices?.length ?? 0} icon={Server} color="hsl(var(--primary))" />
          <StatCard title="Online" value={onlineCount} icon={Wifi} color="hsl(var(--success))" />
          <StatCard title="Idle" value={idleCount} icon={Clock} color="hsl(38, 92%, 50%)" />
          <StatCard title="Offline" value={offlineCount} icon={WifiOff} color="hsl(var(--destructive))" />
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              placeholder="Search device ID, user, OS, IP…"
              value={search}
              onChange={e => { setSearch(e.target.value); setPage(0); }}
              className="pl-9 h-8 text-xs bg-card/80"
            />
          </div>
          <div className="flex gap-1">
            {(["all", "online", "idle", "offline"] as const).map(v => (
              <button
                key={v}
                onClick={() => { setStatusFilter(v); setPage(0); }}
                className={cn(
                  "rounded-full px-3 py-1 text-[11px] font-medium capitalize transition-all",
                  statusFilter === v ? "bg-primary/15 text-primary ring-1 ring-primary/30" : "bg-muted/50 text-muted-foreground hover:bg-muted"
                )}
              >
                {v}
              </button>
            ))}
          </div>
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="rounded-xl border border-border/50 bg-card/80 backdrop-blur-sm overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="text-xs w-10">Status</TableHead>
                  <TableHead className="text-xs">Device</TableHead>
                  <TableHead className="text-xs hidden sm:table-cell">User</TableHead>
                  <TableHead className="text-xs hidden md:table-cell">OS</TableHead>
                  <TableHead className="text-xs">Version</TableHead>
                  <TableHead className="text-xs">Last Heartbeat</TableHead>
                  <TableHead className="text-xs hidden lg:table-cell">CPU / MEM</TableHead>
                  <TableHead className="text-xs">Monitoring</TableHead>
                  <TableHead className="text-xs w-10"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="text-center py-12 text-muted-foreground">
                      <Server className="h-8 w-8 mx-auto mb-2 opacity-30" />
                      <p className="text-sm">No agents found</p>
                    </TableCell>
                  </TableRow>
                ) : paged.map(device => {
                  const hb = heartbeats?.get(device.device_id);
                  const hbData = (hb?.data as Record<string, unknown>) ?? {};
                  const mon = monitoringStatus?.get(device.device_id);
                  const lastSeenDate = device.last_seen ? new Date(device.last_seen) : null;

                  return (
                    <TableRow
                      key={device.id}
                      className="group cursor-pointer hover:bg-accent/30"
                      onClick={() => setSelectedDevice(device)}
                    >
                      <TableCell><StatusDot status={device.status} /></TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Monitor className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          <span className="text-xs font-medium font-mono truncate max-w-[160px]">
                            {device.device_id}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">
                        <span className="text-xs">{device.username ?? "—"}</span>
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <span className="text-xs text-muted-foreground truncate max-w-[150px] block">
                          {device.os ?? "—"}
                        </span>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 font-mono">
                          {device.agent_version ?? "—"}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        {lastSeenDate ? (
                          <div className="text-xs">
                            <span className="text-muted-foreground">
                              {formatDistanceToNow(lastSeenDate, { addSuffix: true })}
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {hbData.cpu_percent !== undefined ? (
                          <div className="flex items-center gap-2 text-xs font-mono">
                            <span className="flex items-center gap-1">
                              <Cpu className="h-3 w-3 text-muted-foreground" />
                              {Number(hbData.cpu_percent).toFixed(0)}%
                            </span>
                            <span className="flex items-center gap-1">
                              <MemoryStick className="h-3 w-3 text-muted-foreground" />
                              {Number(hbData.memory_percent).toFixed(0)}%
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1 flex-wrap">
                          <MonitorFlag active={mon?.file ?? false} label="Files" icon={HardDrive} />
                          <MonitorFlag active={mon?.usb ?? false} label="USB" icon={Usb} />
                          <MonitorFlag active={mon?.search ?? false} label="Search" icon={FileSearch} />
                        </div>
                      </TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" className="h-6 w-6 p-0" onClick={(e) => { e.stopPropagation(); setSelectedDevice(device); }}>
                          <Eye className="h-3.5 w-3.5" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-border/30">
                <span className="text-xs text-muted-foreground">{filtered.length} agents · Page {page + 1}/{totalPages}</span>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={page === 0} onClick={() => setPage(p => p - 1)}>
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" disabled={page >= totalPages - 1} onClick={() => setPage(p => p + 1)}>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        <DeviceDetailDialog
          device={selectedDevice}
          heartbeat={selectedDevice ? heartbeats?.get(selectedDevice.device_id) : undefined}
          monitoring={selectedDevice ? monitoringStatus?.get(selectedDevice.device_id) : undefined}
          onClose={() => setSelectedDevice(null)}
        />
      </div>
    </AppLayout>
  );
};

function DeviceDetailDialog({ device, heartbeat, monitoring, onClose }: {
  device: any; heartbeat: any; monitoring: any; onClose: () => void;
}) {
  if (!device) return null;
  const hbData = (heartbeat?.data as Record<string, unknown>) ?? {};
  const lastSeen = device.last_seen ? new Date(device.last_seen) : null;

  return (
    <Dialog open={!!device} onOpenChange={v => !v && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <StatusDot status={device.status} />
            Agent Details
          </DialogTitle>
          <DialogDescription className="font-mono text-xs">{device.device_id}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <div className="grid grid-cols-2 gap-3">
            <InfoItem label="Username" value={device.username ?? "—"} />
            <InfoItem label="Status" value={device.status} />
            <InfoItem label="OS" value={device.os ?? "—"} />
            <InfoItem label="Agent Version" value={device.agent_version ?? "—"} />
            <InfoItem label="IP Address" value={device.ip_address ?? "—"} />
            <InfoItem label="Last Seen" value={lastSeen ? format(lastSeen, "MMM d, HH:mm:ss") : "—"} />
          </div>

          {heartbeat && (
            <div className="rounded-lg border border-border/50 p-3 space-y-2">
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <HeartPulse className="h-3.5 w-3.5 text-primary" />
                Last Heartbeat
              </p>
              <div className="grid grid-cols-2 gap-2">
                <InfoItem label="CPU" value={hbData.cpu_percent !== undefined ? `${Number(hbData.cpu_percent).toFixed(1)}%` : "—"} />
                <InfoItem label="Memory" value={hbData.memory_percent !== undefined ? `${Number(hbData.memory_percent).toFixed(1)}%` : "—"} />
                <InfoItem label="OS Platform" value={(hbData.os as string) ?? "—"} />
                <InfoItem label="Boot Time" value={hbData.boot_time ? format(new Date(Number(hbData.boot_time) * 1000), "MMM d, HH:mm") : "—"} />
              </div>
            </div>
          )}

          <div className="rounded-lg border border-border/50 p-3 space-y-2">
            <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-primary" />
              Watcher Status <span className="text-muted-foreground font-normal">(last 10 min)</span>
            </p>
            <div className="flex gap-2 flex-wrap">
              <MonitorFlag active={monitoring?.file ?? false} label="File Watcher" icon={HardDrive} />
              <MonitorFlag active={monitoring?.usb ?? false} label="USB Monitor" icon={Usb} />
              <MonitorFlag active={monitoring?.search ?? false} label="Search Tracking" icon={FileSearch} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] text-muted-foreground uppercase tracking-wider">{label}</p>
      <p className="text-xs font-medium text-foreground truncate">{value}</p>
    </div>
  );
}

export default AgentHealthPage;
