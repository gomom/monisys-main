// Licensing rules shared by edge functions and the SPA (src/lib/license-config.ts re-exports).
// Pure TS, no Deno/DOM APIs. Validity semantics must match public.license_is_valid() in SQL.

export const LICENSE_PLANS = ["starter", "pro", "enterprise"] as const;
export type LicensePlan = (typeof LICENSE_PLANS)[number];

export const LICENSE_STATUSES = ["active", "trial", "expired", "suspended"] as const;
export type LicenseStatus = (typeof LICENSE_STATUSES)[number];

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
  | "Agent API Docs";

const STARTER: FeatureKey[] = [
  "Dashboard",
  "Users",
  "Activity Timeline",
  "App & Web Monitoring",
  "Alerts",
  "Sessions",
  "Admin Panel",
  "Devices",
];

const PRO: FeatureKey[] = [
  ...STARTER,
  "Productivity Analytics",
  "Screenshots",
  "Reports",
  "File Activity",
  "USB Activity",
  "System Overview & Docs",
  "Agent API Docs",
];

export const PLAN_FEATURES: Record<LicensePlan, readonly FeatureKey[]> = {
  starter: STARTER,
  pro: PRO,
  enterprise: PRO,
};

export function isLicensePlan(v: unknown): v is LicensePlan {
  return typeof v === "string" && (LICENSE_PLANS as readonly string[]).includes(v);
}

export function isLicenseStatus(v: unknown): v is LicenseStatus {
  return typeof v === "string" && (LICENSE_STATUSES as readonly string[]).includes(v);
}

export interface LicenseValidityInput {
  status: string;
  expires_at: string | null;
  trial_ends_at: string | null;
}

/** Fail closed: missing license, unknown status, or unparseable dates are invalid. */
export function isLicenseValid<T extends LicenseValidityInput>(
  license: T | null | undefined,
  now: Date = new Date(),
): license is T {
  if (!license) return false;
  const notPast = (iso: string | null): boolean => {
    if (iso === null) return true;
    const t = Date.parse(iso);
    return Number.isFinite(t) && t > now.getTime();
  };
  if (license.status === "trial") return notPast(license.trial_ends_at);
  if (license.status === "active") return notPast(license.expires_at);
  return false;
}

/** Unknown plans get no features. */
export function isPlanFeatureEnabled(plan: string | null | undefined, feature: FeatureKey): boolean {
  return isLicensePlan(plan) && PLAN_FEATURES[plan].includes(feature);
}

/** Agent event types that are only stored when the plan includes the feature. */
export const EVENT_TYPE_FEATURE: Readonly<Record<string, FeatureKey>> = {
  screenshot: "Screenshots",
  usb: "USB Activity",
  file: "File Activity",
};

export function filterEventsByPlan<T extends { type: string }>(
  events: readonly T[],
  plan: string,
): { allowed: T[]; skipped: Record<string, number> } {
  const allowed: T[] = [];
  const skipped: Record<string, number> = {};
  for (const e of events) {
    const feature = EVENT_TYPE_FEATURE[e.type];
    if (feature && !isPlanFeatureEnabled(plan, feature)) {
      skipped[e.type] = (skipped[e.type] ?? 0) + 1;
    } else {
      allowed.push(e);
    }
  }
  return { allowed, skipped };
}

// ---- Devices per subscription. The limit itself is enforced by public.enforce_device_limit().

/** What agent-ingest answers (HTTP 402) when the database refused a new device; null for anything else. */
export function deviceRefusal(
  err: { code?: string; hint?: string | null; message?: string } | null | undefined,
): { error: string; code: "device_limit" | "license_inactive" } | null {
  if (!err || err.code !== "23514") return null;
  if (err.hint === "device_limit") return { error: err.message || "Device limit reached", code: "device_limit" };
  if (err.hint === "license_inactive") return { error: "License inactive", code: "license_inactive" };
  return null;
}

export type DeviceUsageState = "ok" | "full" | "over" | "unknown";

/** Where a company stands against its device limit, for the console. */
export function deviceUsageState(used: number, max: number | null | undefined): DeviceUsageState {
  if (max === null || max === undefined || !Number.isFinite(max) || !Number.isFinite(used)) return "unknown";
  return used > max ? "over" : used === max ? "full" : "ok";
}

// ---- Vendor-issued license keys: XXXXX-XXXXX-XXXXX-XXXXX (Crockford base32, 100 bits).
export const LICENSE_KEY_PATTERN = /^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/;
const KEY_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // 32 symbols, no I/L/O/U

/** Same normalization as public.activate_license(): strip whitespace, uppercase. */
export function normalizeLicenseKey(raw: string): string {
  return raw.replace(/\s/g, "").toUpperCase();
}

/** `randomBytes` must return cryptographically secure bytes (crypto.getRandomValues). */
export function formatLicenseKey(randomBytes: Uint8Array): string {
  if (randomBytes.length < 20) throw new Error("need at least 20 random bytes");
  let out = "";
  for (let i = 0; i < 20; i++) {
    if (i > 0 && i % 5 === 0) out += "-";
    out += KEY_ALPHABET[randomBytes[i] & 31]; // 256 % 32 === 0, so no modulo bias
  }
  return out;
}
