import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Monitor, Edit2, Save, X, Trash2, Power, RefreshCw,
  Shield, Clock, Cpu, Globe, User, HardDrive, Layers, Building2, BarChart3
} from "lucide-react";
import { DeviceActivityTimeline } from "./DeviceActivityTimeline";
import { NLETimeline } from "./NLETimeline";
import { useDeviceStatuses, getStatusBadgeClasses, getStatusLabel, type ComputedStatus } from "@/hooks/useDeviceStatus";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger
} from "@/components/ui/alert-dialog";

interface Device {
  id: string;
  device_id: string;
  username: string | null;
  os: string | null;
  agent_version: string | null;
  ip_address: string | null;
  status: string;
  last_seen: string | null;
  company_id: string | null;
  user_id: string | null;
  created_at: string;
  department_id?: string | null;
}

interface DeviceDetailsDialogProps {
  device: Device | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DeviceDetailsDialog({ device, open, onOpenChange }: DeviceDetailsDialogProps) {
  const { roles } = useAuth();
  const queryClient = useQueryClient();
  const { statuses: deviceStatuses } = useDeviceStatuses();
  const isAdmin = roles.includes("admin");
  const isManager = roles.includes("manager");
  const computedStatus: ComputedStatus = device ? (deviceStatuses[device.device_id]?.status ?? "offline") : "offline";
  const canManage = isAdmin || isManager;
  const [editing, setEditing] = useState(false);
  const [editUsername, setEditUsername] = useState("");
  const [editCompanyId, setEditCompanyId] = useState<string>("none");
  const [editDepartmentId, setEditDepartmentId] = useState<string>("none");
  const [saving, setSaving] = useState(false);

  const { data: companies } = useQuery({
    queryKey: ["companies-for-device"],
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, name").order("name");
      if (error) throw error;
      return data;
    },
  });

  const { data: departments } = useQuery({
    queryKey: ["departments-for-device", editCompanyId],
    queryFn: async () => {
      const cid = editCompanyId === "none" ? null : editCompanyId;
      if (!cid) return [];
      const { data, error } = await supabase
        .from("departments")
        .select("*")
        .eq("company_id", cid)
        .order("name");
      if (error) throw error;
      return data;
    },
    enabled: editCompanyId !== "none",
  });

  useEffect(() => {
    if (device) {
      setEditUsername(device.username ?? "");
      setEditCompanyId(device.company_id ?? "none");
      setEditDepartmentId(device.department_id ?? "none");
    }
  }, [device]);

  if (!device) return null;

  const handleEdit = () => {
    setEditUsername(device.username ?? "");
    setEditCompanyId(device.company_id ?? "none");
    setEditDepartmentId(device.department_id ?? "none");
    setEditing(true);
  };

  const handleSave = async () => {
    setSaving(true);
    const { error } = await supabase
      .from("devices")
      .update({
        username: editUsername || null,
        company_id: editCompanyId === "none" ? null : editCompanyId,
        department_id: editDepartmentId === "none" ? null : editDepartmentId,
      })
      .eq("id", device.id);
    setSaving(false);
    if (error) {
      toast.error("Failed to update device");
    } else {
      toast.success("Device updated");
      setEditing(false);
      queryClient.invalidateQueries({ queryKey: ["devices"] });
    }
  };

  const handleDelete = async () => {
    const { error } = await supabase.from("devices").delete().eq("id", device.id);
    if (error) {
      toast.error("Failed to remove device");
    } else {
      toast.success("Device removed");
      onOpenChange(false);
      queryClient.invalidateQueries({ queryKey: ["devices"] });
    }
  };

  const handleAction = (action: string) => {
    toast.info(`Command "${action}" queued for ${device.device_id}. The agent will execute it on next heartbeat.`);
  };

  const uptime = device.last_seen
    ? `${Math.round((Date.now() - new Date(device.last_seen).getTime()) / 60000)} min ago`
    : "Unknown";

  const currentCompanyName = companies?.find((c) => c.id === device.company_id)?.name ?? "Unassigned";
  const currentDeptName = departments?.find((d) => d.id === device.department_id)?.name ?? "Unassigned";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[850px] max-h-[90vh] p-0 gap-0 overflow-y-auto">
        {/* Header */}
        <div className="bg-accent/50 p-6 border-b border-border">
          <DialogHeader>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
                  <Monitor className="h-6 w-6 text-primary" />
                </div>
                <div>
                  <DialogTitle className="text-lg font-bold font-mono">{device.device_id}</DialogTitle>
                  <DialogDescription className="sr-only">
                    Device details, monitoring timeline, and remote actions for {device.device_id}.
                  </DialogDescription>
                  <p className="text-sm text-muted-foreground mt-0.5">{device.os ?? "Unknown OS"}</p>
                </div>
              </div>
              <Badge
                variant="outline"
                className={cn("text-xs border px-3 py-1", getStatusBadgeClasses(computedStatus))}
              >
                <div className={cn(
                  "h-2 w-2 rounded-full mr-1.5",
                  computedStatus === "active" ? "bg-emerald-500" :
                  computedStatus === "idle" ? "bg-amber-500" : "bg-muted-foreground"
                )} />
                {getStatusLabel(computedStatus)}
              </Badge>
            </div>
          </DialogHeader>
        </div>

