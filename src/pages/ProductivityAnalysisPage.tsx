import { lazy } from "react";
import { TabbedPage, type PageView } from "@/components/layout/TabbedPage";

/**
 * Productivity Analysis: one destination for what used to be two pages.
 *   trends    — KPIs, timeline, heatmap, rankings, comparison (former /productivity-analysis)
 *   breakdown — per-user / per-device filters, session utilisation, app usage, CSV and report export
 *               (former /productivity, "Productivity (classic)")
 * /productivity redirects to ?view=breakdown.
 */
const VIEWS: readonly PageView[] = [
  {
    value: "trends",
    label: "Trends",
    description: "How productive teams are, when, and how it is changing.",
    component: lazy(() => import("@/components/productivity/TrendsView").then((m) => ({ default: m.TrendsView }))),
  },
  {
    value: "breakdown",
    label: "Breakdown & export",
    description: "Filter by user and device, inspect sessions, apps and devices, and export CSV or a report.",
    component: lazy(() => import("@/components/productivity/BreakdownView").then((m) => ({ default: m.BreakdownView }))),
  },
];

export default function ProductivityAnalysisPage() {
  return <TabbedPage title="Productivity Analysis" subtitle="How productive teams are, when, and how it is changing" views={VIEWS} />;
}
