import { Camera, ChevronLeft, ScrollText, Settings, Shield, ShieldCheck, UserRound, Users, BookOpen } from "lucide-react";
import { NavLink } from "@/components/NavLink";
import { useLocation } from "react-router-dom";
import { useDevices } from "@/hooks/useSupabaseData";
import { useAuth } from "@/hooks/useAuth";
import { useMyProfile } from "@/hooks/useMyProfile";
import { canViewMonitoring, isStaff } from "@/lib/roles";
import { useBranding } from "@/hooks/useBranding";
import { useLicense } from "@/hooks/useLicense";
import { dedupeByUrl, MONITORING_NAV_SECTIONS, navItemAllowed, type NavItem } from "@/components/layout/navConfig";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";
import { isDeviceOnline } from "@/lib/deviceStatus";

const myNavItem: NavItem = { title: "My activity", url: "/me", icon: UserRound };

const adminNavItems: NavItem[] = [
  { title: "Settings", url: "/admin", icon: Settings },
];

// Governance pages for roles that are not admin/manager (admins reach them from /admin too).
const auditorNavItems: NavItem[] = [
  { title: "Audit Log", url: "/admin/audit", icon: ScrollText },
  { title: "DLP Policies", url: "/admin/policies", icon: ShieldCheck },
  // Auditors get only the Logs view of System Status (read-only).
  { title: "System logs", url: "/admin/system-status", icon: ScrollText },
];
const analystNavItems: NavItem[] = [
  { title: "DLP Policies", url: "/admin/policies", icon: ShieldCheck },
];

const managerNavItems: NavItem[] = [
  { title: "Users", url: "/users", icon: Users, feature: "Users" },
  { title: "Docs", url: "/docs", icon: BookOpen, feature: "System Overview & Docs" },
];
// Managers' own settings: screenshot policies, pauses and retention (admins reach it from Settings).
const managerOnlyNavItems: NavItem[] = [
  { title: "Screenshots & retention", url: "/admin/evidence", icon: Camera },
];

export function AppSidebar() {
  const { state, toggleSidebar } = useSidebar();
  const collapsed = state === "collapsed";
  const location = useLocation();
  const { data: devices } = useDevices();
  const { roles } = useAuth();
  const { branding } = useBranding();
  const { data: license } = useLicense();
  const allowed = (item: NavItem) => navItemAllowed(item, license);
  const isAdmin = roles.includes("admin");
  const isManager = roles.includes("manager");
  const isAuditor = roles.includes("auditor");
  const isAnalyst = roles.includes("analyst");
  const onlineCount = (devices ?? []).filter((d) => isDeviceOnline(d)).length;
  const staff = isStaff(roles);
  const monitoring = canViewMonitoring(roles);
  const me = useMyProfile();
  const showMine = !staff || !!me.data;
  // Plan-allowed sections, each destination once; empty sections are dropped.
  const seenUrls = new Set<string>();
  const monitoringSections = MONITORING_NAV_SECTIONS
    .map((section) => ({ label: section.label, items: dedupeByUrl(section.items.filter(allowed), seenUrls) }))
    .filter((section) => section.items.length > 0);

  const renderNavItem = (item: NavItem) => {
    const isActive = item.url === "/" ? location.pathname === "/" : location.pathname === item.url || location.pathname.startsWith(`${item.url}/`);
    return (
      <SidebarMenuItem key={item.title}>
        <SidebarMenuButton asChild isActive={isActive} tooltip={item.title}>
          <NavLink
            to={item.url}
            end={item.url === "/"}
            className="gap-3 rounded-lg px-3 py-2.5 text-sidebar-muted transition-all hover:text-sidebar-foreground hover:bg-sidebar-accent"
            activeClassName="bg-sidebar-accent text-sidebar-foreground font-medium"
          >
            <item.icon className="h-[18px] w-[18px] shrink-0" />
            {!collapsed && <span className="text-[13px]">{item.title}</span>}
          </NavLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  return (
    <Sidebar collapsible="icon" className="border-r-0">
      <SidebarHeader className="p-4">
        <div className="flex items-center gap-3">
          {branding.logo_url ? (
            <img src={branding.logo_url} alt="Logo" className="h-9 w-9 shrink-0 rounded-lg object-contain" />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary">
              <Shield className="h-5 w-5 text-primary-foreground" />
            </div>
          )}
          {!collapsed && (
            <div className="flex flex-col">
              <span className="text-sm font-bold text-sidebar-foreground tracking-tight">{branding.company_name || "Monitoring"}</span>
              <span className="text-[10px] text-sidebar-muted uppercase tracking-widest">System</span>
            </div>
          )}
          {!collapsed && (
            <button
              type="button"
              aria-label="Collapse sidebar"
              onClick={toggleSidebar}
              className="ml-auto rounded-md p-1 text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
        </div>
      </SidebarHeader>

      <SidebarContent className="px-2">
        {showMine && (
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>{renderNavItem(myNavItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        {monitoring && monitoringSections.map((section) => (
          <SidebarGroup key={section.label} className="py-1">
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] font-semibold text-sidebar-muted uppercase tracking-widest px-3">
                {section.label}
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu aria-label={section.label}>{section.items.map(renderNavItem)}</SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}

        {(isAdmin || isManager || isAuditor || isAnalyst) && (
          <SidebarGroup>
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] font-semibold text-sidebar-muted uppercase tracking-widest px-3">
                Management
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu>
                {isAdmin && adminNavItems.filter(allowed).map(renderNavItem)}
                {(isAdmin || isManager) && managerNavItems.filter(allowed).map(renderNavItem)}
                {!isAdmin && isManager && managerOnlyNavItems.filter(allowed).map(renderNavItem)}
                {!isAdmin && isAuditor && auditorNavItems.filter(allowed).map(renderNavItem)}
                {!isAdmin && !isAuditor && isAnalyst && analystNavItems.filter(allowed).map(renderNavItem)}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter className="p-4">
        {!collapsed && monitoring && (
          <div className="rounded-lg bg-sidebar-accent p-3">
            <div className="flex items-center gap-2">
              <div className={`h-2 w-2 ${onlineCount > 0 ? "status-online" : "status-offline"}`} />
              <span className="text-xs text-sidebar-foreground">
                {onlineCount} device{onlineCount !== 1 ? "s" : ""} online
              </span>
            </div>
          </div>
        )}
      </SidebarFooter>
    </Sidebar>
  );
}