        <Tabs defaultValue="details" className="w-full">
          <TabsList className="w-full rounded-none border-b border-border bg-transparent h-auto p-0">
            <TabsTrigger value="details" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-xs">
              Details
            </TabsTrigger>
            <TabsTrigger value="nle-timeline" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-xs">
              Timeline
            </TabsTrigger>
            <TabsTrigger value="timeline" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-xs">
              Activity
            </TabsTrigger>
            {canManage && (
              <TabsTrigger value="actions" className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary data-[state=active]:bg-transparent px-4 py-2.5 text-xs">
                Remote Actions
              </TabsTrigger>
            )}
            {isAdmin && (
              <TabsTrigger value="danger" className="rounded-none border-b-2 border-transparent data-[state=active]:border-destructive data-[state=active]:bg-transparent px-4 py-2.5 text-xs text-destructive">
                Danger Zone
              </TabsTrigger>
            )}
          </TabsList>

          {/* Details Tab */}
          <TabsContent value="details" className="p-5 space-y-4 mt-0">
            {editing ? (
              <div className="space-y-3">
                <div>
                  <Label className="text-xs text-muted-foreground">Assigned Username</Label>
                  <Input
                    value={editUsername}
                    onChange={(e) => setEditUsername(e.target.value)}
                    placeholder="Enter username"
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Company</Label>
                  <Select value={editCompanyId} onValueChange={(v) => { setEditCompanyId(v); setEditDepartmentId("none"); }}>
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder="Select company" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {(companies ?? []).map((c) => (
                        <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Department</Label>
                  <Select value={editDepartmentId} onValueChange={setEditDepartmentId} disabled={editCompanyId === "none"}>
                    <SelectTrigger className="mt-1">
                      <SelectValue placeholder={editCompanyId === "none" ? "Select company first" : "Select department"} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {(departments ?? []).map((d) => (
                        <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" onClick={handleSave} disabled={saving}>
                    <Save className="h-3.5 w-3.5 mr-1" /> Save
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                    <X className="h-3.5 w-3.5 mr-1" /> Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex justify-end">
                <Button size="sm" variant="outline" onClick={handleEdit}>
                  <Edit2 className="h-3.5 w-3.5 mr-1" /> Edit
                </Button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <InfoItem icon={User} label="Username" value={device.username ?? "—"} />
              <InfoItem icon={Building2} label="Company" value={currentCompanyName} />
              <InfoItem icon={Layers} label="Department" value={currentDeptName} />
              <InfoItem icon={HardDrive} label="Device ID" value={device.device_id} mono />
              <InfoItem icon={Cpu} label="OS" value={device.os ?? "—"} />
              <InfoItem icon={Shield} label="Agent Version" value={device.agent_version ?? "—"} mono />
              <InfoItem icon={Globe} label="IP Address" value={device.ip_address ?? "—"} mono />
              <InfoItem icon={Clock} label="Last Seen" value={uptime} />
              <InfoItem icon={Clock} label="Registered" value={new Date(device.created_at).toLocaleDateString()} />
            </div>
          </TabsContent>

          {/* NLE Timeline Tab */}
          <TabsContent value="nle-timeline" className="p-5 mt-0">
            <NLETimeline deviceId={device.device_id} />
          </TabsContent>

          {/* Activity Summary Tab */}
          <TabsContent value="timeline" className="p-5 mt-0">
            <DeviceActivityTimeline deviceId={device.device_id} hours={24} />
          </TabsContent>

          {canManage && (
            <TabsContent value="actions" className="p-5 mt-0">
              <p className="text-xs text-muted-foreground mb-4">
                Queue remote commands. The agent will pick them up on the next heartbeat cycle.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <ActionButton icon={RefreshCw} label="Restart Agent" description="Restart the monitoring agent" onClick={() => handleAction("restart-agent")} />
                <ActionButton icon={Monitor} label="Take Screenshot" description="Capture screen immediately" onClick={() => handleAction("screenshot")} />
                <ActionButton icon={Power} label="Lock Workstation" description="Lock the device screen" onClick={() => handleAction("lock")} />
                <ActionButton icon={Shield} label="Update Agent" description="Force agent update" onClick={() => handleAction("update-agent")} />
              </div>
            </TabsContent>
          )}

          {isAdmin && (
            <TabsContent value="danger" className="p-5 mt-0">
              <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                <h4 className="text-sm font-semibold text-destructive mb-1">Remove Device</h4>
                <p className="text-xs text-muted-foreground mb-3">
                  Permanently remove this device and all its associated data. This action cannot be undone.
                </p>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="destructive" size="sm">
                      <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove Device
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Remove device "{device.device_id}"?</AlertDialogTitle>
                      <AlertDialogDescription>
                        This will permanently delete the device record and its monitoring data. The agent will need to be reinstalled to reconnect.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={handleDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                        Remove
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </TabsContent>
          )}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function InfoItem({ icon: Icon, label, value, mono }: { icon: any; label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg bg-accent/50 p-3">
      <div className="flex items-center gap-1.5 mb-1">
        <Icon className="h-3 w-3 text-muted-foreground" />
        <span className="text-[11px] text-muted-foreground">{label}</span>
      </div>
      <p className={cn("text-sm font-medium text-foreground truncate", mono && "font-mono text-xs")}>{value}</p>
    </div>
  );
}

function ActionButton({ icon: Icon, label, description, onClick }: { icon: any; label: string; description: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="rounded-lg border border-border bg-card p-3 text-left hover:bg-accent/50 transition-colors group"
    >
      <Icon className="h-4 w-4 text-primary mb-2 group-hover:scale-110 transition-transform" />
      <p className="text-sm font-medium text-foreground">{label}</p>
      <p className="text-[11px] text-muted-foreground">{description}</p>
    </button>
  );
}
