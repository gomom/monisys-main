import { lazy } from "react";
import { TabbedPage, type PageView } from "@/components/layout/TabbedPage";

/**
 * System Status: one destination, three views (tasks/system-status-logs.md, 2.1).
 *   overview — agents, background jobs, queues, storage and a logs summary (admins)
 *   agents   — each device's latest self-report, with what needs attention (admins)
 *   logs     — the Log System (admins and auditors read; admins export; platform admins delete)
 * The route lets admins and auditors in; each view's data is guarded by its RPC.
 */
const VIEWS: readonly PageView[] = [
  {
    value: "overview",
    label: "Overview",
    description: "Agents online, background jobs, delivery queues, storage, and errors in the logs.",
    roles: ["admin"],
    component: lazy(() => import("@/components/system-status/OverviewView").then((m) => ({ default: m.OverviewView }))),
  },
  {
    value: "agents",
    label: "Agents",
    description: "Each agent's own report on memory, CPU, its main loop, waiting events and failed sends.",
    roles: ["admin"],
    component: lazy(() => import("@/components/system-status/AgentsHealthView").then((m) => ({ default: m.AgentsHealthView }))),
  },
  {
    value: "logs",
    label: "Logs",
    description: "Debug messages, warnings, errors and significant events from agents, server functions, jobs and the database.",
    roles: ["admin", "auditor"],
    component: lazy(() => import("@/components/system-status/LogsView").then((m) => ({ default: m.LogsView }))),
  },
];

export default function AdminSystemStatus() {
  return <TabbedPage title="System Status" subtitle="Health, agents and logs" views={VIEWS} />;
}
