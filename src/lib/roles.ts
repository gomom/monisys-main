/**
 * Console roles.
 * - Monitoring roles see monitoring data, each within its own scope (enforced by RLS and the API).
 *   Mirrors public.can_view_monitoring() (supabase/migrations/20261201101100_k8_open_items.sql).
 * - Auditors are staff but see governance only: audit log, DLP policies, configuration.
 * - The employee role only has the self-monitoring portal (/me).
 */
export const MONITORING_ROLES = ["admin", "manager", "viewer", "analyst"] as const;
export const STAFF_ROLES = [...MONITORING_ROLES, "auditor"] as const;
export type AppRole = (typeof STAFF_ROLES)[number] | "employee";

export const ROLE_OPTIONS: { value: AppRole; label: string; description: string }[] = [
  { value: "admin", label: "Admin", description: "Everything in the company, including settings" },
  { value: "manager", label: "Manager", description: "Monitoring data for the whole company or one department" },
  { value: "viewer", label: "Viewer", description: "Read-only monitoring data for the whole company or one department" },
  { value: "analyst", label: "Analyst", description: "Analytics and DLP policies" },
  { value: "auditor", label: "Auditor", description: "Audit log, DLP policies and configuration; no monitoring data" },
  { value: "employee", label: "Employee", description: "Only their own activity (My activity); link the account to an employee in Organization" },
];

export function isStaff(roles: readonly string[]): boolean {
  return roles.some((r) => (STAFF_ROLES as readonly string[]).includes(r));
}

export function canViewMonitoring(roles: readonly string[]): boolean {
  return roles.some((r) => (MONITORING_ROLES as readonly string[]).includes(r));
}

/** Pages for staff without monitoring access (auditors); other pages redirect to the audit log. */
export const GOVERNANCE_PATHS = ["/admin/audit", "/admin/policies", "/admin/system-status", "/me"] as const;

export function governanceAllowed(pathname: string): boolean {
  return GOVERNANCE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Where an account may go: null when the path is fine, else the page to redirect to.
 * UI convenience only; the database refuses the data anyway.
 */
export function roleRedirect(roles: readonly string[], pathname: string): string | null {
  if (canViewMonitoring(roles)) return null;
  if (isStaff(roles)) return governanceAllowed(pathname) ? null : "/admin/audit";
  return selfServiceAllowed(pathname) ? null : "/me";
}

/** Paths an account without a staff role may open; everything else redirects to /me. */
export const SELF_SERVICE_PATHS = ["/me"] as const;

export function selfServiceAllowed(pathname: string): boolean {
  return SELF_SERVICE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
