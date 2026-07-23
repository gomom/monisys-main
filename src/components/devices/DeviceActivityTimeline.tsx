import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Loader2, Clock, CalendarIcon, ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { format, startOfDay, endOfDay, isToday, subDays, addDays, isFuture } from "date-fns";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

interface DeviceActivityTimelineProps {
  deviceId: string;
  /** How many hours back to show (default 24) */
  hours?: number;
}

interface TimelineSegment {
  start: number; // ms
  end: number;   // ms
  status: "active" | "idle" | "offline";
}

function formatTime(ms: number) {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDuration(ms: number) {
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const IDLE_GAP_MS = 2 * 60 * 1000; // 2 min gap = idle
const OFFLINE_GAP_MS = 5 * 60 * 1000; // 5 min gap = offline

export function DeviceActivityTimeline({ deviceId, hours = 24 }: DeviceActivityTimelineProps) {
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const isViewingToday = isToday(selectedDate);

  const dayStart = startOfDay(selectedDate).getTime();
  const dayEnd = isViewingToday ? Date.now() : endOfDay(selectedDate).getTime();
  const windowStartTs = Math.floor(dayStart / 1000);
  const windowEndTs = Math.floor(dayEnd / 1000);

  const { data: events, isLoading } = useQuery({
    queryKey: ["device-timeline-events", deviceId, format(selectedDate, "yyyy-MM-dd")],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("events")
        .select("ts, type")
        .eq("device_id", deviceId)
        .gte("ts", windowStartTs)
        .lte("ts", windowEndTs)
        .order("ts", { ascending: true })
        .limit(1000);
      if (error) throw error;
      return data;
    },
    refetchInterval: isViewingToday ? 30_000 : false,
  });

  const segments = useMemo(() => {
    if (!events || events.length === 0) return [];

    const timestamps = events.map((e) => e.ts * 1000).sort((a, b) => a - b);
    const result: TimelineSegment[] = [];

    let segStart = timestamps[0];
    let prevTs = timestamps[0];

    for (let i = 1; i < timestamps.length; i++) {
      const gap = timestamps[i] - prevTs;

      if (gap > OFFLINE_GAP_MS) {
        result.push({ start: segStart, end: prevTs, status: "active" });
        result.push({ start: prevTs, end: timestamps[i], status: "offline" });
        segStart = timestamps[i];
      } else if (gap > IDLE_GAP_MS) {
        result.push({ start: segStart, end: prevTs, status: "active" });
        result.push({ start: prevTs, end: timestamps[i], status: "idle" });
        segStart = timestamps[i];
      }
      prevTs = timestamps[i];
    }

    const lastTs = timestamps[timestamps.length - 1];
    result.push({ start: segStart, end: lastTs, status: "active" });

    if (isViewingToday) {
      const sinceLastEvent = Date.now() - lastTs;
      if (sinceLastEvent > OFFLINE_GAP_MS) {
        result.push({ start: lastTs, end: Date.now(), status: "offline" });
      } else if (sinceLastEvent > IDLE_GAP_MS) {
        result.push({ start: lastTs, end: Date.now(), status: "idle" });
      }
    }

    return result;
  }, [events, isViewingToday, selectedDate]);

  const totals = useMemo(() => {
    const t = { active: 0, idle: 0, offline: 0 };
    for (const seg of segments) {
      t[seg.status] += seg.end - seg.start;
    }
    return t;
  }, [segments]);

  const totalWindow = dayEnd - dayStart;

  if (isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const statusColor = {
    active: "bg-emerald-500",
    idle: "bg-amber-500",
    offline: "bg-muted-foreground/30",
  };

  const statusLabel = {
    active: "Active",
    idle: "Idle",
    offline: "Offline",
  };

  return (
    <div className="space-y-4">
      {/* Date picker */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={() => setSelectedDate((d) => subDays(d, 1))}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs font-medium">
                <CalendarIcon className="h-3.5 w-3.5" />
                {isViewingToday ? "Today" : format(selectedDate, "MMM d, yyyy")}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-auto p-0" align="center">
              <Calendar
                mode="single"
                selected={selectedDate}
                onSelect={(d) => d && setSelectedDate(d)}
                disabled={(date) => isFuture(date)}
                initialFocus
                className={cn("p-3 pointer-events-auto")}
              />
            </PopoverContent>
          </Popover>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            disabled={isViewingToday}
            onClick={() => setSelectedDate((d) => addDays(d, 1))}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {!isViewingToday && (
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setSelectedDate(new Date())}>
            Back to Today
          </Button>
        )}
      </div>

      {!events || events.length === 0 ? (
        <div className="rounded-lg border border-border p-6 text-center">
          <Clock className="h-6 w-6 text-muted-foreground/40 mx-auto mb-2" />
          <p className="text-sm text-muted-foreground">
            No activity recorded on {isViewingToday ? "today" : format(selectedDate, "MMM d, yyyy")}.
          </p>
        </div>
      ) : (
        <>
          {/* Summary stats */}
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-md bg-emerald-500/10 p-3">
              <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">
                {formatDuration(totals.active)}
              </p>
              <p className="text-xs text-muted-foreground">Active</p>
            </div>
            <div className="rounded-md bg-amber-500/10 p-3">
              <p className="text-lg font-bold text-amber-600 dark:text-amber-400">
                {formatDuration(totals.idle)}
              </p>
              <p className="text-xs text-muted-foreground">Idle</p>
            </div>
            <div className="rounded-md bg-muted p-3">
              <p className="text-lg font-bold text-muted-foreground">
                {formatDuration(totals.offline)}
              </p>
              <p className="text-xs text-muted-foreground">Offline</p>
            </div>
          </div>

          {/* Visual timeline bar */}
          <div className="space-y-2">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{formatTime(dayStart)}</span>
              <span className="font-medium text-foreground">
                {isViewingToday ? "Today's Timeline" : format(selectedDate, "EEEE, MMM d")}
              </span>
              <span>{formatTime(dayEnd)}</span>
            </div>
            <TooltipProvider delayDuration={100}>
              <div className="flex h-8 w-full rounded-md overflow-hidden border border-border bg-muted/30">
                {segments.map((seg, idx) => {
                  const widthPercent = ((seg.end - seg.start) / totalWindow) * 100;
                  if (widthPercent < 0.15) return null;
                  return (
                    <Tooltip key={idx}>
                      <TooltipTrigger asChild>
                        <div
                          className={cn(
                            statusColor[seg.status],
                            "h-full transition-opacity hover:opacity-80 cursor-default",
                            seg.status === "active" && "opacity-90"
                          )}
                          style={{ width: `${widthPercent}%`, minWidth: "2px" }}
                        />
                      </TooltipTrigger>
                      <TooltipContent side="top" className="text-xs space-y-0.5">
                        <p className="font-semibold">{statusLabel[seg.status]}</p>
                        <p>{formatTime(seg.start)} → {formatTime(seg.end)}</p>
                        <p className="text-muted-foreground">{formatDuration(seg.end - seg.start)}</p>
                      </TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
            </TooltipProvider>

            {/* Legend */}
            <div className="flex items-center gap-4 text-xs text-muted-foreground">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Active
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> Idle
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-muted-foreground/30" /> Offline
              </span>
            </div>
          </div>

          {/* Detailed segments list */}
          <div className="rounded-lg border border-border p-4 space-y-2">
            <h4 className="text-sm font-medium text-foreground flex items-center gap-2 mb-3">
              <Clock className="h-4 w-4 text-muted-foreground" />
              Activity Segments ({segments.length})
            </h4>
            <div className="max-h-[250px] overflow-y-auto space-y-1.5">
              {segments.map((seg, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={cn(
                        "h-2.5 w-2.5 rounded-full",
                        statusColor[seg.status]
                      )}
                    />
                    <Badge
                      variant="outline"
                      className={cn(
                        "text-[11px] border",
                        seg.status === "active"
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20"
                          : seg.status === "idle"
                          ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                          : "bg-muted text-muted-foreground border-border"
                      )}
                    >
                      {statusLabel[seg.status]}
                    </Badge>
                    <div className="text-xs">
                      <span className="text-foreground">{formatTime(seg.start)}</span>
                      <span className="text-muted-foreground mx-1.5">→</span>
                      <span className="text-foreground">{formatTime(seg.end)}</span>
                    </div>
                  </div>
                  <span className="text-xs font-medium text-muted-foreground">
                    {formatDuration(seg.end - seg.start)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
