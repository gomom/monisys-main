import { useState, useMemo } from "react";
import { AppLayout } from "@/components/layout/AppLayout";
import { useAuth } from "@/hooks/useAuth";
import { useDevices } from "@/hooks/useSupabaseData";
import { useDeviceStatuses, getStatusBadgeClasses, getStatusLabel, type ComputedStatus } from "@/hooks/useDeviceStatus";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { DeviceDetailsDialog } from "@/components/devices/DeviceDetailsDialog";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Monitor, Loader2, Search, LayoutGrid, List, Plus, Tag,
  ArrowUpDown, Wifi, WifiOff, Layers, Activity, Clock
} from "lucide-react";

type ViewMode = "grid" | "table";
type StatusFilter = "all" | "online" | "offline";
type SortField = "device_id" | "username" | "last_seen" | "status";

// A manually pre-registered device that the agent hasn't checked into yet has never
// actually been "offline" — it just hasn't connected for the first time.
const isAwaitingCheckIn = (device: any) => device.registration_source === "manual" && !device.last_seen;

const DevicesPage = () => {
  const { user, profile } = useAuth();
  const queryClient = useQueryClient();
  const { data: devices, isLoading } = useDevices();
  const { statuses: deviceStatuses } = useDeviceStatuses();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [deptFilter, setDeptFilter] = useState<string>("all");
  const [sortField, setSortField] = useState<SortField>("last_seen");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [selectedDevice, setSelectedDevice] = useState<any>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [newDeviceId, setNewDeviceId] = useState("");
  const [newDeviceDept, setNewDeviceDept] = useState("");

  const { data: departments } = useQuery({
    queryKey: ["departments-all"],
    queryFn: async () => {
      const { data, error } = await supabase.from("departments").select("*").order("name");
      if (error) throw error;
      return data;
    },
  });

  const addDevice = useMutation({
    mutationFn: async ({ deviceId, departmentId }: { deviceId: string; departmentId: string }) => {
      const { error } = await supabase.from("devices").insert({
        device_id: deviceId,
        company_id: profile?.company_id ?? null,
        department_id: departmentId || null,
        registration_source: "manual",
        registered_by: user?.id ?? null,
        status: "offline",
        // devices.last_seen defaults to now() at the column level — without this
        // explicit override, a device that has never actually checked in would
        // immediately look like it has a fresh last_seen, defeating
        // isAwaitingCheckIn() and showing a misleading "Idle"/"Offline" badge
        // instead of "Awaiting Check-in".
        last_seen: null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["devices"] });
      setAddDeviceOpen(false);
      setNewDeviceId("");
      setNewDeviceDept("");
      toast.success("Device pre-registered — it'll link up automatically once the agent checks in with this Device ID");
    },
    onError: (err: Error) => {
      if (err.message.includes("duplicate key") || err.message.includes("devices_device_id_key")) {
        toast.error("A device with this Device ID already exists");
      } else {
        toast.error(err.message);
      }
    },
  });

  const handleAddDevice = () => {
    const deviceId = newDeviceId.trim();
    if (!deviceId) {
      toast.error("Device ID is required");
      return;
    }
    addDevice.mutate({ deviceId, departmentId: newDeviceDept });
  };

  const deptMap = useMemo(() => {
    const map: Record<string, string> = {};
    (departments ?? []).forEach((d) => { map[d.id] = d.name; });
    return map;
  }, [departments]);

  const filteredDevices = useMemo(() => {
    let list = (devices ?? []) as any[];
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (d) =>
          d.device_id.toLowerCase().includes(q) ||
          (d.username ?? "").toLowerCase().includes(q) ||
          (d.ip_address ?? "").toLowerCase().includes(q) ||
          (d.os ?? "").toLowerCase().includes(q)
      );
    }
    if (statusFilter !== "all") {
      list = list.filter((d) => {
        const cs = deviceStatuses[d.device_id]?.status ?? "offline";
        if (statusFilter === "online") return cs === "active" || cs === "idle";
        return cs === "offline";
      });
    }
    if (deptFilter !== "all") {
      if (deptFilter === "unassigned") {
        list = list.filter((d) => !d.department_id);
      } else {
        list = list.filter((d) => d.department_id === deptFilter);
      }
    }
    list = [...list].sort((a, b) => {
      if (sortField === "last_seen") {
        return new Date(b.last_seen ?? 0).getTime() - new Date(a.last_seen ?? 0).getTime();
      }
      if (sortField === "status") {
        return a.status === "online" ? -1 : 1;
      }
      const aVal = (a[sortField] ?? "").toLowerCase();
      const bVal = (b[sortField] ?? "").toLowerCase();
      return aVal.localeCompare(bVal);
    });
    return list;
  }, [devices, search, statusFilter, deptFilter, sortField, deviceStatuses]);

  // Use computed statuses for counts
  const activeCount = Object.values(deviceStatuses).filter((s) => s.status === "active").length;
  const idleCount = Object.values(deviceStatuses).filter((s) => s.status === "idle").length;
  const offlineCount = Object.values(deviceStatuses).filter((s) => s.status === "offline").length;

  const openDevice = (device: any) => {
    setSelectedDevice(device);
    setDetailsOpen(true);
  };

  return (
    <AppLayout title="Devices" subtitle="Connected device inventory">
      {/* Stats bar */}
      <div className="flex flex-wrap gap-3 mb-5">
        <div className="glass-card rounded-lg px-4 py-2.5 flex items-center gap-2">
          <Monitor className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold text-foreground">{(devices ?? []).length}</span>
          <span className="text-xs text-muted-foreground">Total</span>
        </div>
        <div className="glass-card rounded-lg px-4 py-2.5 flex items-center gap-2">
          <Activity className="h-4 w-4 text-emerald-500" />
          <span className="text-sm font-semibold text-foreground">{activeCount}</span>
          <span className="text-xs text-muted-foreground">Active</span>
        </div>
        <div className="glass-card rounded-lg px-4 py-2.5 flex items-center gap-2">
          <Clock className="h-4 w-4 text-amber-500" />
          <span className="text-sm font-semibold text-foreground">{idleCount}</span>
          <span className="text-xs text-muted-foreground">Idle</span>
        </div>
        <div className="glass-card rounded-lg px-4 py-2.5 flex items-center gap-2">
          <WifiOff className="h-4 w-4 text-muted-foreground" />
          <span className="text-sm font-semibold text-foreground">{offlineCount}</span>
          <span className="text-xs text-muted-foreground">Offline</span>
        </div>
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-3 mb-5">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search devices..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
          <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="online">Online</SelectItem>
            <SelectItem value="offline">Offline</SelectItem>
          </SelectContent>
        </Select>
        <Select value={deptFilter} onValueChange={setDeptFilter}>
          <SelectTrigger className="w-[160px]">
            <Layers className="h-3.5 w-3.5 mr-1.5" />
            <SelectValue placeholder="Department" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Departments</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {(departments ?? []).map((d) => (
              <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sortField} onValueChange={(v) => setSortField(v as SortField)}>
          <SelectTrigger className="w-[140px]">
            <ArrowUpDown className="h-3.5 w-3.5 mr-1.5" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="last_seen">Last Seen</SelectItem>
            <SelectItem value="device_id">Device ID</SelectItem>
            <SelectItem value="username">Username</SelectItem>
            <SelectItem value="status">Status</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex border border-border rounded-md overflow-hidden">
          <Button variant={viewMode === "grid" ? "secondary" : "ghost"} size="icon" className="h-9 w-9 rounded-none" onClick={() => setViewMode("grid")}>
            <LayoutGrid className="h-4 w-4" />
          </Button>
          <Button variant={viewMode === "table" ? "secondary" : "ghost"} size="icon" className="h-9 w-9 rounded-none" onClick={() => setViewMode("table")}>
            <List className="h-4 w-4" />
          </Button>
        </div>
        <Button size="sm" className="gap-1.5 ml-auto" onClick={() => setAddDeviceOpen(true)}>
          <Plus className="h-3.5 w-3.5" /> Add Device
        </Button>
      </div>

      {/* Content */}
      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : filteredDevices.length === 0 ? (
        <div className="glass-card rounded-xl p-12 text-center">
          <Monitor className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">
            {(devices ?? []).length === 0
              ? "No devices connected yet. Install the desktop agent to start monitoring."
              : "No devices match your search criteria."}
          </p>
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredDevices.map((device: any) => (
            <button
              key={device.id}
              onClick={() => openDevice(device)}
              className="glass-card rounded-xl p-5 hover:shadow-md hover:border-primary/20 transition-all text-left group"
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent group-hover:bg-primary/10 transition-colors">
                    <Monitor className="h-5 w-5 text-foreground group-hover:text-primary transition-colors" />
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-sm font-semibold text-foreground font-mono">{device.device_id}</p>
                      {device.registration_source === "manual" && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Tag className="h-3 w-3 text-primary shrink-0" />
                          </TooltipTrigger>
                          <TooltipContent side="top" className="text-xs">Pre-registered by an admin</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">{device.username ?? "—"}</p>
                  </div>
                </div>
                <TooltipProvider>
                  {isAwaitingCheckIn(device) ? (
                    <Badge variant="outline" className="text-xs border bg-muted text-muted-foreground border-border">
                      <span className="inline-block h-1.5 w-1.5 rounded-full mr-1.5 bg-muted-foreground" />
                      Awaiting Check-in
                    </Badge>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Badge
                          variant="outline"
                          className={cn("text-xs border", getStatusBadgeClasses((deviceStatuses[device.device_id]?.status ?? "offline") as ComputedStatus))}
                        >
                          <span className={cn("inline-block h-1.5 w-1.5 rounded-full mr-1.5",
                            (deviceStatuses[device.device_id]?.status ?? "offline") === "active" ? "bg-emerald-500" :
                            (deviceStatuses[device.device_id]?.status ?? "offline") === "idle" ? "bg-amber-500" : "bg-muted-foreground"
                          )} />
                          {getStatusLabel((deviceStatuses[device.device_id]?.status ?? "offline") as ComputedStatus)}
                        </Badge>
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs space-y-1">
                        <p><strong>Last App:</strong> {deviceStatuses[device.device_id]?.last_app || "—"}</p>
                        <p><strong>Last Activity:</strong> {deviceStatuses[device.device_id]?.last_activity ? new Date(deviceStatuses[device.device_id].last_activity!).toLocaleTimeString() : "—"}</p>
                        <p><strong>Last Seen:</strong> {deviceStatuses[device.device_id]?.last_seen ? new Date(deviceStatuses[device.device_id].last_seen!).toLocaleTimeString() : "—"}</p>
                      </TooltipContent>
                    </Tooltip>
                  )}
                </TooltipProvider>
              </div>
              <div className="mt-4 space-y-2">
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Department</span>
                  <span className="text-foreground font-medium">{device.department_id ? (deptMap[device.department_id] ?? "—") : "Unassigned"}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">OS</span>
                  <span className="text-foreground font-medium">{device.os ?? "—"}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Agent</span>
                  <span className="text-foreground font-mono">{device.agent_version ?? "—"}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">IP</span>
                  <span className="text-foreground font-mono">{device.ip_address ?? "—"}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Last Seen</span>
                  <span className="text-foreground">
                    {device.last_seen ? new Date(device.last_seen).toLocaleString() : "—"}
                  </span>
                </div>
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="glass-card rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-accent/30">
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Device</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground">User</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground hidden md:table-cell">Department</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground hidden md:table-cell">OS</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground hidden lg:table-cell">IP</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground">Status</th>
                  <th className="text-left p-3 text-xs font-semibold text-muted-foreground hidden md:table-cell">Last Seen</th>
                </tr>
              </thead>
              <tbody>
                {filteredDevices.map((device: any) => (
                  <tr
                    key={device.id}
                    onClick={() => openDevice(device)}
                    className="border-b border-border/50 hover:bg-accent/30 cursor-pointer transition-colors"
                  >
                    <td className="p-3 font-mono text-xs font-medium text-foreground">
                      <div className="flex items-center gap-1.5">
                        {device.device_id}
                        {device.registration_source === "manual" && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Tag className="h-3 w-3 text-primary shrink-0" />
                            </TooltipTrigger>
                            <TooltipContent side="top" className="text-xs">Pre-registered by an admin</TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </td>
                    <td className="p-3 text-foreground">{device.username ?? "—"}</td>
                    <td className="p-3 text-muted-foreground hidden md:table-cell">{device.department_id ? (deptMap[device.department_id] ?? "—") : "—"}</td>
                    <td className="p-3 text-muted-foreground hidden md:table-cell">{device.os ?? "—"}</td>
                    <td className="p-3 font-mono text-xs text-muted-foreground hidden lg:table-cell">{device.ip_address ?? "—"}</td>
                    <td className="p-3">
                      {isAwaitingCheckIn(device) ? (
                        <Badge variant="outline" className="text-xs border bg-muted text-muted-foreground border-border">
                          <span className="inline-block h-1.5 w-1.5 rounded-full mr-1.5 bg-muted-foreground" />
                          Awaiting Check-in
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className={cn("text-xs border", getStatusBadgeClasses((deviceStatuses[device.device_id]?.status ?? "offline") as ComputedStatus))}
                        >
                          <span className={cn("inline-block h-1.5 w-1.5 rounded-full mr-1.5",
                            (deviceStatuses[device.device_id]?.status ?? "offline") === "active" ? "bg-emerald-500" :
                            (deviceStatuses[device.device_id]?.status ?? "offline") === "idle" ? "bg-amber-500" : "bg-muted-foreground"
                          )} />
                          {getStatusLabel((deviceStatuses[device.device_id]?.status ?? "offline") as ComputedStatus)}
                        </Badge>
                      )}
                    </td>
                    <td className="p-3 text-xs text-muted-foreground hidden md:table-cell">
                      {device.last_seen ? new Date(device.last_seen).toLocaleString() : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <DeviceDetailsDialog
        device={selectedDevice}
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
      />

      <Dialog open={addDeviceOpen} onOpenChange={setAddDeviceOpen}>
        <DialogContent className="sm:max-w-[440px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Plus className="h-4 w-4 text-primary" /> Add Device
            </DialogTitle>
            <DialogDescription>
              Pre-register a device before its agent ever checks in. Once the agent on that
              machine sends its first event with this exact Device ID, it links up automatically.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div>
              <Label className="text-xs">Device ID *</Label>
              <Input
                placeholder="e.g. win-a1b2c3d4e5f6"
                value={newDeviceId}
                onChange={(e) => setNewDeviceId(e.target.value)}
                className="mt-1 h-8 text-xs font-mono"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Must exactly match the <code className="bg-accent px-1 py-0.5 rounded">device_id</code> set in that machine's <code className="bg-accent px-1 py-0.5 rounded">config.json</code>.
              </p>
            </div>
            <div>
              <Label className="text-xs">Department <span className="text-muted-foreground">(optional)</span></Label>
              <Select value={newDeviceDept || "none"} onValueChange={(v) => setNewDeviceDept(v === "none" ? "" : v)}>
                <SelectTrigger className="mt-1 h-8 text-xs"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {(departments ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddDeviceOpen(false)} disabled={addDevice.isPending}>Cancel</Button>
            <Button onClick={handleAddDevice} disabled={addDevice.isPending || !newDeviceId.trim()}>
              {addDevice.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Plus className="h-3.5 w-3.5 mr-1" />}
              Add Device
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
};

export default DevicesPage;
