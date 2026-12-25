import { supabase } from "@/integrations/supabase/client";

/** Ids travel in the request address, so large selections go in parts. */
export const ALERT_CHUNK = 100;

export interface AlertUpdate { changed: string[]; requested: number; error: unknown }

/**
 * Resolves or reopens alerts and reports exactly which rows changed: rows somebody else already
 * changed, or that this account may not change, are skipped by the database without an error.
 * Stops at the first failure; what was done before it is still reported.
 */
export async function updateAlerts(ids: readonly string[], resolved: boolean): Promise<AlertUpdate> {
  const unique = [...new Set(ids)];
  const changed: string[] = [];
  for (let i = 0; i < unique.length; i += ALERT_CHUNK) {
    const { data, error } = await supabase.from("alerts").update({ resolved })
      .in("id", unique.slice(i, i + ALERT_CHUNK)).eq("resolved", !resolved).select("id");
    if (error) return { changed, requested: unique.length, error };
    changed.push(...data.map((r) => r.id));
  }
  return { changed, requested: unique.length, error: null };
}

/** What to tell the user: success only when every requested alert really changed. */
export function describeAlertUpdate({ changed, requested, error }: AlertUpdate, resolved: boolean): { kind: "success" | "warning" | "error"; text: string } {
  const verb = resolved ? "resolved" : "reopened";
  if (error) {
    const reason = typeof error === "object" && "message" in error && typeof error.message === "string" && error.message ? error.message : "Something went wrong";
    return { kind: "error", text: requested === 1 ? `The alert was not ${verb}: ${reason}` : `${changed.length} of ${requested} alerts ${verb}: ${reason}` };
  }
  if (changed.length === 0) return { kind: "warning", text: `Nothing was ${verb}. It may have changed already, or your account may not change alerts.` };
  if (changed.length < requested) return { kind: "warning", text: `${changed.length} of ${requested} alerts ${verb}. The others were not changed.` };
  return { kind: "success", text: requested === 1 ? `Alert ${verb}` : `${requested} alerts ${verb}` };
}
