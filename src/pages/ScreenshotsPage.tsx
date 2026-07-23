import { AppLayout } from "@/components/layout/AppLayout";
import { useScreenshots } from "@/hooks/useSupabaseData";
import { Camera, Loader2, X, ChevronLeft, ChevronRight, Download, Maximize2, Filter, User, Monitor, Trash2, CheckSquare, Square, AppWindow } from "lucide-react";
import { useState, useCallback, useEffect, useMemo } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { resolveScreenshotUrl } from "@/lib/runtime-config";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

const BROWSER_NAMES = [
  "chrome", "firefox", "safari", "edge", "opera", "brave", "vivaldi", "arc",
  "google chrome", "mozilla firefox", "microsoft edge", "internet explorer",
  "chromium", "waterfox", "seamonkey", "tor browser",
];

function isBrowser(appName: string): boolean {
  const lower = appName.toLowerCase();
  return BROWSER_NAMES.some(b => lower.includes(b));
}

// Fetch app_usage + web_activity events to match with screenshots
function useAppEventsForScreenshots(screenshots: any[] | undefined) {
  return useQuery({
    queryKey: ["screenshot-app-events", screenshots?.length],
    enabled: !!screenshots && screenshots.length > 0,
    queryFn: async () => {
      if (!screenshots || screenshots.length === 0) return {};

      const deviceIds = [...new Set(screenshots.map(s => s.device_id))];
      const minTs = Math.min(...screenshots.map(s => s.ts)) - 300;
      const maxTs = Math.max(...screenshots.map(s => s.ts));

      // Fetch both app_usage and web_activity events in parallel
      const [appRes, webRes] = await Promise.all([
        supabase
          .from("events")
          .select("ts, device_id, data, type")
          .eq("type", "app_usage")
          .in("device_id", deviceIds)
          .gte("ts", minTs)
          .lte("ts", maxTs)
          .order("ts", { ascending: true })
          .limit(1000),
        supabase
          .from("events")
          .select("ts, device_id, data, type")
          .eq("type", "web_activity")
          .in("device_id", deviceIds)
          .gte("ts", minTs)
          .lte("ts", maxTs)
          .order("ts", { ascending: true })
          .limit(1000),
      ]);

      if (appRes.error) throw appRes.error;
      if (webRes.error) throw webRes.error;

      const appEvents = appRes.data ?? [];
      const webEvents = webRes.data ?? [];

      const appMap: Record<string, { app: string; detail?: string }> = {};
      for (const ss of screenshots) {
        const appCandidates = appEvents.filter(e => e.device_id === ss.device_id && e.ts <= ss.ts);
        if (appCandidates.length > 0) {
          const closest = appCandidates[appCandidates.length - 1];
          const d = (typeof closest.data === "object" && closest.data !== null ? closest.data : {}) as Record<string, unknown>;
          const appName = String(d.app_name || d.name || d.app || d.title || "");

          if (appName && isBrowser(appName)) {
            const webCandidates = webEvents.filter(e => e.device_id === ss.device_id && e.ts <= ss.ts);
            if (webCandidates.length > 0) {
              const closestWeb = webCandidates[webCandidates.length - 1];
              const wd = (typeof closestWeb.data === "object" && closestWeb.data !== null ? closestWeb.data : {}) as Record<string, unknown>;
              const tabTitle = String(wd.title || "");
              const tabUrl = String(wd.url || "");
              appMap[ss.id] = {
                app: appName,
                detail: tabTitle || tabUrl || undefined,
              };
            } else {
              appMap[ss.id] = { app: appName };
            }
          } else if (appName) {
            appMap[ss.id] = { app: appName };
          }
        }
      }
      return appMap;
    },
  });
}

