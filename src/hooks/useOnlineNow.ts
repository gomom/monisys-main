import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { silentAgents } from "@/lib/deviceStatus";

const ALL = "__all__";

/** Live count and agents that stopped reporting, for the selected department (same 3-minute rule as Live monitoring). */
export function useOnlineNow(dept: string) {
  return useQuery({
    queryKey: ["dashboard-online", dept],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("live_status", { _department_id: dept === ALL ? null : dept });
      if (error) throw error;
      const rows = data ?? [];
      return { online: rows.filter((r) => r.status === "online").length, total: rows.length, silent: silentAgents(rows) };
    },
  });
}
