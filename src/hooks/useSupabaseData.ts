import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { isDeviceOnline } from "@/lib/deviceStatus";

export function useDevices() {
  return useQuery({
    queryKey: ["devices"],
    refetchInterval: 60_000, // "online" is judged from last_seen, so old rows would count as offline
    queryFn: async () => {
      const { data, error } = await supabase
        .from("devices")
        .select("*")
        .order("last_seen", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useEvents(type?: string, limit = 500) {
  return useQuery({
    queryKey: ["events", type, limit],
    queryFn: async () => {
      let query = supabase
        .from("events")
        .select("*")
        .order("ts", { ascending: false })
        .limit(limit);
      if (type && type !== "all") {
        query = query.eq("type", type);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
  });
}

export function useAlerts(showResolved = false) {
  return useQuery({
    queryKey: ["alerts", showResolved],
    queryFn: async () => {
      let query = supabase
        .from("alerts")
        .select("*")
        .order("ts", { ascending: false });
      if (!showResolved) {
        query = query.eq("resolved", false);
      }
      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
  });
}

export function useScreenshots() {
  return useQuery({
    queryKey: ["screenshots"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("screenshots")
        .select("*")
        .order("ts", { ascending: false })
        .limit(24);
      if (error) throw error;
      // Rows only: images are fetched on demand through the audited evidence-url function.
      return data ?? [];
    },
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: ["profiles"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("profiles")
        .select("*")
        .order("username");
      if (error) throw error;
      return data;
    },
  });
}

export function useSettings() {
  return useQuery({
    queryKey: ["settings"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("settings")
        .select("*")
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

export function useDashboardStats() {
  return useQuery({
    queryKey: ["dashboard-stats"],
    queryFn: async () => {
      const [devicesRes, alertsRes] = await Promise.all([
        supabase.from("devices").select("status, last_seen"),
        supabase.from("alerts").select("id, severity").eq("resolved", false),
      ]);
      if (devicesRes.error) throw devicesRes.error;
      if (alertsRes.error) throw alertsRes.error;
      const devices = devicesRes.data ?? [];
      const onlineDevices = devices.filter((d) => isDeviceOnline(d)).length;
      const alerts = alertsRes.data ?? [];
      const criticalAlerts = alerts.filter((a) => a.severity === "critical").length;

      return {
        onlineDevices,
        totalDevices: devices.length,
        activeAlerts: alerts.length,
        criticalAlerts,
      };
    },
  });
}
