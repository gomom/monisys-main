import { TriangleAlert } from "lucide-react";
import { Link } from "react-router-dom";
import { useOnlineNow } from "@/hooks/useOnlineNow";
import { describeSilentAgents, type SilentAgent } from "@/lib/deviceStatus";

/** Names agents that stopped reporting, above the figures they affect. Nothing when all report. */
export function SilentAgentsNotice({ silent, total }: { silent: readonly SilentAgent[]; total: number }) {
  if (silent.length === 0) return null;
  const { title, detail } = describeSilentAgents(silent, total);
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-foreground">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
      <span><strong className="font-medium">{title}</strong> {detail} <Link to="/devices" className="underline">View devices</Link></span>
    </div>
  );
}

/** The same notice for pages that do not load the live status themselves. */
export function DepartmentSilentAgents({ dept }: { dept: string }) {
  const { data, error } = useOnlineNow(dept);
  if (data) return <SilentAgentsNotice silent={data.silent} total={data.total} />;
  return error ? <p role="status" className="text-xs text-muted-foreground">Could not check whether all agents are reporting.</p> : null;
}
