/**
 * Licensing Configuration
 * Defines which features are available per plan tier.
 */

export type LicensePlan = "starter" | "pro" | "enterprise";
export type LicenseStatus = "active" | "trial" | "expired" | "suspended";

export interface License {
  id: string;
  company_id: string;
  plan: LicensePlan;
  status: LicenseStatus;
  max_seats: number;
  expires_at: string | null;
  trial_ends_at: string | null;
  serial_key?: string | null;
  notes?: string | null;
}

export type FeatureKey =
  | "Dashboard"
  | "Users"
  | "Activity Timeline"
  | "App & Web Monitoring"
  | "Productivity Analytics"
  | "Screenshots"
  | "Reports"
  | "File Activity"
  | "USB Activity"
  | "Sessions"
  | "Alerts"
  | "Admin Panel"
  | "Devices"
  | "System Overview & Docs"
  | "Agent API Docs"
  | "Licenses";

export const PLAN_FEATURES: Record<LicensePlan, FeatureKey[]> = {
  starter: [
    "Dashboard",
    "Users",
    "Activity Timeline",
    "App & Web Monitoring",
    "Alerts",
    "Sessions",
    "Admin Panel",
    "Devices",
  ],
  pro: [
    "Dashboard",
    "Users",
    "Activity Timeline",
    "App & Web Monitoring",
    "Productivity Analytics",
    "Screenshots",
    "Reports",
    "File Activity",
    "USB Activity",
    "Sessions",
    "Alerts",
    "Admin Panel",
    "Devices",
    "System Overview & Docs",
    "Agent API Docs",
  ],
  enterprise: [
    "Dashboard",
    "Users",
    "Activity Timeline",
    "App & Web Monitoring",
    "Productivity Analytics",
    "Screenshots",
    "Reports",
    "File Activity",
    "USB Activity",
    "Sessions",
    "Alerts",
    "Admin Panel",
    "Devices",
    "System Overview & Docs",
    "Agent API Docs",
    "Licenses",
  ],
};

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

export function isLicenseValid(license: License | null): boolean {
  if (!license) return false;
  if (license.status === "expired" || license.status === "suspended") return false;
  if (license.status === "trial" && license.trial_ends_at) {
    return new Date(license.trial_ends_at) > new Date();
  }
  if (license.status === "active" && license.expires_at) {
    return new Date(license.expires_at) > new Date();
  }
  return true;
}

export function isPlanFeatureEnabled(plan: LicensePlan, feature: FeatureKey): boolean {
  return PLAN_FEATURES[plan]?.includes(feature) ?? false;
}
