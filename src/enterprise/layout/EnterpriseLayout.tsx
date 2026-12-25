import { useEffect, useMemo, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Bell, CircleCheck, LogOut, Menu, Monitor, Moon, PanelLeft, Search, Sun, Undo2, WifiOff } from "lucide-react";
import { useTheme } from "next-themes";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { navItemAllowed } from "@/components/layout/navConfig";
import { useAuth } from "@/hooks/useAuth";
import { useBranding } from "@/hooks/useBranding";
import { useLicense } from "@/hooks/useLicense";
import { useMyProfile } from "@/hooks/useMyProfile";
import { useDevices } from "@/hooks/useSupabaseData";
import { isDeviceOnline } from "@/lib/deviceStatus";
import { IconButton } from "../components/controls";
import { useAlertCounts } from "../data/alerts";
import { errorMessage } from "../format";
import { setUiVersion } from "../uiVersion";
import { usePersistedChoice } from "../usePersistedChoice";
import { CommandMenu, type Command } from "./CommandMenu";
import { buildNav } from "./nav";
import { SideNav } from "./SideNav";
import "../tokens.css";
import "../enterprise.css";

export function EnterpriseLayout({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const navigate = useNavigate();
  const { user, profile, roles, signOut } = useAuth();
  const { branding } = useBranding();
  const { data: license } = useLicense();
  const me = useMyProfile();
  const devices = useDevices();
  const { resolvedTheme, setTheme } = useTheme();
  const [navWidth, setNavWidth] = usePersistedChoice("monisys-enterprise-nav", ["full", "collapsed"] as const);
  const [drawer, setDrawer] = useState(false);
  const [searching, setSearching] = useState(false);

  const collapsed = navWidth === "collapsed";
  const dark = resolvedTheme === "dark";
  const sections = useMemo(() => buildNav(roles, license, !!me.data), [roles, license, me.data]);
  const pages = useMemo(() => sections.flatMap((s) => s.items.map((i) => ({ ...i, section: s.label }))), [sections]);
  const canOpenAlerts = pages.some((p) => p.url === "/alerts");
  const canOpenDevices = pages.some((p) => p.url === "/devices");
  const alerts = useAlertCounts(canOpenAlerts);
  const openAlerts = alerts.data?.open ?? 0;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearching(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Only what this account's navigation offers; devices come from the same scoped query as the page.
  const commands = useMemo<Command[]>(() => [
    ...pages.map((p) => ({ id: `page:${p.url}`, label: p.title, hint: p.section, icon: p.icon, to: p.url })),
    ...(canOpenDevices ? devices.data ?? [] : []).map((d) => ({
      id: `device:${d.id}`, label: d.device_id, hint: d.username ?? "No user", icon: Monitor, to: `/devices?device=${encodeURIComponent(d.id)}`,
    })),
  ], [pages, canOpenDevices, devices.data]);

  const signOutNow = () => {
    signOut().catch((e: unknown) => toast.error(`Could not sign out: ${errorMessage(e)}`));
  };

  const total = devices.data?.length ?? 0;
  const online = (devices.data ?? []).filter((d) => isDeviceOnline(d)).length;
  const footer = !canOpenDevices ? null
    : devices.error ? <><WifiOff aria-hidden />Device status unavailable</>
    : devices.data ? <>{online > 0 ? <CircleCheck aria-hidden /> : <WifiOff aria-hidden />}{online} of {total} devices online</> : null;
  const nav = { company: branding.company_name || "MoniSys", logoUrl: branding.logo_url, sections, counts: { "/alerts": openAlerts }, footer };

  return (
    <div data-ui="enterprise" className="ms-console">
      <SideNav {...nav} collapsed={collapsed} />
      <div className="ms-main">
        <header className="ms-bar">
          <IconButton className="ms-wide" icon={PanelLeft} label={collapsed ? "Expand navigation" : "Collapse navigation"} onClick={() => setNavWidth(collapsed ? "full" : "collapsed")} />
          <IconButton className="ms-narrow" icon={Menu} label="Open navigation" onClick={() => setDrawer(true)} />
          <button type="button" className="ms-globalsearch" onClick={() => setSearching(true)}>
            <Search aria-hidden /><span>Search pages and devices</span><kbd>Ctrl K</kbd>
          </button>
          <span className="ms-grow" />
          <IconButton icon={dark ? Sun : Moon} label={dark ? "Use light theme" : "Use dark theme"} onClick={() => setTheme(dark ? "light" : "dark")} />
          {canOpenAlerts ? <IconButton icon={Bell} label="Alerts" count={openAlerts} onClick={() => navigate("/alerts")} /> : null}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger className="ms-avatar" aria-label="Account menu">
              {(profile?.username || user?.email || "?").slice(0, 2).toUpperCase()}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content className="ms-menu" align="end" sideOffset={6}>
              <DropdownMenu.Label className="ms-menu-label">{user?.email ?? profile?.username ?? "Signed in"}</DropdownMenu.Label>
              <DropdownMenu.Item className="ms-menu-item" onSelect={() => setUiVersion("current")}><Undo2 aria-hidden />Use the current version</DropdownMenu.Item>
              <DropdownMenu.Separator className="ms-menu-sep" />
              <DropdownMenu.Item className="ms-menu-item" onSelect={signOutNow}><LogOut aria-hidden />Sign out</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </header>
        <main className="ms-page"><div className="ms-head"><h1 className="ms-h1">{title}</h1>{actions}</div>{children}</main>
      </div>

      <Dialog.Root open={drawer} onOpenChange={setDrawer}>
        <Dialog.Overlay className="ms-drawer">
          <Dialog.Content aria-describedby={undefined}>
            <Dialog.Title className="ms-sr">Navigation</Dialog.Title>
            <SideNav {...nav} onNavigate={() => setDrawer(false)} />
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Root>
      {searching ? (
        <CommandMenu items={commands} note={canOpenDevices && devices.error ? `Devices could not be loaded: ${errorMessage(devices.error)}` : undefined}
          onClose={() => setSearching(false)} onPick={(c) => { setSearching(false); navigate(c.to); }} />
      ) : null}
    </div>
  );
}
