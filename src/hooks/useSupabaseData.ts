import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

// PostgreSQL LIKE uses \ as escape: \\ = literal \, \% = literal %
// We must double-escape backslashes so \appdata\ becomes \\appdata\\
// Paths always filtered (even for "opened" events) — e.g. AppData
const ALWAYS_BLOCKED_PATH_PATTERNS = [
  "%\\\\appdata\\\\%",
  "%/library/%",
  "%/caches/%",
];

// Paths only filtered for non-opened events
const NOISY_FILE_PATH_PATTERNS = [
  "%\\\\local storage\\\\%",
  "%\\\\session storage\\\\%",
  "%\\\\leveldb\\\\%",
  "%\\\\code cache\\\\%",
  "%\\\\service worker\\\\%",
  "%\\\\cache\\\\%",
  "%\\\\extensions\\\\%",
  "%/application support/google/chrome/%",
  "%/application support/firefox/%",
  "%/application support/microsoft edge/%",
  "%/tmp/%",
];

// Extensions to always exclude (applies to ALL actions including "opened")
const NOISY_EXTENSION_PATTERNS = [
  "%.tmp",
  "%.log",
  "%.etl",
  "%.part",
  "%.lnk",
  "%.swp",
  "%~$%",
  "%desktop.ini",
  "%Thumbs.db",
  "%.DS_Store",
];

const sanitizeSearchTerm = (value: string) =>
  value.trim().replace(/[,%()]/g, " ").replace(/\s+/g, " ");

const FILE_ACTION_ALIASES: Record<string, readonly string[]> = {
  created:    ["created", "Created", "file_created"],
  modified:   ["modified", "Modified", "file_modified"],
  deleted:    ["deleted", "Deleted", "file_deleted"],
  renamed:    ["renamed", "Renamed", "file_renamed"],
  opened:     ["opened", "Opened", "file_open", "file_opened"],
  uploaded:   ["uploaded", "Uploaded", "file_uploaded"],
  downloaded: ["downloaded", "Downloaded", "file_downloaded"],
};

const USB_TRANSFER_ACTION_ALIASES = {
  usb_copy_to: ["usb_copy_to", "usb_copy", "usb_copied"],
  usb_copy_from: ["usb_copy_from"],
  usb_deleted: ["usb_deleted", "usb_delete"],
} as const;

type CanonicalUsbTransferAction = keyof typeof USB_TRANSFER_ACTION_ALIASES;

const USB_TRANSFER_ACTION_LOOKUP: Record<string, CanonicalUsbTransferAction> =
  Object.entries(USB_TRANSFER_ACTION_ALIASES).reduce((acc, [canonical, aliases]) => {
    aliases.forEach((alias) => {
      acc[alias] = canonical as CanonicalUsbTransferAction;
    });
    return acc;
  }, {} as Record<string, CanonicalUsbTransferAction>);

const FILE_ACTION_LOOKUP = Object.entries(FILE_ACTION_ALIASES).reduce((acc, [canonical, aliases]) => {
  aliases.forEach((alias) => {
    acc[alias.toLowerCase()] = canonical;
  });
  return acc;
}, {} as Record<string, string>);

export function normalizeFileEventAction(value: unknown): string {
  const normalized = String(value ?? "").trim().toLowerCase();
  return FILE_ACTION_LOOKUP[normalized] ?? normalized;
}

function getFileActionFilterValues(action: string): string[] {
  const normalized = normalizeFileEventAction(action);
  return [...new Set(FILE_ACTION_ALIASES[normalized] ?? [normalized])];
}

export function normalizeUsbTransferAction(value: unknown): CanonicalUsbTransferAction | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  return USB_TRANSFER_ACTION_LOOKUP[normalized] ?? null;
}

