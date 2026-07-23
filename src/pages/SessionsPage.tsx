import { AppLayout } from "@/components/layout/AppLayout";
import { supabase } from "@/integrations/supabase/client";
import { resolveScreenshotUrl } from "@/lib/runtime-config";
import { useAuth } from "@/hooks/useAuth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, useMemo } from "react";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Loader2, Search, Monitor, Clock, Activity, Trash2, XCircle,
  ChevronLeft, ChevronRight, Camera, Download, User, Maximize2, Globe,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  useDeviceStatuses,
  getStatusBadgeClasses,
  getStatusLabel,
  type ComputedStatus,
} from "@/hooks/useDeviceStatus";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";

interface Session {
  id: string;
  user_id: string | null;
  device_id: string;
  company_id: string | null;
  username: string | null;
  email: string | null;
  device_name: string | null;
  ip_address: string | null;
  login_time: string;
  logout_time: string | null;
  last_activity: string | null;
  idle_time_seconds: number | null;
  status: string;
  created_at: string;
}

function useSessions(statusFilter: string) {
  return useQuery({
    queryKey: ["sessions", statusFilter],
    queryFn: async () => {
      // Mark stale active sessions as idle (informational only, no termination)
      await supabase.rpc("cleanup_stale_sessions" as any);

      let q = supabase
        .from("sessions")
        .select("*")
        .order("login_time", { ascending: false })
        .limit(500);
      if (statusFilter && statusFilter !== "all") {
        q = q.eq("status", statusFilter);
      }
      const { data, error } = await q;
      if (error) throw error;

      // Deduplicate: keep only the latest session per user (by username + device_id)
      const sessions = data as Session[];
      const latestMap = new Map<string, Session>();
      for (const s of sessions) {
        const key = s.username ?? s.device_id;
        if (!latestMap.has(key)) {
          latestMap.set(key, s);
        }
      }
      return Array.from(latestMap.values());
    },
  });
}

function useSessionEvents(deviceId: string | null, loginTime: string | null, logoutTime: string | null) {
  return useQuery({
    queryKey: ["session-events", deviceId, loginTime],
    enabled: !!deviceId && !!loginTime,
    queryFn: async () => {
      const loginTs = Math.floor(new Date(loginTime!).getTime() / 1000);
      const logoutTs = logoutTime
        ? Math.floor(new Date(logoutTime).getTime() / 1000)
        : Math.floor(Date.now() / 1000);
      const { data, error } = await supabase
        .from("events")
        .select("*")
        .eq("device_id", deviceId!)
        .gte("ts", loginTs)
        .lte("ts", logoutTs)
        .order("ts", { ascending: true })
        .limit(100);
      if (error) throw error;
      return data;
    },
  });
}

