import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/** The caller's company reporting preferences (time zone, first day of the week). */
export function useCompanyPrefs() {
  const { profile } = useAuth();
  const companyId = profile?.company_id ?? null;
  return useQuery({
    queryKey: ["company-prefs", companyId],
    enabled: !!companyId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("companies").select("id, timezone, week_start").eq("id", companyId as string).maybeSingle();
      if (error) throw error;
      return { timezone: data?.timezone ?? "UTC", weekStart: data?.week_start ?? 1 };
    },
  });
}
