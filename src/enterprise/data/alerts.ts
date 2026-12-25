import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { updateAlerts } from "@/lib/updateAlerts";

export type Alert = Tables<"alerts">;
export type AlertView = "open" | "resolved" | "all";

/** Newest rows loaded per view; the page says so when there are more. */
export const ALERT_LIMIT = 1000;
const REFRESH_MS = 60_000;

// Both keys start like the current version's, so a change in either one refreshes the other.
const LIST_KEY = "alerts-page";
const COUNT_KEY = "alerts";

async function countAlerts(resolved: boolean): Promise<number> {
  const { count, error } = await supabase.from("alerts").select("id", { count: "exact", head: true }).eq("resolved", resolved);
  if (error) throw error;
  if (count === null) throw new Error("The server did not return the number of alerts");
  return count;
}

export function useAlertCounts(enabled = true) {
  return useQuery({
    queryKey: [COUNT_KEY, "counts"],
    enabled,
    refetchInterval: REFRESH_MS,
    queryFn: async () => {
      const [open, resolved] = await Promise.all([countAlerts(false), countAlerts(true)]);
      return { open, resolved };
    },
  });
}

export function useAlertList(view: AlertView, enabled = true) {
  return useQuery({
    queryKey: [LIST_KEY, view],
    enabled,
    refetchInterval: REFRESH_MS,
    queryFn: async (): Promise<Alert[]> => {
      let query = supabase.from("alerts").select("*").order("ts", { ascending: false }).limit(ALERT_LIMIT);
      if (view !== "all") query = query.eq("resolved", view === "resolved");
      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
  });
}

export function useUpdateAlerts() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, resolved }: { ids: readonly string[]; resolved: boolean }) => updateAlerts(ids, resolved),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: [LIST_KEY] }),
      queryClient.invalidateQueries({ queryKey: [COUNT_KEY] }),
    ]),
  });
}
