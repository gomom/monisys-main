import { useState, useEffect, useCallback, useRef } from "react";
import { supabase } from "@/integrations/supabase/client";
import { ONLINE_WINDOW_MS } from "@/lib/deviceStatus";
import { serverNow } from "@/lib/serverClock";

export type ComputedStatus = "active" | "idle" | "offline";

export interface DeviceStatusInfo {
  device_id: string;
  status: ComputedStatus;
  last_seen: string | null;
  last_activity: string | null;
  last_app: string | null;
}

const ACTIVE_THRESHOLD_MS = 2 * 60 * 1000;   // 2 minutes
const REFRESH_INTERVAL_MS = 12 * 1000;         // 12 seconds

/**
 * Offline follows the shared rule (lib/deviceStatus.ts): no check-in for 3 minutes, by the server's
 * clock. Event times come from the device's own clock, so they only tell active from idle.
 */
export function computeStatus(
  lastActivityTs: number | null,
  lastSeenTs: number | null,
  now: number
): ComputedStatus {
  if (!lastSeenTs || now - lastSeenTs > ONLINE_WINDOW_MS) return "offline";

  const sinceActivity = lastActivityTs ? now - lastActivityTs : Infinity;
  if (sinceActivity <= ACTIVE_THRESHOLD_MS) return "active";
  
  return "idle";
}

export function useDeviceStatuses() {
  const [statuses, setStatuses] = useState<Record<string, DeviceStatusInfo>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const mountedRef = useRef(true);

  const fetchStatuses = useCallback(async () => {
    try {
      const windowStart = Math.floor((serverNow() - ONLINE_WINDOW_MS) / 1000);

      const [activityRes, devicesRes] = await Promise.all([
        supabase
          .from("events")
          .select("device_id, ts, type, data")
          .in("type", ["app_usage", "file", "web_activity", "screenshot", "idle_end"])
          .gte("ts", windowStart)
          .order("ts", { ascending: false })
          .limit(500),
        supabase
          .from("devices")
          .select("device_id, last_seen"),
      ]);

      if (activityRes.error) throw activityRes.error;
      if (devicesRes.error) throw devicesRes.error;
      const activityEvents = activityRes.data ?? [];
      const devices = devicesRes.data ?? [];
      const now = serverNow(); // after the answers, which also set the server time

      // Latest activity per device
      const latestActivity: Record<string, { ts: number; app: string | null }> = {};
      for (const evt of activityEvents) {
        if (!latestActivity[evt.device_id]) {
          const d = evt.data as Record<string, unknown> | null;
          latestActivity[evt.device_id] = {
            ts: evt.ts,
            app: d ? String(d.app_name || d.name || d.app || d.title || "") : null,
          };
        }
      }

      const result: Record<string, DeviceStatusInfo> = {};
      for (const { device_id, last_seen } of devices) {
        const activity = latestActivity[device_id];
        const actTs = activity ? activity.ts * 1000 : null;
        const seenTs = last_seen ? new Date(last_seen).getTime() || null : null;
        result[device_id] = {
          device_id,
          status: computeStatus(actTs, seenTs, now),
          last_seen: seenTs ? new Date(seenTs).toISOString() : null,
          last_activity: actTs ? new Date(actTs).toISOString() : null,
          last_app: activity?.app || null,
        };
      }

      if (mountedRef.current) {
        setStatuses(result);
        setError(null);
        setLoading(false);
      }
    } catch (err) {
      console.error("Failed to fetch device statuses:", err);
      if (mountedRef.current) {
        // Old statuses would keep saying "active"; pages fall back to the last check-in they know.
        setStatuses({});
        setError(err);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatuses();

    const interval = setInterval(fetchStatuses, REFRESH_INTERVAL_MS);

    // Realtime subscriptions
    const channel = supabase
      .channel("device-status-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "events" }, () => {
        fetchStatuses();
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "devices" }, () => {
        fetchStatuses();
      })
      .subscribe();

    return () => {
      mountedRef.current = false;
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [fetchStatuses]);

  return { statuses, loading, error, refetch: fetchStatuses };
}

export function getStatusColor(status: ComputedStatus) {
  switch (status) {
    case "active": return "bg-emerald-500";
    case "idle": return "bg-amber-500";
    case "offline": return "bg-muted-foreground";
  }
}

export function getStatusBadgeClasses(status: ComputedStatus) {
  switch (status) {
    case "active": return "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/20";
    case "idle": return "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/20";
    case "offline": return "bg-muted text-muted-foreground border-border";
  }
}

export function getStatusLabel(status: ComputedStatus) {
  return status.charAt(0).toUpperCase() + status.slice(1);
}
