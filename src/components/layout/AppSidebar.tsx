import {
  LayoutDashboard,
  Users,
  Monitor,
  Camera,
  AlertTriangle,
  Settings,
  Shield,
  ChevronLeft,
  FileText,
  UserCog,
  BookOpen,
  BarChart3,
  HardDrive,
  Globe,
  Timer,
  Usb,
  Clock,
  HeartPulse,
  Package,
  FolderTree,
} from "lucide-react";
import { NavLink } from "@/components/NavLink";
import { useLocation } from "react-router-dom";
import { useDevices } from "@/hooks/useSupabaseData";
import { useAuth } from "@/hooks/useAuth";
import { useBranding } from "@/hooks/useBranding";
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

const mainNavItems = [
  { title: "Dashboard", url: "/", icon: LayoutDashboard },
  { title: "Sessions", url: "/sessions", icon: Timer },
  { title: "Devices", url: "/devices", icon: Monitor },
  { title: "Activity Timeline", url: "/activity", icon: Clock },
  { title: "File Activity", url: "/storage-activity", icon: HardDrive },
  { title: "Storage Monitoring", url: "/storage-monitoring", icon: FolderTree },
  { title: "USB Activity", url: "/usb-activity", icon: Usb },
  { title: "APPs & Web Monitoring", url: "/app-monitoring", icon: Globe },
  { title: "Software Installs", url: "/software-installs", icon: Package },
  { title: "Screenshots", url: "/screenshots", icon: Camera },
  { title: "Alerts", url: "/alerts", icon: AlertTriangle },
  { title: "Productivity", url: "/productivity", icon: BarChart3 },
  { title: "Reports", url: "/reports", icon: FileText },
  { title: "Attendance", url: "/attendance", icon: Clock },
  { title: "Agent Health", url: "/agent-health", icon: HeartPulse },
];

const adminNavItems = [
  { title: "Admin", url: "/admin", icon: UserCog },
];

const managerNavItems = [
  { title: "Users", url: "/users", icon: Users },
  { title: "Docs", url: "/docs", icon: BookOpen },
  { title: "Settings", url: "/settings", icon: Settings },
];

export function AppSidebar() {
  const { state, toggleSidebar } = useSidebar();
  const collapsed = state === "collapsed";
  const location = useLocation();
  const { data: devices } = useDevices();
  const { roles } = useAuth();
  const { branding } = useBranding();
  const isAdmin = roles.includes("admin");
  const isManager = roles.includes("manager");
  const onlineCount = (devices ?? []).filter((d) => d.status === "online").length;

  const renderNavItem = (item: { title: string; url: string; icon: React.ElementType }) => {
    const isActive = item.url === "/" ? location.pathname === "/" : location.pathname.startsWith(item.url);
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
              onClick={toggleSidebar}
              className="ml-auto rounded-md p-1 text-sidebar-muted hover:text-sidebar-foreground hover:bg-sidebar-accent transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
        </div>
      </SidebarHeader>

      <SidebarContent className="px-2">
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {mainNavItems.map(renderNavItem)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {(isAdmin || isManager) && (
          <SidebarGroup>
            {!collapsed && (
              <SidebarGroupLabel className="text-[10px] font-semibold text-sidebar-muted uppercase tracking-widest px-3">
                Management
              </SidebarGroupLabel>
            )}
            <SidebarGroupContent>
              <SidebarMenu>
                {isAdmin && adminNavItems.map(renderNavItem)}
                {(isAdmin || isManager) && managerNavItems.map(renderNavItem)}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>

      <SidebarFooter className="p-4">
        {!collapsed && (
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
