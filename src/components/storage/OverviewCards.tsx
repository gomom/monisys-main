import { Activity, AlertTriangle, FolderSearch, ShieldAlert } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface CardProps {
  label: string;
  value: number | null;
  hint: string;
  icon: React.ElementType;
  tone?: "default" | "warn" | "danger";
  loading: boolean;
  error?: string | null;
  onClick?: () => void;
}

function OverviewCard({ label, value, hint, icon: Icon, tone = "default", loading, error, onClick }: CardProps) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "flex min-w-0 flex-col gap-1 rounded-xl border bg-card p-4 text-left",
        onClick && "transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        tone === "warn" && value ? "border-amber-500/40" : tone === "danger" && value ? "border-destructive/40" : "border-border/60",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <Icon className={cn("h-4 w-4", tone === "danger" && value ? "text-destructive" : tone === "warn" && value ? "text-amber-600" : "text-muted-foreground")} aria-hidden />
      </div>
      {loading ? (
        <Skeleton className="h-7 w-16" />
      ) : error ? (
        <span className="text-sm text-destructive" role="alert">Unavailable</span>
      ) : (
        <span className="text-2xl font-semibold tabular-nums tracking-tight">{value ?? "—"}</span>
      )}
      <span className="truncate text-[11px] text-muted-foreground" title={error ?? hint}>{error ?? hint}</span>
    </Comp>
  );
}

export interface OverviewData {
  activeTargets: number;
  pausedTargets: number;
  unhealthyTargets: number;
  eventsInPeriod: number | null;
  policyMatchesInPeriod: number | null;
}

export function OverviewCards({ data, targetsLoading, countsLoading, targetsError, countsError, periodLabel, onShowUnhealthy, onShowPolicyMatches }: {
  data: OverviewData;
  targetsLoading: boolean;
  countsLoading: boolean;
  targetsError: string | null;
  countsError: string | null;
  periodLabel: string;
  onShowUnhealthy: () => void;
  onShowPolicyMatches: () => void;
}) {
  return (
    <section aria-label="Overview" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <OverviewCard label="Active monitored paths" value={data.activeTargets} icon={FolderSearch} loading={targetsLoading} error={targetsError}
        hint={data.pausedTargets ? `${data.pausedTargets} paused` : "None paused"} />
      <OverviewCard label="Warnings or errors" value={data.unhealthyTargets} icon={AlertTriangle} tone="danger" loading={targetsLoading} error={targetsError}
        hint={data.unhealthyTargets ? "Stale, failing or awaiting a sensor — view" : "All active targets reporting"} onClick={data.unhealthyTargets ? onShowUnhealthy : undefined} />
      <OverviewCard label="Events" value={data.eventsInPeriod} icon={Activity} loading={countsLoading} error={countsError} hint={periodLabel} />
      <OverviewCard label="Policy matches" value={data.policyMatchesInPeriod} icon={ShieldAlert} tone="warn" loading={countsLoading} error={countsError}
        hint={`${periodLabel}${data.policyMatchesInPeriod ? " — review" : ""}`} onClick={data.policyMatchesInPeriod ? onShowPolicyMatches : undefined} />
    </section>
  );
}
