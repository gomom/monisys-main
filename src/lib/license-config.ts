/**
 * Licensing configuration for the UI. Rules (plans, features, validity) live in
 * supabase/functions/_shared/license.ts so the edge functions enforce the same thing.
 */
import { deviceUsageState, type LicensePlan, type LicenseStatus } from "../../supabase/functions/_shared/license";

export {
  LICENSE_PLANS,
  LICENSE_STATUSES,
  PLAN_FEATURES,
  isLicensePlan,
  isLicenseStatus,
  isLicenseValid,
  isPlanFeatureEnabled,
  deviceUsageState,
  normalizeLicenseKey,
  LICENSE_KEY_PATTERN,
} from "../../supabase/functions/_shared/license";
export type { LicensePlan, LicenseStatus, FeatureKey, DeviceUsageState } from "../../supabase/functions/_shared/license";

export const PLAN_LABELS: Record<LicensePlan, string> = {
  starter: "Starter",
  pro: "Pro",
  enterprise: "Enterprise",
};

export const PLAN_SEAT_DEFAULTS: Record<LicensePlan, number> = {
  starter: 5,
  pro: 25,
  enterprise: 9999,
};

export const MAX_DEVICES = 100_000;

/** "" → null (use the plan's limit); a whole number 1–100,000 → that number; anything else → undefined. */
export function parseDeviceLimit(raw: string): number | null | undefined {
  const s = raw.trim();
  if (s === "") return null;
  const n = Number(s);
  return /^\d+$/.test(s) && n >= 1 && n <= MAX_DEVICES ? n : undefined;
}

/** What to tell an admin about their device limit, or null while there is room. */
export function deviceLimitNotice(used: number, max: number | null | undefined): string | null {
  switch (deviceUsageState(used, max)) {
    case "full":
      return `All ${max} devices of your subscription are in use. New devices are refused until you remove one or upgrade.`;
    case "over":
      return `${used} devices are registered but your subscription allows ${max}. They keep working; new devices are refused until you are below ${max}.`;
    default:
      return null;
  }
}

export const PLAN_COLORS: Record<LicensePlan, string> = {
  starter: "bg-muted text-muted-foreground",
  pro: "bg-primary/10 text-primary",
  enterprise: "bg-accent text-accent-foreground",
};

export const STATUS_COLORS: Record<LicenseStatus, string> = {
  active: "bg-success/10 text-success",
  trial: "bg-warning/10 text-warning",
  expired: "bg-destructive/10 text-destructive",
  suspended: "bg-destructive/10 text-destructive",
};
