import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { isPlanFeatureEnabled, type FeatureKey } from "@/lib/license-config";

export interface MyLicense {
  hasLicense: boolean;
  plan: string | null;
  status: string | null;
  maxSeats: number | null;
  usedSeats: number;
  /** Devices this subscription allows (the company's own limit or its plan's); null without a license. */
  maxDevices: number | null;
  usedDevices: number;
  expiresAt: string | null;
  trialEndsAt: string | null;
  /** Server-computed (public.license_is_valid); the client never decides validity on its own. */
  isValid: boolean;
  isPlatformAdmin: boolean;
}

export const LICENSE_QUERY_KEY = ["my-license"] as const;

export function useLicense() {
  const { user, profile } = useAuth();
  return useQuery({
    queryKey: [...LICENSE_QUERY_KEY, user?.id ?? null, profile?.company_id ?? null],
    enabled: !!user,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000, // pick up expiry / operator changes in long-lived tabs
    queryFn: async (): Promise<MyLicense> => {
      const { data, error } = await supabase.rpc("get_my_license");
      if (error) throw new Error(error.message);
      const row = data?.[0];
      if (!row) throw new Error("License lookup returned no row");
      return {
        hasLicense: row.has_license,
        plan: row.plan,
        status: row.status,
        maxSeats: row.max_seats,
        usedSeats: Number(row.used_seats ?? 0),
        maxDevices: row.max_devices ?? null,
        usedDevices: Number(row.used_devices ?? 0),
        expiresAt: row.expires_at,
        trialEndsAt: row.trial_ends_at,
        isValid: row.is_valid === true,
        isPlatformAdmin: row.is_platform_admin === true,
      };
    },
  });
}

/** Feature check for UI gating. Unknown/missing license => disabled. */
export function useFeature(feature: FeatureKey): { enabled: boolean; loading: boolean } {
  const { data, isLoading } = useLicense();
  return { enabled: !!data?.isValid && isPlanFeatureEnabled(data.plan, feature), loading: isLoading };
}