export function useDevices() {
  return useQuery({
    queryKey: ["devices"],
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

type FileEventsPageOptions = {
  page: number;
  pageSize?: number;
  search?: string;
  actionFilter?: string[];
  deviceFilter?: string[];
  userFilter?: string[];
  dateFrom?: Date;
  dateTo?: Date;
};

export function useFileEventsPage({
  page,
  pageSize = 25,
  search = "",
  actionFilter = [],
  deviceFilter = [],
  userFilter = [],
  dateFrom,
  dateTo,
}: FileEventsPageOptions) {
  return useQuery({
    queryKey: [
      "file-events-page",
      page,
      pageSize,
      search,
      actionFilter,
      deviceFilter,
      userFilter,
      dateFrom?.toISOString() ?? null,
      dateTo?.toISOString() ?? null,
    ],
    queryFn: async () => {
      let query = supabase
        .from("events")
        .select("*", { count: "exact" })
        .eq("type", "file")
        .order("ts", { ascending: false });

      // Always block AppData etc. for ALL actions
      for (const pattern of ALWAYS_BLOCKED_PATH_PATTERNS) {
        query = query.or(`data->>path.is.null,data->>path.not.ilike.${pattern}`);
        query = query.or(`data->>file_path.is.null,data->>file_path.not.ilike.${pattern}`);
      }

      for (const pattern of NOISY_FILE_PATH_PATTERNS) {
        // Allow noisy paths through for "opened" events (Office temp files are the only trace)
        query = query.or(`data->>action.eq.opened,data->>path.not.ilike.${pattern},data->>path.is.null`);
      }
      // Only filter file_path when it's not null to avoid excluding rows where file_path is absent
      for (const pattern of NOISY_FILE_PATH_PATTERNS) {
        query = query.or(`data->>file_path.is.null,data->>file_path.not.ilike.${pattern}`);
      }

      // Always filter noisy extensions (applies to ALL actions including "opened")
      for (const ext of NOISY_EXTENSION_PATTERNS) {
        query = query.or(`data->>path.is.null,data->>path.not.ilike.${ext}`);
        query = query.or(`data->>file_path.is.null,data->>file_path.not.ilike.${ext}`);
      }

      const cleanedSearch = sanitizeSearchTerm(search);
      if (cleanedSearch) {
        query = query.or([
          `username.ilike.%${cleanedSearch}%`,
          `device_id.ilike.%${cleanedSearch}%`,
          `data->>path.ilike.%${cleanedSearch}%`,
          `data->>file_path.ilike.%${cleanedSearch}%`,
          `data->>file_name.ilike.%${cleanedSearch}%`,
          `data->>message.ilike.%${cleanedSearch}%`,
          `data->>old_name.ilike.%${cleanedSearch}%`,
        ].join(","));
      }

      const resolvedActionFilters = [...new Set(actionFilter.flatMap(getFileActionFilterValues))];

      if (resolvedActionFilters.length === 1) {
        query = query.filter("data->>action", "eq", resolvedActionFilters[0]);
      } else if (resolvedActionFilters.length > 1) {
        query = query.filter("data->>action", "in", `(${resolvedActionFilters.join(",")})`);
      }

      if (deviceFilter.length > 0) {
        query = query.in("device_id", deviceFilter);
      }

      if (userFilter.length > 0) {
        query = query.in("username", userFilter);
      }

      if (dateFrom) {
        query = query.gte("ts", Math.floor(dateFrom.getTime() / 1000));
      }

      if (dateTo) {
        const end = new Date(dateTo);
        end.setHours(23, 59, 59, 999);
        query = query.lte("ts", Math.floor(end.getTime() / 1000));
      }

      const from = page * pageSize;
      const to = from + pageSize - 1;
      const { data, error, count } = await query.range(from, to);

      if (error) throw error;

      return {
        data: data ?? [],
        count: count ?? 0,
      };
    },
    placeholderData: (previousData) => previousData,
  });
}

// ─── USB File Transfers (server-side pagination) ───
export type UsbTransfersPageOptions = {
  page: number;
  pageSize?: number;
  search?: string;
  dirFilter?: "all" | CanonicalUsbTransferAction;
};

export function useUsbTransfersPage({
  page,
  pageSize = 25,
  search = "",
  dirFilter = "all",
}: UsbTransfersPageOptions) {
  return useQuery({
    queryKey: ["usb-transfers-page", page, pageSize, search, dirFilter],
    queryFn: async () => {
      let query = supabase
        .from("events")
        .select("*", { count: "exact" })
        .eq("type", "file")
        .order("ts", { ascending: false });

      const actionValues = dirFilter === "all"
        ? [...new Set(Object.values(USB_TRANSFER_ACTION_ALIASES).flat())]
        : USB_TRANSFER_ACTION_ALIASES[dirFilter];

      if (actionValues.length === 1) {
        query = query.filter("data->>action", "eq", actionValues[0]);
      } else {
        const values = actionValues.map((value) => `"${value}"`).join(",");
        query = query.filter("data->>action", "in", `(${values})`);
      }

      const cleanedSearch = sanitizeSearchTerm(search);
      if (cleanedSearch) {
        query = query.or([
          `username.ilike.%${cleanedSearch}%`,
          `device_id.ilike.%${cleanedSearch}%`,
          `data->>path.ilike.%${cleanedSearch}%`,
          `data->>file_path.ilike.%${cleanedSearch}%`,
          `data->>file_name.ilike.%${cleanedSearch}%`,
          `data->>usb_device_name.ilike.%${cleanedSearch}%`,
        ].join(","));
      }

      const from = page * pageSize;
      const to = from + pageSize - 1;
      const { data, error, count } = await query.range(from, to);

      if (error) throw error;

      return {
        data: data ?? [],
        count: count ?? 0,
      };
    },
    placeholderData: (previousData) => previousData,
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
      return data;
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

export function useMonitoredShares() {
  return useQuery({
    queryKey: ["monitored-shares"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("monitored_shares")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useDashboardStats() {
  return useQuery({
    queryKey: ["dashboard-stats"],
    queryFn: async () => {
      const [devicesRes, alertsRes, eventsRes] = await Promise.all([
        supabase.from("devices").select("status"),
        supabase.from("alerts").select("id, severity").eq("resolved", false),
        supabase.from("events").select("id").limit(1),
      ]);
      const devices = devicesRes.data ?? [];
      const onlineDevices = devices.filter((d) => d.status === "online").length;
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
