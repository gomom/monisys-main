import { useMemo, useState, useRef, useCallback, type MouseEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { resolveScreenshotUrl } from "@/lib/runtime-config";
import {
  Loader2,
  CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Camera,
  AppWindow,
  Globe,
  Monitor,
  Zap,
  FileText,
  ZoomIn,
  ZoomOut,
  Usb,
  Download,
  Upload,
  Package,
  PackageMinus,
  HardDriveDownload,
  HardDriveUpload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { format, startOfDay, endOfDay, isToday, subDays, addDays, isFuture } from "date-fns";
import { Badge } from "@/components/ui/badge";

interface NLETimelineProps {
  deviceId: string;
}

interface TrackEvent {
  start: number;
  end: number;
  label: string;
  detail?: string;
  color: string;
  imageUrl?: string;
}

interface Track {
  id: string;
  label: string;
  icon: ReactNode;
  events: TrackEvent[];
  color: string;
}

interface EventRow {
  ts: number;
  type: string;
  data: Record<string, any> | null;
}

interface ScreenshotRow {
  ts: number;
  image_url: string;
}

interface UsbRow {
  ts: number;
  action: string | null;
  usb_device_name: string | null;
  usb_device_type: string | null;
}

const HOUR_LABELS = Array.from({ length: 24 }, (_, i) => `${i.toString().padStart(2, "0")}:00`);
const TRACK_LABEL_WIDTH = 110;
const QUERY_PAGE_SIZE = 1000;
const MIN_EVENT_WIDTH_PX = 3;
const HOVER_SNAP_PX = 8;

function formatTime(ms: number) {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDuration(ms: number) {
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function extractDomain(value?: string) {
  if (!value) return "Unknown Site";
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    try {
      return new URL(`https://${value}`).hostname.replace(/^www\./, "");
    } catch {
      return value;
    }
  }
}

function mergeEvents(
  events: { ts: number; label: string; detail?: string }[],
  gapMs: number,
  color: string,
): TrackEvent[] {
  if (events.length === 0) return [];

  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const result: TrackEvent[] = [];
  let current = {
    start: sorted[0].ts,
    end: sorted[0].ts,
    label: sorted[0].label,
    detail: sorted[0].detail,
  };

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    if (next.label === current.label && next.ts - current.end <= gapMs) {
      current.end = next.ts;
      if (!current.detail && next.detail) current.detail = next.detail;
    } else {
      result.push({
        ...current,
        end: Math.max(current.end, current.start + 30000),
        color,
      });
      current = {
        start: next.ts,
        end: next.ts,
        label: next.label,
        detail: next.detail,
      };
    }
  }

  result.push({
    ...current,
    end: Math.max(current.end, current.start + 30000),
    color,
  });

  return result;
}

function getFileOpColor(action: string) {
  switch (action.toLowerCase()) {
    case "created":
      return "hsl(142 76% 36%)";
    case "modified":
      return "hsl(38 92% 50%)";
    case "deleted":
      return "hsl(0 84% 60%)";
    case "renamed":
      return "hsl(280 65% 60%)";
    case "uploaded":
      return "hsl(217 91% 60%)";
    case "downloaded":
      return "hsl(190 80% 45%)";
    case "opened":
      return "hsl(var(--primary))";
    default:
      return "hsl(var(--muted-foreground))";
  }
}

function getUsbColor(action: string) {
  return action.toLowerCase() === "connected" ? "hsl(142 76% 36%)" : "hsl(0 84% 60%)";
}

function getUsbTransferColor(action: string) {
  const a = action.toLowerCase();
  if (a.includes("copy_to") || a === "usb_copy_to") return "hsl(0 84% 60%)";
  if (a.includes("copy_from") || a === "usb_copy_from") return "hsl(142 76% 36%)";
  if (a === "usb_deleted") return "hsl(38 92% 50%)";
  return "hsl(190 80% 45%)";
}

function getInstallColor(action: string) {
  return action.toLowerCase() === "install" ? "hsl(142 76% 36%)" : "hsl(0 84% 60%)";
}

function buildTimeLabels(zoomRange: { start: number; end: number } | null) {
  if (!zoomRange) {
    return HOUR_LABELS.map((label, i) => ({
      label: i % 2 === 0 ? label : "",
      pct: (i / 24) * 100,
      major: i % 2 === 0,
    }));
  }

  const durationMs = zoomRange.end - zoomRange.start;
  const durationHours = durationMs / (3600 * 1000);
  const intervalMin = durationHours <= 1 ? 5 : durationHours <= 2 ? 10 : 30;
  const labels: { label: string; pct: number; major: boolean }[] = [];

  const start = new Date(zoomRange.start);
  const rounded = new Date(zoomRange.start);
  rounded.setMinutes(Math.ceil(start.getMinutes() / intervalMin) * intervalMin, 0, 0);

  if (rounded.getTime() < zoomRange.start) {
    rounded.setMinutes(rounded.getMinutes() + intervalMin);
  }

  for (let t = rounded.getTime(); t <= zoomRange.end; t += intervalMin * 60 * 1000) {
    const date = new Date(t);
    labels.push({
      label: `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`,
      pct: ((t - zoomRange.start) / durationMs) * 100,
      major: date.getMinutes() === 0,
    });
  }

  return labels;
}

async function fetchAllPages<T>(fetchPage: (from: number, to: number) => Promise<T[]>) {
  const rows: T[] = [];
  let from = 0;

  while (true) {
    const page = await fetchPage(from, from + QUERY_PAGE_SIZE - 1);
    rows.push(...page);

    if (page.length < QUERY_PAGE_SIZE) break;
    from += QUERY_PAGE_SIZE;

    if (from > 20000) break;
  }

  return rows;
}

function getEventAtCursor(
  events: TrackEvent[],
  x: number,
  width: number,
  viewStart: number,
  totalWindow: number,
) {
  let best: { event: TrackEvent; dist: number; centerDist: number } | null = null;

  for (const event of events) {
    const rawLeft = ((event.start - viewStart) / totalWindow) * width;
    const rawWidth = ((event.end - event.start) / totalWindow) * width;
    const eventWidth = Math.max(MIN_EVENT_WIDTH_PX, rawWidth);
    const left = rawLeft;
    const right = rawLeft + eventWidth;

    if (right < -HOVER_SNAP_PX || left > width + HOVER_SNAP_PX) continue;

    const dist = x < left ? left - x : x > right ? x - right : 0;
    if (dist > HOVER_SNAP_PX) continue;

    const centerDist = Math.abs(x - (left + right) / 2);

    if (
      !best ||
      dist < best.dist ||
      (dist === best.dist && centerDist < best.centerDist)
    ) {
      best = { event, dist, centerDist };
    }
  }

  return best?.event ?? null;
}

export function NLETimeline({ deviceId }: NLETimelineProps) {
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [hoveredEvent, setHoveredEvent] = useState<{
    event: TrackEvent;
    trackId: string;
    x: number;
    y: number;
  } | null>(null);
  const [playheadPos, setPlayheadPos] = useState<number | null>(null);
  const [zoomRange, setZoomRange] = useState<{ start: number; end: number } | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const isViewingToday = isToday(selectedDate);

  const dayStart = startOfDay(selectedDate).getTime();
  const dayEnd = isViewingToday ? Date.now() : endOfDay(selectedDate).getTime();
  const windowStartTs = Math.floor(dayStart / 1000);
  const windowEndTs = Math.floor(dayEnd / 1000);
  const dateKey = format(selectedDate, "yyyy-MM-dd");

  const viewStart = zoomRange?.start ?? dayStart;
  const viewEnd = zoomRange?.end ?? dayEnd;
  const totalWindow = Math.max(1, viewEnd - viewStart);
  const timeLabels = useMemo(() => buildTimeLabels(zoomRange), [zoomRange]);

  const { data: events = [], isLoading: eventsLoading } = useQuery({
    queryKey: ["nle-events", deviceId, dateKey],
    queryFn: async () => {
      return fetchAllPages<EventRow>(async (from, to) => {
        const { data, error } = await supabase
          .from("events")
          .select("ts, type, data")
          .eq("device_id", deviceId)
          .gte("ts", windowStartTs)
          .lte("ts", windowEndTs)
          .order("ts", { ascending: true })
          .range(from, to);

        if (error) throw error;
        return (data ?? []) as EventRow[];
      });
    },
    refetchInterval: isViewingToday ? 30000 : false,
  });

  const { data: screenshots = [], isLoading: screenshotsLoading } = useQuery({
    queryKey: ["nle-screenshots", deviceId, dateKey],
    queryFn: async () => {
      return fetchAllPages<ScreenshotRow>(async (from, to) => {
        const { data, error } = await supabase
          .from("screenshots")
          .select("ts, image_url")
          .eq("device_id", deviceId)
          .gte("ts", windowStartTs)
          .lte("ts", windowEndTs)
          .order("ts", { ascending: true })
          .range(from, to);

        if (error) throw error;
        return (data ?? []) as ScreenshotRow[];
      });
    },
    refetchInterval: isViewingToday ? 30000 : false,
  });

  const { data: usbEvents = [], isLoading: usbLoading } = useQuery({
    queryKey: ["nle-usb", deviceId, dateKey],
    queryFn: async () => {
      return fetchAllPages<UsbRow>(async (from, to) => {
        const { data, error } = await supabase
          .from("usb_events")
          .select("ts, action, usb_device_name, usb_device_type")
          .eq("device_id", deviceId)
          .gte("ts", windowStartTs)
          .lte("ts", windowEndTs)
          .order("ts", { ascending: true })
          .range(from, to);

        if (error) throw error;
        return (data ?? []) as UsbRow[];
      });
    },
    refetchInterval: isViewingToday ? 30000 : false,
  });

  const isLoading = eventsLoading || screenshotsLoading || usbLoading;

  const tracks = useMemo<Track[]>(() => {
    const appEvents: { ts: number; label: string; detail?: string }[] = [];
    const webEvents: { ts: number; label: string; detail?: string }[] = [];
    const fileEvents: TrackEvent[] = [];
    const uploadEvents: TrackEvent[] = [];
    const downloadEvents: TrackEvent[] = [];
    const usbTransferEvents: TrackEvent[] = [];
    const installEvents: TrackEvent[] = [];

    for (const event of events) {
      const tsMs = event.ts * 1000;
      const data = event.data ?? {};

      switch (event.type) {
        case "app_usage":
        case "process_start": {
          const label = data.app_name || data.application || data.process_name || "Unknown App";
          appEvents.push({
            ts: tsMs,
            label,
            detail: data.window_title || data.title || data.command_line || undefined,
          });
          break;
        }
        case "web_activity": {
          const label = extractDomain(data.domain || data.url || "");
          webEvents.push({
            ts: tsMs,
            label,
            detail: data.title || data.page_title || data.url || undefined,
          });
          break;
        }
        case "file":
        case "file_activity": {
          const action = String(data.action || data.operation || "modified").toLowerCase();
          const path = String(data.path || data.file_path || data.file_name || "File");
          const fileName = path.split(/[\\/]/).pop() || path;

          // Route to specialized tracks
          if (action === "uploaded" || action === "upload" || action === "browser_upload") {
            uploadEvents.push({
              start: tsMs,
              end: tsMs + 15000,
              label: fileName,
              detail: `Uploaded: ${path}`,
              color: "hsl(217 91% 60%)",
            });
          } else if (action === "downloaded" || action === "download") {
            const browser = data.browser_name || data.source || "";
            downloadEvents.push({
              start: tsMs,
              end: tsMs + 15000,
              label: fileName,
              detail: browser ? `Downloaded via ${browser}: ${path}` : `Downloaded: ${path}`,
              color: "hsl(190 80% 45%)",
            });
          } else if (action.startsWith("usb_")) {
            const usbName = data.usb_device_name || "USB Drive";
            const direction = action === "usb_copy_to" ? "→ USB" : action === "usb_copy_from" ? "← USB" : "USB";
            usbTransferEvents.push({
              start: tsMs,
              end: tsMs + 15000,
              label: `${direction}: ${fileName}`,
              detail: `${usbName} — ${path}`,
              color: getUsbTransferColor(action),
            });
          } else {
            fileEvents.push({
              start: tsMs,
              end: tsMs + 15000,
              label: `${action}: ${fileName}`,
              detail: path,
              color: getFileOpColor(action),
            });
          }
          break;
        }
        case "app_install": {
          const action = String(data.action || "install").toLowerCase();
          const target = String(data.target || data.app_name || data.name || "Unknown");
          installEvents.push({
            start: tsMs,
            end: tsMs + 20000,
            label: `${action === "uninstall" ? "Uninstalled" : "Installed"}: ${target}`,
            detail: data.installer ? `via ${data.installer}` : undefined,
            color: getInstallColor(action),
          });
          break;
        }
        default:
          break;
      }
    }

    const screenshotTrackEvents: TrackEvent[] = screenshots.map((shot) => ({
      start: shot.ts * 1000,
      end: shot.ts * 1000 + 5000,
      label: "Screenshot",
      color: "hsl(var(--primary))",
      imageUrl: resolveScreenshotUrl(shot.image_url) ?? undefined,
    }));

    const usbTrackEvents: TrackEvent[] = usbEvents.map((usb) => {
      const action = String(usb.action || "connected");
      return {
        start: usb.ts * 1000,
        end: usb.ts * 1000 + 30000,
        label: usb.usb_device_name || "USB Device",
        detail: `${action} • ${usb.usb_device_type || "unknown"}`,
        color: getUsbColor(action),
      };
    });

    const GAP_IDLE = 2 * 60 * 1000;
    const GAP_OFFLINE = 5 * 60 * 1000;
    const activityPoints = [
      ...events.map((event) => event.ts * 1000),
      ...screenshots.map((shot) => shot.ts * 1000),
      ...usbEvents.map((usb) => usb.ts * 1000),
    ].sort((a, b) => a - b);

    const statusTrack: TrackEvent[] = [];

    if (activityPoints.length > 0) {
      let segmentStart = activityPoints[0];
      let previous = activityPoints[0];

      for (let i = 1; i < activityPoints.length; i++) {
        const current = activityPoints[i];
        const gap = current - previous;

        if (gap > GAP_OFFLINE) {
          statusTrack.push({
            start: segmentStart,
            end: previous,
            label: "Active",
            color: "hsl(142 76% 36%)",
          });
          statusTrack.push({
            start: previous,
            end: current,
            label: "Offline",
            color: "hsl(var(--muted-foreground) / 0.25)",
          });
          segmentStart = current;
        } else if (gap > GAP_IDLE) {
          statusTrack.push({
            start: segmentStart,
            end: previous,
            label: "Active",
            color: "hsl(142 76% 36%)",
          });
          statusTrack.push({
            start: previous,
            end: current,
            label: "Idle",
            color: "hsl(38 92% 50%)",
          });
          segmentStart = current;
        }

        previous = current;
      }

      statusTrack.push({
        start: segmentStart,
        end: previous,
        label: "Active",
        color: "hsl(142 76% 36%)",
      });

      if (isViewingToday) {
        const now = Date.now();
        const sinceLast = now - previous;

        if (sinceLast > GAP_OFFLINE) {
          statusTrack.push({
            start: previous,
            end: now,
            label: "Offline",
            color: "hsl(var(--muted-foreground) / 0.25)",
          });
        } else if (sinceLast > GAP_IDLE) {
          statusTrack.push({
            start: previous,
            end: now,
            label: "Idle",
            color: "hsl(38 92% 50%)",
          });
        }
      }
    }

    return [
      {
        id: "status",
        label: "Status",
        icon: <Zap className="h-3.5 w-3.5" />,
        events: statusTrack,
        color: "hsl(142 76% 36%)",
      },
      {
        id: "apps",
        label: "Applications",
        icon: <AppWindow className="h-3.5 w-3.5" />,
        events: mergeEvents(appEvents, 60000, "hsl(217 91% 60%)"),
        color: "hsl(217 91% 60%)",
      },
      {
        id: "web",
        label: "Web Activity",
        icon: <Globe className="h-3.5 w-3.5" />,
        events: mergeEvents(webEvents, 30000, "hsl(280 65% 60%)"),
        color: "hsl(280 65% 60%)",
      },
      {
        id: "files",
        label: "File Activity",
        icon: <FileText className="h-3.5 w-3.5" />,
        events: fileEvents,
        color: "hsl(38 92% 50%)",
      },
      {
        id: "downloads",
        label: "Downloads",
        icon: <Download className="h-3.5 w-3.5" />,
        events: downloadEvents,
        color: "hsl(190 80% 45%)",
      },
      {
        id: "uploads",
        label: "Uploads",
        icon: <Upload className="h-3.5 w-3.5" />,
        events: uploadEvents,
        color: "hsl(217 91% 60%)",
      },
      {
        id: "usb",
        label: "USB Devices",
        icon: <Usb className="h-3.5 w-3.5" />,
        events: usbTrackEvents,
        color: "hsl(190 80% 45%)",
      },
      {
        id: "usb_transfers",
        label: "USB Transfers",
        icon: <HardDriveDownload className="h-3.5 w-3.5" />,
        events: usbTransferEvents,
        color: "hsl(0 72% 50%)",
      },
      {
        id: "installs",
        label: "Software",
        icon: <Package className="h-3.5 w-3.5" />,
        events: installEvents,
        color: "hsl(160 60% 45%)",
      },
      {
        id: "screenshots",
        label: "Screenshots",
        icon: <Camera className="h-3.5 w-3.5" />,
        events: screenshotTrackEvents,
        color: "hsl(var(--primary))",
      },
    ].filter((track) => track.events.length > 0);
  }, [events, screenshots, usbEvents, isViewingToday]);

  const getTimeFromClientX = useCallback(
    (clientX: number) => {
      if (!timelineRef.current) return null;
      const rect = timelineRef.current.getBoundingClientRect();
      const laneWidth = rect.width - TRACK_LABEL_WIDTH;
      if (laneWidth <= 0) return null;
      const x = clientX - rect.left - TRACK_LABEL_WIDTH;
      const ratio = Math.max(0, Math.min(1, x / laneWidth));
      return viewStart + ratio * totalWindow;
    },
    [viewStart, totalWindow],
  );

  const handleTimelineMouseMove = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const time = getTimeFromClientX(event.clientX);
      if (time !== null) setPlayheadPos(time);
    },
    [getTimeFromClientX],
  );

  const handleLaneMouseMove = useCallback(
    (track: Track, event: MouseEvent<HTMLDivElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const match = getEventAtCursor(track.events, x, rect.width, viewStart, totalWindow);

      setHoveredEvent((previous) => {
        if (!match) return null;
        if (previous?.event === match && previous.trackId === track.id) {
          return { ...previous, x: event.clientX, y: event.clientY };
        }
        return {
          event: match,
          trackId: track.id,
          x: event.clientX,
          y: event.clientY,
        };
      });
    },
    [viewStart, totalWindow],
  );

  const handleTimelineClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      // Check if a screenshot event is hovered — open it in new tab
      if (hoveredEvent?.event.imageUrl) {
        event.stopPropagation();
        window.open(hoveredEvent.event.imageUrl, "_blank");
        return;
      }

      const time = getTimeFromClientX(event.clientX);
      if (time === null) return;

      if (zoomRange) {
        const span = zoomRange.end - zoomRange.start;
        if (span <= 30 * 60 * 1000) return;
        const halfWindow = 15 * 60 * 1000;
        setZoomRange({
          start: Math.max(dayStart, time - halfWindow),
          end: Math.min(dayEnd, time + halfWindow),
        });
        return;
      }

      const halfWindow = 30 * 60 * 1000;
      setZoomRange({
        start: Math.max(dayStart, time - halfWindow),
        end: Math.min(dayEnd, time + halfWindow),
      });
    },
    [zoomRange, getTimeFromClientX, dayStart, dayEnd, hoveredEvent],
  );

  const totalEvents = events.length;
  const zoomLabel = zoomRange
    ? `${format(new Date(zoomRange.start), "HH:mm")} – ${format(new Date(zoomRange.end), "HH:mm")}`
    : null;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => {
              setSelectedDate((current) => subDays(current, 1));
              setZoomRange(null);
            }}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-[11px] font-medium">
                <CalendarIcon className="h-3 w-3" />
                {isViewingToday ? "Today" : format(selectedDate, "MMM d, yyyy")}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="center">
              <Calendar
                mode="single"
                selected={selectedDate}
                onSelect={(date) => {
                  if (!date) return;
                  setSelectedDate(date);
                  setZoomRange(null);
                }}
                disabled={(date) => isFuture(date)}
                initialFocus
                className="pointer-events-auto p-3"
              />
            </PopoverContent>
          </Popover>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={isViewingToday}
            onClick={() => {
              setSelectedDate((current) => addDays(current, 1));
              setZoomRange(null);
            }}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          {zoomRange && (
            <Button variant="outline" size="sm" className="h-6 gap-1 px-2 text-[10px]" onClick={() => setZoomRange(null)}>
              <ZoomOut className="h-3 w-3" />
              {zoomLabel} — Reset
            </Button>
          )}
          {totalEvents > 0 && (
            <Badge variant="secondary" className="h-5 px-1.5 font-mono text-[10px]">
              {totalEvents.toLocaleString()} events
            </Badge>
          )}
          {!isViewingToday && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-[11px]"
              onClick={() => {
                setSelectedDate(new Date());
                setZoomRange(null);
              }}
            >
              Today
            </Button>
          )}
        </div>
      </div>

      {!zoomRange && tracks.length > 0 && (
        <p className="flex items-center gap-1 px-1 text-[10px] text-muted-foreground">
          <ZoomIn className="h-3 w-3" /> Click or scroll-wheel to zoom in/out on the timeline
        </p>
      )}

      {isLoading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : tracks.length === 0 ? (
        <div className="rounded-lg border border-border bg-muted/20 p-10 text-center">
          <Monitor className="mx-auto mb-2 h-6 w-6 text-muted-foreground/30" />
          <p className="text-sm text-muted-foreground">
            No activity recorded on {isViewingToday ? "today" : format(selectedDate, "MMM d, yyyy")}.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <div className="flex border-b border-border bg-muted/30">
            <div className="w-[110px] shrink-0 border-r border-border" />
            <div className="relative h-6 flex-1 overflow-hidden">
              {timeLabels.map((item, index) => (
                <span
                  key={index}
                  className="absolute top-0 text-[9px] font-mono leading-6 text-muted-foreground"
                  style={{ left: `${item.pct}%`, transform: "translateX(-50%)" }}
                >
                  {item.label}
                </span>
              ))}
              {timeLabels.map((item, index) => (
                <span
                  key={`tick-${index}`}
                  className="absolute bottom-0 w-px bg-border"
                  style={{ left: `${item.pct}%`, height: item.major ? "8px" : "4px" }}
                />
              ))}
            </div>
          </div>

          <div
            ref={timelineRef}
            className="relative cursor-crosshair"
            onMouseMove={handleTimelineMouseMove}
            onMouseLeave={() => {
              setPlayheadPos(null);
              setHoveredEvent(null);
            }}
            onClick={handleTimelineClick}
            onWheel={(e) => {
              e.preventDefault();
              const time = getTimeFromClientX(e.clientX);
              if (time === null) return;
              const currentStart = zoomRange?.start ?? dayStart;
              const currentEnd = zoomRange?.end ?? dayEnd;
              const currentSpan = currentEnd - currentStart;
              const factor = e.deltaY < 0 ? 0.7 : 1.4;
              const newSpan = currentSpan * factor;
              const fullSpan = dayEnd - dayStart;
              if (newSpan >= fullSpan) { setZoomRange(null); return; }
              const MIN_SPAN = 5 * 60 * 1000;
              if (newSpan < MIN_SPAN) return;
              const ratio = (time - currentStart) / currentSpan;
              const newStart = Math.max(dayStart, time - ratio * newSpan);
              const newEnd = Math.min(dayEnd, newStart + newSpan);
              setZoomRange({ start: newStart, end: newEnd });
            }}
          >
            {tracks.map((track) => (
              <div key={track.id} className="flex border-b border-border/50 last:border-b-0">
                <div className="flex w-[110px] shrink-0 items-center gap-1.5 border-r border-border bg-muted/20 px-2.5 py-1.5">
                  <span className="text-muted-foreground">{track.icon}</span>
                  <span className="truncate text-[11px] font-medium text-foreground">{track.label}</span>
                </div>
                <div
                  className="relative h-8 flex-1 bg-background transition-colors hover:bg-accent/20"
                  onMouseMove={(event) => handleLaneMouseMove(track, event)}
                  onMouseLeave={() => setHoveredEvent(null)}
                >
                  {timeLabels.map((item, index) => (
                    <span
                      key={index}
                      className="absolute inset-y-0 w-px bg-border/30"
                      style={{ left: `${item.pct}%` }}
                    />
                  ))}

                  {track.events.map((event, index) => {
                    if (event.end < viewStart || event.start > viewEnd) return null;

                    const visibleStart = Math.max(event.start, viewStart);
                    const visibleEnd = Math.min(event.end, viewEnd);
                    const leftPct = ((visibleStart - viewStart) / totalWindow) * 100;
                    const widthPct = ((visibleEnd - visibleStart) / totalWindow) * 100;

                    return (
                      <div
                        key={`${track.id}-${index}`}
                        className="pointer-events-none absolute bottom-1 top-1 rounded-[3px] opacity-85"
                        style={{
                          left: `${Math.max(0, leftPct)}%`,
                          width: `${Math.max(0.15, widthPct)}%`,
                          minWidth: `${MIN_EVENT_WIDTH_PX}px`,
                          backgroundColor: event.color,
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            ))}

            {playheadPos !== null && timelineRef.current && (() => {
              const rect = timelineRef.current.getBoundingClientRect();
              const laneWidth = rect.width - TRACK_LABEL_WIDTH;
              const ratio = (playheadPos - viewStart) / totalWindow;
              const left = TRACK_LABEL_WIDTH + ratio * laneWidth;

              return (
                <div
                  className="pointer-events-none absolute bottom-0 top-0 z-20 w-px bg-destructive/70"
                  style={{ left: `${left}px` }}
                />
              );
            })()}
          </div>

          {playheadPos !== null && (
            <div className="pointer-events-none flex border-t border-border bg-muted/30">
              <div className="w-[110px] shrink-0 border-r border-border" />
              <div className="flex-1 px-2 py-0.5 text-center">
                <span className="font-mono text-[10px] text-muted-foreground">{formatTime(playheadPos)}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {hoveredEvent && (
        <div
          className="pointer-events-none fixed z-50 animate-in fade-in-0 zoom-in-95 duration-100"
          style={{
            left: Math.min(hoveredEvent.x + 12, window.innerWidth - (hoveredEvent.event.imageUrl ? 340 : 260)),
            top: hoveredEvent.y - 10,
            transform: "translateY(-100%)",
          }}
        >
          <div className={`space-y-1 rounded-lg border border-border bg-popover px-3 py-2 shadow-lg ${hoveredEvent.event.imageUrl ? "max-w-[320px]" : "max-w-[240px]"}`}>
            {hoveredEvent.event.imageUrl && (
              <div className="mb-1.5 overflow-hidden rounded-md border border-border">
                <img
                  src={hoveredEvent.event.imageUrl}
                  alt="Screenshot preview"
                  className="h-auto w-full object-cover"
                  style={{ maxHeight: "180px" }}
                  loading="eager"
                />
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: hoveredEvent.event.color }} />
              <span className="truncate text-xs font-semibold text-foreground">{hoveredEvent.event.label}</span>
            </div>
            {hoveredEvent.event.detail && (
              <p className="truncate pl-4 text-[10px] text-muted-foreground">{hoveredEvent.event.detail}</p>
            )}
            <div className="pl-4 font-mono text-[10px] text-muted-foreground">
              {formatTime(hoveredEvent.event.start)} → {formatTime(hoveredEvent.event.end)}
            </div>
            <div className="pl-4 text-[10px] text-muted-foreground">
              Duration: {formatDuration(hoveredEvent.event.end - hoveredEvent.event.start)}
            </div>
            {hoveredEvent.event.imageUrl && (
              <div className="pl-4 text-[10px] font-medium text-primary">
                🖱 Click to open full size
              </div>
            )}
          </div>
        </div>
      )}

      {tracks.length > 0 && (
        <div className="flex flex-wrap gap-3 px-1 text-[10px] text-muted-foreground">
          {tracks.map((track) => (
            <span key={track.id} className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm" style={{ backgroundColor: track.color }} />
              {track.label} ({track.events.length})
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
