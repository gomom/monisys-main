import { useMutation, type UseMutationResult, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { type AlertUpdate, updateAlerts } from "@/lib/updateAlerts";
import { errorMessage, plural } from "../format";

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

interface AlertChange { ids: readonly string[]; resolved: boolean; undoable?: boolean }

/**
 * Resolves or reopens alerts and tells the user what happened. The messages belong to the mutation,
 * not to a mutate() call: those callbacks are skipped once the page is left, and Undo outlives it.
 */
export function useUpdateAlerts() {
  const queryClient = useQueryClient();
  const mutation: UseMutationResult<AlertUpdate, Error, AlertChange> = useMutation({
    mutationFn: ({ ids, resolved }: AlertChange) => updateAlerts(ids, resolved),
    onSuccess: ({ changed, requested, error }, { resolved, undoable = true }) => {
      const verb = resolved ? "resolved" : "reopened";
      const undo = undoable && changed.length
        ? { action: { label: "Undo", onClick: () => mutation.mutate({ ids: changed, resolved: !resolved, undoable: false }) } } : {};
      if (error) toast.error(`${changed.length} of ${requested} ${verb}: ${errorMessage(error)}`, undo);
      else if (changed.length === 0) toast.warning(`Nothing was ${verb}. Someone may have changed ${requested === 1 ? "it" : "them"} already.`);
      else if (changed.length < requested) toast.warning(`${changed.length} of ${requested} ${verb}. The others had already changed.`, undo);
      else toast.success(`${plural(changed.length, "alert")} ${verb}`, undo);
    },
    onError: (e, { resolved }) => toast.error(`Alerts were not ${resolved ? "resolved" : "reopened"}: ${errorMessage(e)}`),
    onSettled: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: [LIST_KEY] }),
      queryClient.invalidateQueries({ queryKey: [COUNT_KEY] }),
    ]),
  });
  return mutation;
}
