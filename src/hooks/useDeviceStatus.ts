

import { useState, useEffect, useCallback, useRef, useId } from "react";
import { supabase } from "@/integrations/supabase/client";

export type ComputedStatus = "active" | "idle" | "offline";

export interface DeviceStatusInfo {
  device_id: string;
  status: ComputedStatus;
  last_seen: string | null;
  last_activity: string | null;
  last_app: string | null;
}

const ACTIVE_THRESHOLD_MS = 2 * 60 * 1000;   // 2 minutes
const OFFLINE_THRESHOLD_MS = 5 * 60 * 1000;   // 5 minutes
const REFRESH_INTERVAL_MS = 12 * 1000;         // 12 seconds

export function computeStatus(
  lastActivityTs: number | null,
  lastHeartbeatTs: number | null,
  now: number
): ComputedStatus {
  const lastSeen = Math.max(lastActivityTs ?? 0, lastHeartbeatTs ?? 0);
  if (lastSeen === 0) return "offline";
  
  const sinceLastSeen = now - lastSeen;
  if (sinceLastSeen > OFFLINE_THRESHOLD_MS) return "offline";
  
  const sinceActivity = lastActivityTs ? now - lastActivityTs : Infinity;
  if (sinceActivity <= ACTIVE_THRESHOLD_MS) return "active";
  
  return "idle";
}

export function useDeviceStatuses() {
  const [statuses, setStatuses] = useState<Record<string, DeviceStatusInfo>>({});
  const [loading, setLoading] = useState(true);
  const mountedRef = useRef(true);
  const channelId = useId();

  const fetchStatuses = useCallback(async () => {
    try {
      const now = Date.now();
      const fiveMinAgo = Math.floor((now - OFFLINE_THRESHOLD_MS) / 1000);

      // Fetch latest activity event per device and latest heartbeat per device
      const [activityRes, heartbeatRes, devicesRes] = await Promise.all([
        supabase
          .from("events")
          .select("device_id, ts, type, data")
          .in("type", ["app_usage", "file", "web_activity", "screenshot", "idle_end"])
          .gte("ts", fiveMinAgo)
          .order("ts", { ascending: false })
          .limit(500),
        supabase
          .from("events")
          .select("device_id, ts")
          .eq("type", "heartbeat")
          .gte("ts", fiveMinAgo)
          .order("ts", { ascending: false })
          .limit(200),
        supabase
          .from("devices")
          .select("device_id, last_seen"),
      ]);

      const activityEvents = activityRes.data ?? [];
      const heartbeats = heartbeatRes.data ?? [];
      const devices = devicesRes.data ?? [];

      // Build maps: latest activity and heartbeat per device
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

      const latestHeartbeat: Record<string, number> = {};
      for (const hb of heartbeats) {
        if (!latestHeartbeat[hb.device_id]) {
          latestHeartbeat[hb.device_id] = hb.ts;
        }
      }

      // Compute status for all known devices
      const allDeviceIds = new Set<string>();
      devices.forEach((d) => allDeviceIds.add(d.device_id));
      Object.keys(latestActivity).forEach((id) => allDeviceIds.add(id));
      Object.keys(latestHeartbeat).forEach((id) => allDeviceIds.add(id));

      const result: Record<string, DeviceStatusInfo> = {};
      for (const deviceId of allDeviceIds) {
        const actTs = latestActivity[deviceId]?.ts ? latestActivity[deviceId].ts * 1000 : null;
        const hbTs = latestHeartbeat[deviceId] ? latestHeartbeat[deviceId] * 1000 : null;
        
        // Also consider device.last_seen
        const deviceRow = devices.find((d) => d.device_id === deviceId);
        const deviceLastSeen = deviceRow?.last_seen ? new Date(deviceRow.last_seen).getTime() : null;
        const effectiveHb = Math.max(hbTs ?? 0, deviceLastSeen ?? 0) || null;

        const status = computeStatus(actTs, effectiveHb, now);
        const lastSeen = Math.max(actTs ?? 0, effectiveHb ?? 0);

        result[deviceId] = {
          device_id: deviceId,
          status,
          last_seen: lastSeen ? new Date(lastSeen).toISOString() : null,
          last_activity: actTs ? new Date(actTs).toISOString() : null,
          last_app: latestActivity[deviceId]?.app || null,
        };
      }

      if (mountedRef.current) {
        setStatuses(result);
        setLoading(false);
      }
    } catch (err) {
      console.error("Failed to fetch device statuses:", err);
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchStatuses();

    const interval = setInterval(fetchStatuses, REFRESH_INTERVAL_MS);

    // Realtime subscriptions
    const channel = supabase
      .channel(`device-status-${channelId}`)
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

  return { statuses, loading, refetch: fetchStatuses };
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