function useSessionScreenshots(deviceId: string | null, loginTime: string | null, logoutTime: string | null) {
  return useQuery({
    queryKey: ["session-screenshots", deviceId, loginTime],
    enabled: !!deviceId && !!loginTime,
    queryFn: async () => {
      const loginTs = Math.floor(new Date(loginTime!).getTime() / 1000);
      const logoutTs = logoutTime
        ? Math.floor(new Date(logoutTime).getTime() / 1000)
        : Math.floor(Date.now() / 1000);
      const { data, error } = await supabase
        .from("screenshots")
        .select("*")
        .eq("device_id", deviceId!)
        .gte("ts", loginTs)
        .lte("ts", logoutTs)
        .order("ts", { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

function useSessionHistory(username: string | null) {
  return useQuery({
    queryKey: ["session-history", username],
    enabled: !!username,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("sessions")
        .select("*")
        .eq("username", username!)
        .order("login_time", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data as Session[]).filter((s) => {
        if (s.status === "logged_out") {
          const dur = getSessionDuration(s);
          if (dur <= 2) return false;
        }
        return true;
      });
    },
  });
}
function useDeviceInfo(deviceId: string | null) {
  return useQuery({
    queryKey: ["device-info", deviceId],
    enabled: !!deviceId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("devices")
        .select("*")
        .eq("device_id", deviceId!)
        .single();
      if (error) throw error;
      return data;
    },
  });
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s}s`;
}

function getEffectiveEndTime(s: { logout_time: string | null; last_activity: string | null; status: string }): string | null {
  if (s.logout_time) return s.logout_time;
  if (s.status !== "active" && s.last_activity) return s.last_activity;
  return null;
}

function getSessionDuration(s: Session): number {
  const start = new Date(s.login_time).getTime();
  const endStr = getEffectiveEndTime(s);
  const end = endStr ? new Date(endStr).getTime() : Date.now();
  return Math.floor((end - start) / 1000);
}

function sessionStatusBadge(status: string) {
  const map: Record<string, { variant: "default" | "secondary" | "outline" | "destructive"; className: string }> = {
    active: { variant: "default", className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" },
    idle: { variant: "secondary", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/20" },
    logged_out: { variant: "outline", className: "bg-muted text-muted-foreground border-border" },
  };
  const cfg = map[status] || map.logged_out;
  return <Badge variant={cfg.variant} className={cfg.className}>{status === "logged_out" ? "Logged Out" : status.charAt(0).toUpperCase() + status.slice(1)}</Badge>;
}

function computedStatusBadge(status: ComputedStatus) {
  return (
    <Badge variant="outline" className={cn("text-xs border", getStatusBadgeClasses(status))}>
      <span className={cn("inline-block h-1.5 w-1.5 rounded-full mr-1.5",
        status === "active" ? "bg-emerald-500" : status === "idle" ? "bg-amber-500" : "bg-muted-foreground"
      )} />
      {getStatusLabel(status)}
    </Badge>
  );
}

const PAGE_SIZE = 15;

// ──── Session Detail Modal ────
function SessionDetailModal({
  session,
  open,
  onClose,
  isAdmin,
  onSelectSession,
}: {
  session: Session | null;
  open: boolean;
  onClose: () => void;
  isAdmin: boolean;
  onSelectSession: (s: Session) => void;
}) {
  const qc = useQueryClient();
  const { data: events, isLoading: eventsLoading } = useSessionEvents(
    session?.device_id ?? null, session?.login_time ?? null, session?.logout_time ?? null
  );
  const { data: screenshots } = useSessionScreenshots(
    session?.device_id ?? null, session?.login_time ?? null, session?.logout_time ?? null
  );
  const { data: device } = useDeviceInfo(session?.device_id ?? null);
  const { data: history, isLoading: historyLoading } = useSessionHistory(session?.username ?? null);
  const [deleteScreenshotId, setDeleteScreenshotId] = useState<string | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const deleteScreenshot = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("screenshots").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Screenshot deleted");
      qc.invalidateQueries({ queryKey: ["session-screenshots"] });
      qc.invalidateQueries({ queryKey: ["screenshots"] });
      setDeleteScreenshotId(null);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const terminateSession = useMutation({
    mutationFn: async () => {
      if (!session) return;
      const { error } = await supabase
        .from("sessions")
        .update({ status: "logged_out", logout_time: new Date().toISOString() })
        .eq("id", session.id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Session terminated");
      qc.invalidateQueries({ queryKey: ["sessions"] });
      onClose();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Compute idle periods from idle_start/idle_end events
  const idlePeriods = useMemo(() => {
    if (!events) return [];
    const periods: { start: number; end: number; duration: number }[] = [];
    let currentIdleStart: number | null = null;

    for (const evt of events) {
      if (evt.type === "idle_start") {
        currentIdleStart = evt.ts;
      } else if (evt.type === "idle_end" && currentIdleStart !== null) {
        const duration = evt.ts - currentIdleStart;
        periods.push({ start: currentIdleStart, end: evt.ts, duration });
        currentIdleStart = null;
      }
    }
    if (currentIdleStart !== null) {
      const now = Math.floor(Date.now() / 1000);
      periods.push({ start: currentIdleStart, end: now, duration: now - currentIdleStart });
    }
    return periods;
  }, [events]);

  if (!session) return null;

  const totalDuration = getSessionDuration(session);
  const computedIdleSeconds = idlePeriods.reduce((sum, p) => sum + p.duration, 0);
  const idleSeconds = computedIdleSeconds > 0 ? computedIdleSeconds : (session.idle_time_seconds ?? 0);
  const activeSeconds = Math.max(0, totalDuration - idleSeconds);
  const activePercent = totalDuration > 0 ? (activeSeconds / totalDuration) * 100 : 0;

  return (
    <>
      <Dialog open={open} onOpenChange={() => onClose()}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <User className="h-5 w-5" />
              Session Details — {session.username ?? "Unknown"}
            </DialogTitle>
            <DialogDescription>
              {session.device_id} · {new Date(session.login_time).toLocaleString()}
            </DialogDescription>
          </DialogHeader>

          <Tabs defaultValue="overview" className="mt-2">
            <TabsList className="grid w-full grid-cols-5">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
              <TabsTrigger value="timeline">Timeline</TabsTrigger>
              <TabsTrigger value="activity">Activity</TabsTrigger>
              <TabsTrigger value="screenshots">Screenshots</TabsTrigger>
            </TabsList>

            {/* Overview */}
            <TabsContent value="overview" className="space-y-4 pt-2">
              <div className="grid grid-cols-2 gap-4">
                <InfoRow label="User" value={session.username ?? "—"} />
                <InfoRow label="Email" value={session.email ?? "—"} />
                <InfoRow label="Device" value={session.device_name ?? session.device_id} />
                <InfoRow label="IP" value={session.ip_address ?? "—"} />
                <InfoRow label="OS" value={device?.os ?? "—"} />
                <InfoRow label="Agent" value={device?.agent_version ?? "—"} />
                <InfoRow label="Status" value={sessionStatusBadge(session.status)} />
                <InfoRow label="Login" value={new Date(session.login_time).toLocaleString()} />
                <InfoRow label="Logout" value={(() => { const t = getEffectiveEndTime(session); return t ? new Date(t).toLocaleString() : "—"; })()} />
                <InfoRow label="Last Activity" value={session.last_activity ? new Date(session.last_activity).toLocaleString() : "—"} />
              </div>

              {/* Duration breakdown */}
              <div className="rounded-lg border border-border p-4 space-y-3">
                <h4 className="text-sm font-medium text-foreground">Duration Breakdown</h4>
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="rounded-md bg-muted p-3">
                    <p className="text-lg font-bold text-foreground">{formatDuration(totalDuration)}</p>
                    <p className="text-xs text-muted-foreground">Total</p>
                  </div>
                  <div className="rounded-md bg-emerald-500/10 p-3">
                    <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{formatDuration(activeSeconds)}</p>
                    <p className="text-xs text-muted-foreground">Active</p>
                  </div>
                  <div className="rounded-md bg-amber-500/10 p-3">
                    <p className="text-lg font-bold text-amber-600 dark:text-amber-400">{formatDuration(idleSeconds)}</p>
                    <p className="text-xs text-muted-foreground">Idle</p>
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs text-muted-foreground">
                    <span>Active {Math.round(activePercent)}%</span>
                    <span>Idle {Math.round(100 - activePercent)}%</span>
                  </div>
                  <div className="h-3 w-full rounded-full bg-amber-500/20 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-500 transition-all"
                      style={{ width: `${activePercent}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Idle Periods Breakdown */}
              {idlePeriods.length > 0 && (
                <div className="rounded-lg border border-border p-4 space-y-3">
                  <h4 className="text-sm font-medium text-foreground flex items-center gap-2">
                    <Clock className="h-4 w-4 text-muted-foreground" />
                    Idle Periods ({idlePeriods.length})
                  </h4>
                  <div className="max-h-[200px] overflow-y-auto space-y-2">
                    {idlePeriods.map((period, idx) => (
                      <div key={idx} className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-sm">
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-mono text-muted-foreground w-6">#{idx + 1}</span>
                          <div>
                            <span className="text-foreground">{new Date(period.start * 1000).toLocaleTimeString()}</span>
                            <span className="text-muted-foreground mx-1.5">→</span>
                            <span className="text-foreground">{new Date(period.end * 1000).toLocaleTimeString()}</span>
                          </div>
                        </div>
                        <Badge variant="outline" className="bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20 text-xs">
                          {formatDuration(period.duration)}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {idlePeriods.length === 0 && (
                <div className="rounded-lg border border-border p-4">
                  <p className="text-xs text-muted-foreground text-center">No idle periods detected for this session. Idle data will appear once the agent reports idle_start/idle_end events.</p>
                </div>
              )}

              {isAdmin && session.status === "active" && (
                <Button variant="destructive" size="sm" onClick={() => terminateSession.mutate()} disabled={terminateSession.isPending}>
                  <XCircle className="h-4 w-4 mr-1" /> Terminate Session
                </Button>
              )}
            </TabsContent>

            {/* Timeline */}
            <TabsContent value="timeline" className="pt-2">
              <div className="relative border-l-2 border-border pl-6 space-y-4 max-h-[50vh] overflow-y-auto">
                <TimelineItem time={session.login_time} label="Session started" color="bg-emerald-500" />
                {(events ?? []).slice(0, 50).map((evt) => (
                  <TimelineItem
                    key={evt.id}
                    time={new Date(evt.ts * 1000).toISOString()}
                    label={`${evt.type}: ${eventSummary(evt)}`}
                    color={evt.type === "idle" ? "bg-amber-500" : "bg-primary"}
                  />
                ))}
                {getEffectiveEndTime(session) && (
                  <TimelineItem time={getEffectiveEndTime(session)!} label="Session ended" color="bg-muted-foreground" />
                )}
              </div>
            </TabsContent>

            {/* Activity Logs */}
            <TabsContent value="activity" className="pt-2">
              {eventsLoading ? (
                <div className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
              ) : (events ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No activity events for this session.</p>
              ) : (
                <div className="max-h-[50vh] overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Time</TableHead>
                        <TableHead>Type</TableHead>
                        <TableHead>Details</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(events ?? []).map((evt) => (
                        <TableRow key={evt.id}>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {new Date(evt.ts * 1000).toLocaleTimeString()}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-xs">{evt.type}</Badge>
                          </TableCell>
                          <TableCell className="text-xs max-w-[300px] truncate">
                            {eventSummary(evt as { type: string; data: unknown })}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>

            {/* Screenshots */}
            <TabsContent value="screenshots" className="pt-2">
              {(screenshots ?? []).length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No screenshots for this session.</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-[50vh] overflow-y-auto">
                  {(screenshots ?? []).map((ss, idx) => (
                    <div key={ss.id} className="relative group rounded-lg overflow-hidden border border-border">
                      <div
                        className="aspect-video bg-accent cursor-pointer"
                        onClick={() => setLightboxIdx(idx)}
                      >
                        <img
                          src={resolveScreenshotUrl(ss.image_url)!}
                          alt="Screenshot"
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                        <div className="absolute inset-0 bg-foreground/0 group-hover:bg-foreground/10 transition-colors flex items-center justify-center">
                          <Maximize2 className="h-5 w-5 text-foreground/0 group-hover:text-foreground/70 transition-colors" />
                        </div>
                      </div>
                      <div className="p-2 flex items-center justify-between">
                        <span className="text-[11px] text-muted-foreground">
                          {new Date(ss.ts * 1000).toLocaleTimeString()}
                        </span>
                        {isAdmin && (
                          <button
                            onClick={() => setDeleteScreenshotId(ss.id)}
                            className="text-destructive/60 hover:text-destructive transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Screenshot lightbox inside modal */}
              {lightboxIdx !== null && screenshots && screenshots[lightboxIdx] && (
                <div className="fixed inset-0 z-[60] bg-background/95 backdrop-blur flex items-center justify-center">
                  <button
                    className="absolute top-4 right-4 rounded-md p-2 hover:bg-accent text-muted-foreground hover:text-foreground"
                    onClick={() => setLightboxIdx(null)}
                  >
                    <XCircle className="h-6 w-6" />
                  </button>
                  {lightboxIdx > 0 && (
                    <button
                      className="absolute left-4 rounded-full p-2 bg-background/80 border border-border hover:bg-accent"
                      onClick={() => setLightboxIdx(lightboxIdx - 1)}
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                  )}
                  <img
                    src={resolveScreenshotUrl(screenshots[lightboxIdx].image_url)!}
                    alt="Screenshot"
                    className="max-w-[90vw] max-h-[85vh] object-contain rounded-lg"
                  />
                  {lightboxIdx < screenshots.length - 1 && (
                    <button
                      className="absolute right-4 rounded-full p-2 bg-background/80 border border-border hover:bg-accent"
                      onClick={() => setLightboxIdx(lightboxIdx + 1)}
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  )}
                  <div className="absolute bottom-4 text-xs text-muted-foreground">
                    {lightboxIdx + 1} / {screenshots.length} · {new Date(screenshots[lightboxIdx].ts * 1000).toLocaleString()}
                  </div>
                </div>
              )}
            </TabsContent>

            {/* History */}
            <TabsContent value="history" className="pt-2">
              {historyLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
              ) : !history || history.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No session history found.</p>
              ) : (
                <div className="space-y-2 max-h-[400px] overflow-y-auto">
                  {history.map((h) => {
                    const dur = getSessionDuration(h);
                    const isCurrent = h.id === session.id;
                    return (
                      <div
                        key={h.id}
                        className={cn(
                          "flex items-center justify-between rounded-lg border px-4 py-3 text-sm transition-colors",
                          isCurrent
                            ? "border-primary bg-primary/5"
                            : "border-border hover:bg-accent/50 cursor-pointer"
                        )}
                        onClick={() => { if (!isCurrent) onSelectSession(h); }}
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-foreground">
                              {new Date(h.login_time).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}
                            </span>
                            {isCurrent && <Badge variant="outline" className="text-[10px] px-1.5 py-0">Current</Badge>}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {new Date(h.login_time).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
                            {" → "}
                            {(() => { const t = getEffectiveEndTime(h); return t ? new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "ongoing"; })()}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-mono text-muted-foreground">{formatDuration(dur)}</span>
                          {sessionStatusBadge(h.status)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </DialogContent>
      </Dialog>

      {/* Delete Screenshot Confirm */}
      <AlertDialog open={!!deleteScreenshotId} onOpenChange={() => setDeleteScreenshotId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Screenshot?</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete this screenshot? This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => deleteScreenshotId && deleteScreenshot.mutate(deleteScreenshotId)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="text-sm font-medium text-foreground mt-0.5">{typeof value === "string" ? value : value}</div>
    </div>
  );
}

function TimelineItem({ time, label, color }: { time: string; label: string; color: string }) {
  return (
    <div className="relative">
      <div className={cn("absolute -left-[25px] top-1 h-3 w-3 rounded-full border-2 border-background", color)} />
      <p className="text-xs text-muted-foreground">{new Date(time).toLocaleTimeString()}</p>
      <p className="text-sm text-foreground">{label}</p>
    </div>
  );
}

function eventSummary(evt: { type: string; data: unknown }): string {
  const d = (typeof evt.data === "object" && evt.data !== null ? evt.data : {}) as Record<string, unknown>;
  switch (evt.type) {
    case "app_usage": return String(d.app_name || d.name || d.app || d.title || "App");
    case "file": return `${d.action || "change"}: ${d.path || d.file || "file"}`;
    case "web_activity": return String(d.url || d.title || "Web");
    case "screenshot": return "Screen captured";
    case "idle": return `Idle for ${d.duration || "?"}s`;
    default: return JSON.stringify(d).slice(0, 80);
  }
}

// ──── Main Page ────
const SessionsPage = () => {
  const { roles } = useAuth();
  const isAdmin = roles.includes("admin");
  const isManager = roles.includes("manager");

  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [selectedSession, setSelectedSession] = useState<Session | null>(null);
  const [sortBy, setSortBy] = useState<"login_time" | "duration" | "last_activity">("login_time");
  const [showDeleteDupes, setShowDeleteDupes] = useState(false);

  const { data: sessions, isLoading } = useSessions(statusFilter);
  const { statuses: deviceStatuses } = useDeviceStatuses();
  const qc = useQueryClient();

  // Count 0-second duplicate sessions
  const zeroSecSessions = useMemo(() => {
    return (sessions ?? []).filter((s) => {
      if (s.status !== "logged_out") return false;
      const dur = getSessionDuration(s);
      return dur <= 2; // 2 seconds or less counts as a dupe
    });
  }, [sessions]);

  const bulkDeleteDupes = useMutation({
    mutationFn: async () => {
      const ids = zeroSecSessions.map((s) => s.id);
      // Delete in batches of 50
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50);
        const { error } = await supabase.from("sessions").delete().in("id", batch);
        if (error) throw error;
      }
    },
    onSuccess: () => {
      toast.success(`Deleted ${zeroSecSessions.length} duplicate sessions`);
      qc.invalidateQueries({ queryKey: ["sessions"] });
      setShowDeleteDupes(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const [terminatingId, setTerminatingId] = useState<string | null>(null);
  const terminateSession = useMutation({
    mutationFn: async (sessionId: string) => {
      setTerminatingId(sessionId);
      const { error } = await supabase
        .from("sessions")
        .update({ status: "logged_out", logout_time: new Date().toISOString() })
        .eq("id", sessionId);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Session terminated");
      qc.invalidateQueries({ queryKey: ["sessions"] });
      setTerminatingId(null);
    },
    onError: (e: Error) => { toast.error(e.message); setTerminatingId(null); },
  });

  const filtered = useMemo(() => {
    let list = sessions ?? [];
    // Filter out 0-second duplicate sessions (logged_out with ≤2s duration)
    list = list.filter((s) => {
      if (s.status === "logged_out") {
        const dur = getSessionDuration(s);
        if (dur <= 2) return false;
      }
      return true;
    });
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (s) =>
          (s.username?.toLowerCase().includes(q)) ||
          (s.email?.toLowerCase().includes(q)) ||
          (s.device_id.toLowerCase().includes(q)) ||
          (s.device_name?.toLowerCase().includes(q))
      );
    }
    // Sort
    list = [...list].sort((a, b) => {
      if (sortBy === "duration") return getSessionDuration(b) - getSessionDuration(a);
      if (sortBy === "last_activity") {
        return new Date(b.last_activity ?? 0).getTime() - new Date(a.last_activity ?? 0).getTime();
      }
      return new Date(b.login_time).getTime() - new Date(a.login_time).getTime();
    });
    return list;
  }, [sessions, search, sortBy]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const paged = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const exportCSV = () => {
    const headers = ["Username", "Email", "Device", "IP", "Login", "Logout", "Duration", "Idle", "Status"];
    const rows = filtered.map((s) => [
      s.username ?? "", s.email ?? "", s.device_id, s.ip_address ?? "",
      new Date(s.login_time).toISOString(),
      (() => { const t = getEffectiveEndTime(s); return t ? new Date(t).toISOString() : ""; })(),
      formatDuration(getSessionDuration(s)),
      formatDuration(s.idle_time_seconds ?? 0),
      s.status,
    ]);
    const csv = [headers, ...rows].map((r) => r.map((c) => `"${c}"`).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sessions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Sessions exported");
  };

  // Stat cards
  const stats = useMemo(() => {
    const all = sessions ?? [];
    return {
      total: all.length,
      active: all.filter((s) => s.status === "active").length,
      idle: all.filter((s) => s.status === "idle").length,
      loggedOut: all.filter((s) => s.status === "logged_out").length,
    };
  }, [sessions]);

  // Compute live device status counts
  const liveStatusCounts = useMemo(() => {
    const counts = { active: 0, idle: 0, offline: 0 };
    Object.values(deviceStatuses).forEach((ds) => { counts[ds.status]++; });
    return counts;
  }, [deviceStatuses]);

  return (
    <AppLayout title="Sessions" subtitle="User session monitoring & device activity">
      {/* Status Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <StatMini label="Total Sessions" value={stats.total} icon={<Activity className="h-4 w-4" />} />
        <StatMini label="Active Devices" value={liveStatusCounts.active} icon={<Monitor className="h-4 w-4" />} className="text-emerald-600 dark:text-emerald-400" />
        <StatMini label="Idle Devices" value={liveStatusCounts.idle} icon={<Clock className="h-4 w-4" />} className="text-amber-600 dark:text-amber-400" />
        <StatMini label="Offline Devices" value={liveStatusCounts.offline} icon={<XCircle className="h-4 w-4" />} className="text-muted-foreground" />
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-4">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search user, email, or device…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            className="pl-9"
          />
        </div>
        <Select value={statusFilter} onValueChange={(v) => { setStatusFilter(v); setPage(0); }}>
          <SelectTrigger className="w-[140px]">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="idle">Idle</SelectItem>
            <SelectItem value="logged_out">Logged Out</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
          <SelectTrigger className="w-[150px]">
            <SelectValue placeholder="Sort by" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="login_time">Login Time</SelectItem>
            <SelectItem value="duration">Duration</SelectItem>
            <SelectItem value="last_activity">Last Activity</SelectItem>
          </SelectContent>
        </Select>
        {isAdmin && zeroSecSessions.length > 0 && (
          <Button variant="destructive" size="sm" onClick={() => setShowDeleteDupes(true)} className="ml-auto">
            <Trash2 className="h-4 w-4 mr-1" /> Clean {zeroSecSessions.length} Duplicates
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={exportCSV} className={isAdmin && zeroSecSessions.length > 0 ? "" : "ml-auto"}>
          <Download className="h-4 w-4 mr-1" /> Export CSV
        </Button>
      </div>

      {/* Bulk delete confirmation */}
      <AlertDialog open={showDeleteDupes} onOpenChange={setShowDeleteDupes}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Duplicate Sessions?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete {zeroSecSessions.length} sessions with 0-2 second duration (logged out). These are typically caused by agent crash-loops.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => bulkDeleteDupes.mutate()} disabled={bulkDeleteDupes.isPending}>
              {bulkDeleteDupes.isPending ? "Deleting…" : "Delete All"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Table */}
      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : paged.length === 0 ? (
        <div className="glass-card rounded-xl p-12 text-center">
          <Activity className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">No sessions found.</p>
        </div>
      ) : (
        <div className="glass-card rounded-xl overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead className="hidden md:table-cell">Device</TableHead>
                <TableHead className="hidden lg:table-cell">IP</TableHead>
                <TableHead>Login</TableHead>
                <TableHead>Logout</TableHead>
                <TableHead className="hidden md:table-cell">Duration</TableHead>
                <TableHead className="hidden lg:table-cell">Idle</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="hidden md:table-cell">Last Activity</TableHead>
                {(isAdmin || isManager) && <TableHead className="w-[80px]">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.map((s) => {
                const dur = getSessionDuration(s);
                const idle = s.idle_time_seconds ?? 0;
                const liveStatus = deviceStatuses[s.device_id];
                return (
                  <TableRow
                    key={s.id}
                    className="cursor-pointer hover:bg-accent/50"
                    onClick={() => setSelectedSession(s)}
                  >
                    <TableCell>
                      <div>
                        <p className="text-sm font-medium text-foreground">{s.username ?? "—"}</p>
                        <p className="text-xs text-muted-foreground">{s.email ?? ""}</p>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <p className="text-xs font-mono text-muted-foreground">{s.device_name ?? s.device_id}</p>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-xs text-muted-foreground">{s.ip_address ?? "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(s.login_time).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {(() => { const t = getEffectiveEndTime(s); return t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—"; })()}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-xs font-mono">{formatDuration(dur)}</TableCell>
                    <TableCell className="hidden lg:table-cell text-xs font-mono text-amber-600 dark:text-amber-400">
                      {idle > 0 ? formatDuration(idle) : "—"}
                    </TableCell>
                    <TableCell>
                      {s.status === "logged_out" ? (
                        sessionStatusBadge(s.status)
                      ) : liveStatus ? (
                        <TooltipProvider>
                          <Tooltip>
                            <TooltipTrigger asChild>
                              {computedStatusBadge(liveStatus.status)}
                            </TooltipTrigger>
                            <TooltipContent side="top" className="text-xs space-y-1">
                              <p><strong>Last App:</strong> {liveStatus.last_app || "—"}</p>
                              <p><strong>Last Activity:</strong> {liveStatus.last_activity ? new Date(liveStatus.last_activity).toLocaleTimeString() : "—"}</p>
                              <p><strong>Last Seen:</strong> {liveStatus.last_seen ? new Date(liveStatus.last_seen).toLocaleTimeString() : "—"}</p>
                            </TooltipContent>
                          </Tooltip>
                        </TooltipProvider>
                      ) : (
                        computedStatusBadge("offline")
                      )}
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-xs text-muted-foreground whitespace-nowrap">
                      {s.last_activity ? new Date(s.last_activity).toLocaleTimeString() : "—"}
                    </TableCell>
                    {(isAdmin || isManager) && (
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        {(s.status === "active" || s.status === "idle") ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => terminateSession.mutate(s.id)}
                            disabled={terminatingId === s.id}
                          >
                            {terminatingId === s.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <XCircle className="h-4 w-4" />
                            )}
                          </Button>
                        ) : null}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between mt-4">
          <p className="text-xs text-muted-foreground">{filtered.length} sessions</p>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" disabled={page === 0} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-xs text-muted-foreground">
              {page + 1} / {totalPages}
            </span>
            <Button variant="outline" size="icon" disabled={page >= totalPages - 1} onClick={() => setPage(page + 1)}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      <SessionDetailModal
        session={selectedSession}
        open={!!selectedSession}
        onClose={() => setSelectedSession(null)}
        isAdmin={isAdmin || isManager}
        onSelectSession={(s) => setSelectedSession(s)}
      />
    </AppLayout>
  );
};

function StatMini({ label, value, icon, className }: { label: string; value: number; icon: React.ReactNode; className?: string }) {
  return (
    <div className="glass-card rounded-xl p-4">
      <div className="flex items-center gap-2 text-muted-foreground mb-1">
        {icon}
        <span className="text-xs">{label}</span>
      </div>
      <p className={cn("text-2xl font-bold text-foreground", className)}>{value}</p>
    </div>
  );
}

export default SessionsPage;
