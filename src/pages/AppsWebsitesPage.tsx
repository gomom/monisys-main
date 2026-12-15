import { lazy } from "react";
import { TabbedPage, type PageView } from "@/components/layout/TabbedPage";

/**
 * Apps & Websites: one destination for what used to be two pages.
 *   usage — period analysis, ratings, categorisation queue (former /apps-websites; Pro plans)
 *   live  — realtime per-device app and web events (former /app-monitoring, "APPs & Web Monitoring"; all plans)
 * /app-monitoring redirects to ?view=live.
 */
const VIEWS: readonly PageView[] = [
  {
    value: "usage",
    label: "Usage analysis",
    description: "Which apps and websites are used over a period, by how many people, and how they are rated.",
    feature: "Productivity Analytics",
    component: lazy(() => import("@/components/apps-websites/UsageAnalysisView").then((m) => ({ default: m.UsageAnalysisView }))),
  },
  {
    value: "live",
    label: "Live activity",
    description: "The latest app and website events from each device, updating as agents report.",
    feature: "App & Web Monitoring",
    component: lazy(() => import("@/components/apps-websites/LiveActivityView").then((m) => ({ default: m.LiveActivityView }))),
  },
];

export default function AppsWebsitesPage() {
  return <TabbedPage title="Apps & Websites" subtitle="Which tools are used, how they are rated, and what is happening now" views={VIEWS} />;
}
