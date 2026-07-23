import { AppLayout } from "@/components/layout/AppLayout";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Download, Upload, Search, Package, Loader2 } from "lucide-react";
import { useState, useMemo } from "react";

const SoftwareInstallsPage = () => {
  const { profile } = useAuth();
  const [search, setSearch] = useState("");
  const [actionFilter, setActionFilter] = useState<string>("all");
  const [deviceFilter, setDeviceFilter] = useState<string>("all");
  const [timeRange, setTimeRange] = useState<string>("7");

  const cutoffTs = useMemo(
    () => Math.floor(Date.now() / 1000) - parseInt(timeRange) * 86400,
    [timeRange]
  );

  const { data: events, isLoading } = useQuery({
    queryKey: ["software-installs", profile?.company_id, cutoffTs],
    queryFn: async () => {
      if (!profile?.company_id) return [];
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("company_id", profile.company_id)
        .eq("type", "app_install")
        .gte("ts", cutoffTs)
        .order("ts", { ascending: false })
        .limit(500);
      if (error) throw error;
      return data || [];
    },
    enabled: !!profile?.company_id,
  });

  const deviceList = useMemo(() => {
    if (!events) return [];
    const set = new Set<string>();
    events.forEach(e => { if (e.device_id) set.add(e.device_id); });
    return Array.from(set).sort();
  }, [events]);

  const filtered = useMemo(() => {
    if (!events) return [];
    return events.filter((e) => {
      const data = (e.data || {}) as Record<string, unknown>;
      const target = ((data.target as string) || "").toLowerCase();
      const installer = ((data.installer as string) || "").toLowerCase();
      const action = (data.action as string) || "";
      const matchesSearch =
        !search ||
        target.includes(search.toLowerCase()) ||
        installer.includes(search.toLowerCase()) ||
        (e.username || "").toLowerCase().includes(search.toLowerCase()) ||
        (e.device_id || "").toLowerCase().includes(search.toLowerCase());
      const matchesAction = actionFilter === "all" || action === actionFilter;
      const matchesDevice = deviceFilter === "all" || e.device_id === deviceFilter;
      return matchesSearch && matchesAction && matchesDevice;
    });
  }, [events, search, actionFilter, deviceFilter]);

  const stats = useMemo(() => {
    if (!events) return { installs: 0, uninstalls: 0, total: 0 };
    let installs = 0;
    let uninstalls = 0;
    for (const e of events) {
      const data = (e.data || {}) as Record<string, unknown>;
      if ((data.action as string) === "uninstall") uninstalls++;
      else installs++;
    }
    return { installs, uninstalls, total: events.length };
  }, [events]);

  return (
    <AppLayout title="Software Installs" subtitle="Track application installations and removals">
      <div className="space-y-6">
        {/* Stats */}
        <div className="grid grid-cols-3 gap-4">
          <div className="glass-card rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-foreground">{stats.total}</p>
            <p className="text-xs text-muted-foreground">Total Events</p>
          </div>
          <div className="glass-card rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-primary">{stats.installs}</p>
            <p className="text-xs text-muted-foreground">Installations</p>
          </div>
          <div className="glass-card rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-destructive">{stats.uninstalls}</p>
            <p className="text-xs text-muted-foreground">Uninstalls</p>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-48">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search by app name, installer, or user..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={actionFilter} onValueChange={setActionFilter}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Actions</SelectItem>
              <SelectItem value="install">Installs</SelectItem>
              <SelectItem value="uninstall">Uninstalls</SelectItem>
            </SelectContent>
          </Select>
          <Select value={deviceFilter} onValueChange={setDeviceFilter}>
            <SelectTrigger className="w-44">
              <SelectValue placeholder="All Devices" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Devices</SelectItem>
              {deviceList.map(d => (
                <SelectItem key={d} value={d}>{d.length > 20 ? d.slice(0, 20) + "…" : d}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="1">Last 24h</SelectItem>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="14">Last 14 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Table */}
        <div className="glass-card rounded-xl overflow-hidden">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
              <Package className="h-10 w-10 mb-3 opacity-40" />
              <p className="text-sm">No software install events found</p>
              <p className="text-xs mt-1">Install or uninstall an application on a monitored device to see events here</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Action</TableHead>
                  <TableHead>Application</TableHead>
                  <TableHead>Installer</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Device</TableHead>
                  <TableHead>Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((e) => {
                  const data = (e.data || {}) as Record<string, unknown>;
                  const action = (data.action as string) || "install";
                  const isUninstall = action === "uninstall";
                  const target = (data.target as string) || (data.installer as string) || "Unknown";
                  const installer = (data.installer as string) || "";
                  const ts = new Date(e.ts * 1000);

                  return (
                    <TableRow key={e.id}>
                      <TableCell>
                        <Badge
                          variant={isUninstall ? "destructive" : "default"}
                          className="gap-1 text-xs"
                        >
                          {isUninstall ? (
                            <Upload className="h-3 w-3" />
                          ) : (
                            <Download className="h-3 w-3" />
                          )}
                          {isUninstall ? "Uninstall" : "Install"}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-medium text-foreground">
                        {target}
                      </TableCell>
                      <TableCell className="text-muted-foreground text-xs">
                        {installer}
                      </TableCell>
                      <TableCell className="text-sm">
                        {e.username || "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground font-mono">
                        {e.device_id?.slice(0, 12) || "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {ts.toLocaleDateString()}{" "}
                        {ts.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
    </AppLayout>
  );
};

export default SoftwareInstallsPage;