const ScreenshotsPage = () => {
  const { data: screenshots, isLoading } = useScreenshots();
  const { data: appMap } = useAppEventsForScreenshots(screenshots);
  const queryClient = useQueryClient();
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [userFilter, setUserFilter] = useState<string>("all");
  const [deviceFilter, setDeviceFilter] = useState<string>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectMode, setSelectMode] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null); // single id
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const allItems = screenshots ?? [];
  const users = useMemo(() => [...new Set(allItems.map(s => s.username).filter(Boolean))], [allItems]);
  const devices = useMemo(() => [...new Set(allItems.map(s => s.device_id).filter(Boolean))], [allItems]);

  const items = useMemo(() => {
    return allItems.filter(s => {
      if (userFilter !== "all" && s.username !== userFilter) return false;
      if (deviceFilter !== "all" && s.device_id !== deviceFilter) return false;
      return true;
    });
  }, [allItems, userFilter, deviceFilter]);

  const openLightbox = (index: number) => { if (!selectMode) setLightboxIndex(index); };
  const closeLightbox = () => setLightboxIndex(null);

  const goNext = useCallback(() => {
    if (lightboxIndex !== null && lightboxIndex < items.length - 1) setLightboxIndex(lightboxIndex + 1);
  }, [lightboxIndex, items.length]);

  const goPrev = useCallback(() => {
    if (lightboxIndex !== null && lightboxIndex > 0) setLightboxIndex(lightboxIndex - 1);
  }, [lightboxIndex]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (lightboxIndex === null) return;
      if (e.key === "ArrowRight") goNext();
      if (e.key === "ArrowLeft") goPrev();
      if (e.key === "Escape") closeLightbox();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [lightboxIndex, goNext, goPrev]);

  const toggleSelect = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selected.size === items.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(items.map(i => i.id)));
    }
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelected(new Set());
  };

  const performDelete = async (ids: string[]) => {
    setDeleting(true);
    try {
      const { error } = await supabase.from("screenshots").delete().in("id", ids);
      if (error) throw error;
      toast.success(`Deleted ${ids.length} screenshot${ids.length > 1 ? "s" : ""}`);
      queryClient.invalidateQueries({ queryKey: ["screenshots"] });
      setSelected(new Set());
      setSelectMode(false);
      if (lightboxIndex !== null) closeLightbox();
    } catch (err: any) {
      toast.error(err.message || "Failed to delete");
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
      setBulkDeleteOpen(false);
    }
  };

  const current = lightboxIndex !== null ? items[lightboxIndex] : null;
  const activeFilters = (userFilter !== "all" ? 1 : 0) + (deviceFilter !== "all" ? 1 : 0);

  return (
    <AppLayout title="Screenshots" subtitle="Captured screen activity">
      {/* Filters & actions */}
      <div className="flex flex-wrap items-center gap-3 mb-6">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Filter className="h-4 w-4" />
          <span>Filters</span>
          {activeFilters > 0 && <Badge variant="secondary" className="text-xs">{activeFilters}</Badge>}
        </div>
        <Select value={userFilter} onValueChange={setUserFilter}>
          <SelectTrigger className="w-[180px] h-9">
            <User className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
            <SelectValue placeholder="All Users" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Users</SelectItem>
            {users.map(u => <SelectItem key={u} value={u!}>{u}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={deviceFilter} onValueChange={setDeviceFilter}>
          <SelectTrigger className="w-[200px] h-9">
            <Monitor className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
            <SelectValue placeholder="All Devices" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Devices</SelectItem>
            {devices.map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
          </SelectContent>
        </Select>
        {activeFilters > 0 && (
          <button onClick={() => { setUserFilter("all"); setDeviceFilter("all"); }} className="text-xs text-muted-foreground hover:text-foreground underline">
            Clear filters
          </button>
        )}

        <div className="ml-auto flex items-center gap-2">
          <span className="text-xs text-muted-foreground">{items.length} screenshot{items.length !== 1 ? "s" : ""}</span>
          {items.length > 0 && (
            selectMode ? (
              <>
                <Button variant="ghost" size="sm" onClick={toggleSelectAll} className="h-8 text-xs">
                  {selected.size === items.length ? "Deselect All" : "Select All"}
                </Button>
                <Button variant="destructive" size="sm" disabled={selected.size === 0} onClick={() => setBulkDeleteOpen(true)} className="h-8 text-xs">
                  <Trash2 className="h-3.5 w-3.5 mr-1" />
                  Delete ({selected.size})
                </Button>
                <Button variant="ghost" size="sm" onClick={exitSelectMode} className="h-8 text-xs">Cancel</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" onClick={() => setSelectMode(true)} className="h-8 text-xs">
                <CheckSquare className="h-3.5 w-3.5 mr-1" />
                Select
              </Button>
            )
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : items.length === 0 ? (
        <div className="glass-card rounded-xl p-12 text-center">
          <Camera className="h-8 w-8 text-muted-foreground/30 mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">
            {activeFilters > 0 ? "No screenshots match your filters." : "No screenshots captured yet."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((ss, idx) => (
            <div
              key={ss.id}
              className={`glass-card rounded-xl overflow-hidden hover:shadow-md transition-all group cursor-pointer relative ${selectMode && selected.has(ss.id) ? "ring-2 ring-primary" : ""}`}
              onClick={() => selectMode ? toggleSelect(ss.id) : openLightbox(idx)}
            >
              {/* Select checkbox overlay */}
              {selectMode && (
                <div className="absolute top-2 left-2 z-10">
                  {selected.has(ss.id) ? (
                    <CheckSquare className="h-5 w-5 text-primary drop-shadow" />
                  ) : (
                    <Square className="h-5 w-5 text-muted-foreground/60 drop-shadow" />
                  )}
                </div>
              )}

              <div className="aspect-video bg-accent flex items-center justify-center relative overflow-hidden">
                {ss.image_url ? (
                  <img src={resolveScreenshotUrl(ss.image_url)!} alt={`Screenshot from ${ss.username ?? ss.device_id}`} className="w-full h-full object-cover" loading="lazy" />
                ) : (
                  <Camera className="h-8 w-8 text-muted-foreground/30" />
                )}
                {!selectMode && (
                  <div className="absolute inset-0 bg-foreground/0 group-hover:bg-foreground/5 transition-colors flex items-center justify-center">
                    <Maximize2 className="h-6 w-6 text-foreground/0 group-hover:text-foreground/60 transition-colors drop-shadow-lg" />
                  </div>
                )}
              </div>
              <div className="p-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-foreground">{ss.username ?? "—"}</p>
                  <div className="flex items-center gap-1">
                    <p className="text-xs text-muted-foreground">{new Date(ss.ts * 1000).toLocaleTimeString()}</p>
                    {!selectMode && (
                      <button
                        onClick={(e) => { e.stopPropagation(); setDeleteTarget(ss.id); }}
                        className="opacity-0 group-hover:opacity-100 flex h-6 w-6 items-center justify-center rounded hover:bg-destructive/10 transition-all text-muted-foreground hover:text-destructive"
                        title="Delete screenshot"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {appMap?.[ss.id] && (
                  <div className="flex items-center gap-1.5 mt-1 min-w-0">
                    <AppWindow className="h-3 w-3 text-primary/70 shrink-0" />
                    <p className="text-xs text-primary/80 font-medium truncate">
                      {appMap[ss.id].detail ? `${appMap[ss.id].app} — ${appMap[ss.id].detail}` : appMap[ss.id].app}
                    </p>
                  </div>
                )}
                <p className="text-xs text-muted-foreground font-mono mt-0.5">{ss.device_id}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Lightbox */}
      <Dialog open={lightboxIndex !== null} onOpenChange={() => closeLightbox()}>
        <DialogContent className="max-w-[98vw] max-h-[98vh] w-[98vw] h-[98vh] p-0 border-0 bg-background/98 backdrop-blur-2xl overflow-hidden [&>button]:hidden">
          {current && (
            <div className="relative flex flex-col h-full">
              <div className="flex items-center justify-between px-5 py-3 border-b border-border/30 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <p className="text-sm font-medium text-foreground truncate">{current.username ?? "—"}</p>
                  {appMap?.[current.id] && (
                    <Badge variant="secondary" className="text-xs shrink-0 max-w-[250px] truncate">
                      <AppWindow className="h-3 w-3 mr-1 shrink-0" />
                      {appMap[current.id].detail ? `${appMap[current.id].app} — ${appMap[current.id].detail}` : appMap[current.id].app}
                    </Badge>
                  )}
                  <span className="text-xs text-muted-foreground font-mono hidden sm:inline">{current.device_id}</span>
                  <span className="text-xs text-muted-foreground hidden md:inline">{new Date(current.ts * 1000).toLocaleString()}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs text-muted-foreground">{(lightboxIndex ?? 0) + 1} / {items.length}</span>
                  <button
                    onClick={() => setDeleteTarget(current.id)}
                    className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-destructive/10 transition-colors text-muted-foreground hover:text-destructive"
                    title="Delete"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                  {current.image_url && (
                    <a href={resolveScreenshotUrl(current.image_url)!} target="_blank" rel="noopener noreferrer"
                      className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
                      onClick={(e) => e.stopPropagation()}>
                      <Download className="h-4 w-4" />
                    </a>
                  )}
                  <button onClick={closeLightbox} className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-accent transition-colors text-muted-foreground hover:text-foreground">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="flex-1 flex items-center justify-center p-2 sm:p-4 min-h-0 relative select-none">
                {lightboxIndex !== null && lightboxIndex > 0 && (
                  <button onClick={(e) => { e.stopPropagation(); goPrev(); }}
                    className="absolute left-2 sm:left-4 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-background/80 border border-border/50 hover:bg-accent transition-colors text-muted-foreground hover:text-foreground shadow-lg">
                    <ChevronLeft className="h-6 w-6" />
                  </button>
                )}
                {current.image_url ? (
                  <img src={resolveScreenshotUrl(current.image_url)!} alt={`Screenshot from ${current.username ?? current.device_id}`}
                    className="max-w-full max-h-[calc(98vh-64px)] object-contain rounded-lg" />
                ) : (
                  <div className="flex items-center justify-center h-64 w-96 bg-accent rounded-lg">
                    <Camera className="h-12 w-12 text-muted-foreground/30" />
                  </div>
                )}
                {lightboxIndex !== null && lightboxIndex < items.length - 1 && (
                  <button onClick={(e) => { e.stopPropagation(); goNext(); }}
                    className="absolute right-2 sm:right-4 z-10 flex h-12 w-12 items-center justify-center rounded-full bg-background/80 border border-border/50 hover:bg-accent transition-colors text-muted-foreground hover:text-foreground shadow-lg">
                    <ChevronRight className="h-6 w-6" />
                  </button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Single delete confirm */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Screenshot</AlertDialogTitle>
            <AlertDialogDescription>This action cannot be undone. The screenshot will be permanently deleted.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteTarget && performDelete([deleteTarget])}>
              {deleting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Bulk delete confirm */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {selected.size} Screenshots</AlertDialogTitle>
            <AlertDialogDescription>This will permanently delete {selected.size} selected screenshot{selected.size > 1 ? "s" : ""}. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => performDelete([...selected])}>
              {deleting ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}Delete All
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
};

export default ScreenshotsPage;
