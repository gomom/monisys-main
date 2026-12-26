import { BookOpen, Camera, ScrollText, Settings, ShieldCheck, UserRound, Users } from "lucide-react";
import { dedupeByUrl, MONITORING_NAV_SECTIONS, navItemAllowed, type NavItem, type NavSection } from "@/components/layout/navConfig";
import { canViewMonitoring, isStaff } from "@/lib/roles";

const SETTINGS: NavItem = { title: "Settings", url: "/admin", icon: Settings };
const USERS: NavItem = { title: "Users", url: "/users", icon: Users, feature: "Users" };
const DOCS: NavItem = { title: "Docs", url: "/docs", icon: BookOpen, feature: "System Overview & Docs" };
const RETENTION: NavItem = { title: "Screenshots & retention", url: "/admin/evidence", icon: Camera };
const AUDIT: NavItem = { title: "Audit Log", url: "/admin/audit", icon: ScrollText };
const POLICIES: NavItem = { title: "DLP Policies", url: "/admin/policies", icon: ShieldCheck };
const LOGS: NavItem = { title: "System logs", url: "/admin/system-status", icon: ScrollText };
const MINE: NavItem = { title: "My activity", url: "/me", icon: UserRound };

function managementItems(roles: readonly string[]): NavItem[] {
  if (roles.includes("admin")) return [SETTINGS, USERS, DOCS];
  const items: NavItem[] = [];
  if (roles.includes("manager")) items.push(USERS, DOCS, RETENTION);
  if (roles.includes("auditor")) items.push(AUDIT, POLICIES, LOGS);
  else if (roles.includes("analyst")) items.push(POLICIES);
  return items;
}

/**
 * The entries this account's roles and plan allow: the same rules as the current sidebar
 * (src/components/layout/AppSidebar.tsx), so change both together. Links only; the routes and the
 * database enforce access.
 */
export function buildNav(roles: readonly string[], license: Parameters<typeof navItemAllowed>[1], hasOwnActivity: boolean): NavSection[] {
  const sections: NavSection[] = [
    { label: "Personal", items: !isStaff(roles) || hasOwnActivity ? [MINE] : [] },
    ...(canViewMonitoring(roles) ? MONITORING_NAV_SECTIONS : []),
    { label: "Management", items: managementItems(roles) },
  ];
  const seen = new Set<string>();
  return sections
    .map((s) => ({ label: s.label, items: dedupeByUrl(s.items.filter((i) => navItemAllowed(i, license)), seen) }))
    .filter((s) => s.items.length > 0);
}
