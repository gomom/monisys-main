import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { myProfileSchema } from "@/lib/selfMonitoring";

/** The caller's own employee record (self-monitoring), or null when the account is not linked. */
export function useMyProfile() {
  const { session, profile } = useAuth();
  return useQuery({
    queryKey: ["my-profile", session?.user.id ?? null],
    enabled: !!session && profile?.status === "approved",
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_profile");
      if (error) throw error;
      return myProfileSchema.parse(data ?? null);
    },
  });
}
