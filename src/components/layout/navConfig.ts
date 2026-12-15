import {
  AlertTriangle, AppWindow, CalendarCheck, Camera, Clock, FileText, GanttChart, Gauge, HardDrive, LayoutDashboard,
  ListTree, Monitor, Radio, ServerCog, Siren, Timer, TrendingUp, Usb,
} from "lucide-react";
import { isPlanFeatureEnabled, type FeatureKey } from "@/lib/license-config";

export interface NavItem {
  title: string;
  url: string;
  icon: React.ElementType;
  /** Hidden unless the company's plan has this feature (a list = any of them). Routes are gated too. */
  feature?: FeatureKey | readonly FeatureKey[];
}

export interface NavSection {
  label: string;
  items: NavItem[];
}

/**
 * Monitoring navigation, grouped by what people come to do. One entry per destination: the former
 * "APPs & Web Monitoring" and "Productivity (classic)" pages are views inside Apps & Websites and
 * Productivity Analysis (their old URLs redirect).
 */
export const MONITORING_NAV_SECTIONS: readonly NavSection[] = [
  {
    label: "Overview",
    items: [
      // The home page is the analytics dashboard (plans without Productivity Analytics get the classic one).
      { title: "Dashboard", url: "/", icon: LayoutDashboard, feature: "Dashboard" },
      { title: "Live Monitoring", url: "/live", icon: Radio, feature: "Productivity Analytics" },
      { title: "Time & Attendance", url: "/attendance", icon: CalendarCheck, feature: "Productivity Analytics" },
      { title: "Events", url: "/events", icon: Siren, feature: "Productivity Analytics" },
      { title: "Alerts", url: "/alerts", icon: AlertTriangle, feature: "Alerts" },
      { title: "Overview (classic)", url: "/overview", icon: Gauge, feature: "Dashboard" },
    ],
  },
  {
    label: "Analytics",
    items: [
      { title: "Productivity Analysis", url: "/productivity-analysis", icon: TrendingUp, feature: "Productivity Analytics" },
      { title: "Apps & Websites", url: "/apps-websites", icon: AppWindow, feature: ["Productivity Analytics", "App & Web Monitoring"] },
      { title: "Activity History", url: "/activity-history", icon: GanttChart, feature: "Productivity Analytics" },
      { title: "Reports", url: "/reports", icon: FileText, feature: "Reports" },
    ],
  },
  {
    label: "Activity",
    items: [
      { title: "Sessions", url: "/sessions", icon: Timer, feature: "Sessions" },
      { title: "Activity Timeline", url: "/activity", icon: Clock, feature: "Activity Timeline" },
      { title: "Unified Timeline", url: "/timeline", icon: ListTree, feature: "Activity Timeline" },
      { title: "Screenshots", url: "/screenshots", icon: Camera, feature: "Screenshots" },
    ],
  },
  {
    label: "Devices & storage",
    items: [
      { title: "Devices", url: "/devices", icon: Monitor, feature: "Devices" },
      { title: "USB Activity", url: "/usb-activity", icon: Usb, feature: "USB Activity" },
      { title: "File Activity", url: "/storage-activity", icon: HardDrive, feature: "File Activity" },
      { title: "Storage Monitoring", url: "/storage-monitoring", icon: ServerCog, feature: "File Activity" },
    ],
  },
];

export function navItemAllowed(item: NavItem, license: { isValid: boolean; plan: string | null } | null | undefined): boolean {
  if (!item.feature) return true;
  if (!license?.isValid) return false;
  const features: readonly FeatureKey[] = typeof item.feature === "string" ? [item.feature] : item.feature;
  return features.some((f) => isPlanFeatureEnabled(license.plan, f));
}

/** Drops entries whose URL already appeared earlier, so a destination is never listed twice. */
export function dedupeByUrl<T extends { url: string }>(items: readonly T[], seen: Set<string> = new Set()): T[] {
  return items.filter((i) => (seen.has(i.url) ? false : (seen.add(i.url), true)));
}
