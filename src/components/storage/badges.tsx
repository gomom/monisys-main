import {
  AlertOctagon, AlertTriangle, CheckCircle2, CircleDashed, CircleHelp, Eye, GitCompareArrows, HardDrive,
  PauseCircle, Radar, ScrollText, Server, ShieldAlert, Sparkles, UserCheck, UserX, UserRound, WifiOff,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { LABELS, type Support } from "@/lib/storage-monitoring/capabilities";
import type { HealthState } from "@/lib/storage-monitoring/health";
import type { Attribution, EventSource, OperationBasis, Severity, TargetType } from "@/lib/storage-monitoring/types";

/** Every badge carries a text label: colour is never the only signal. */
function Pill({ className, children, title }: { className: string; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium leading-4", className)}>
      {children}
    </span>
  );
}

const HEALTH: Record<HealthState, { cls: string; icon: React.ElementType; label: string }> = {
  healthy: { cls: "border-success/30 bg-success/10 text-emerald-700 dark:text-emerald-400", icon: CheckCircle2, label: "Healthy" },
  degraded: { cls: "border-warning/40 bg-warning/10 text-amber-700 dark:text-amber-400", icon: AlertTriangle, label: "Degraded" },
  error: { cls: "border-destructive/40 bg-destructive/10 text-destructive", icon: AlertOctagon, label: "Error" },
  stale: { cls: "border-destructive/40 bg-destructive/10 text-destructive", icon: WifiOff, label: "Stale" },
  pending: { cls: "border-border bg-muted text-muted-foreground", icon: CircleDashed, label: "Awaiting sensor" },
  paused: { cls: "border-border bg-muted text-foreground", icon: PauseCircle, label: "Paused" },
};

export function HealthBadge({ state, description }: { state: HealthState; description?: string }) {
  const h = HEALTH[state];
  const Icon = h.icon;
  return (
    <Pill className={h.cls} title={description}>
      <Icon className="h-3 w-3" aria-hidden />
      {h.label}
      {description && <span className="sr-only">: {description}</span>}
    </Pill>
  );
}

const SOURCE_ICON: Record<EventSource, React.ElementType> = { endpoint_sensor: Radar, server_audit: ScrollText, reconciliation: GitCompareArrows };
export function SourceBadge({ source }: { source: EventSource }) {
  const Icon = SOURCE_ICON[source];
  return (
    <Pill className="border-border bg-background text-foreground">
      <Icon className="h-3 w-3 text-muted-foreground" aria-hidden />
      {LABELS.source[source]}
    </Pill>
  );
}

export function ProtocolBadge({ type }: { type: TargetType }) {
  const Icon = type === "local" ? HardDrive : Server;
  const label = type === "local" ? "Local" : type === "smb" ? "SMB/CIFS" : "NFS";
  return (
    <Pill className="border-border bg-secondary text-secondary-foreground">
      <Icon className="h-3 w-3" aria-hidden />
      {label}
    </Pill>
  );
}

const SEVERITY: Record<Severity, string> = {
  low: "border-border bg-muted text-muted-foreground",
  medium: "border-warning/40 bg-warning/10 text-amber-700 dark:text-amber-400",
  high: "border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400",
  critical: "border-destructive/50 bg-destructive/15 text-destructive",
};
export function SeverityBadge({ severity }: { severity: Severity | null }) {
  if (!severity) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <Pill className={SEVERITY[severity]}>
      {severity === "critical" || severity === "high" ? <ShieldAlert className="h-3 w-3" aria-hidden /> : null}
      <span className="capitalize">{severity}</span>
    </Pill>
  );
}

const ATTRIBUTION: Record<Attribution, { cls: string; icon: React.ElementType; label: string; help: string }> = {
  verified: { cls: "border-success/30 bg-success/10 text-emerald-700 dark:text-emerald-400", icon: UserCheck, label: "Server-attributed", help: "The storage server's audit record names this account." },
  reported: { cls: "border-warning/40 bg-warning/10 text-amber-700 dark:text-amber-400", icon: UserRound, label: "Endpoint user", help: "The user logged on to the sensor's machine. For network shares this may not be who made the change." },
  unknown: { cls: "border-border bg-muted text-muted-foreground", icon: UserX, label: "Unattributed", help: "The source cannot identify who performed this action." },
};
export function AttributionBadge({ attribution }: { attribution: Attribution }) {
  const a = ATTRIBUTION[attribution];
  const Icon = a.icon;
  return (
    <Pill className={a.cls} title={a.help}>
      <Icon className="h-3 w-3" aria-hidden />
      {a.label}
    </Pill>
  );
}

export function BasisBadge({ basis }: { basis: OperationBasis }) {
  return basis === "observed" ? (
    <Pill className="border-border bg-background text-foreground" title="Reported directly by the source.">
      <Eye className="h-3 w-3" aria-hidden /> Observed
    </Pill>
  ) : (
    <Pill className="border-dashed border-info/50 bg-info/10 text-blue-700 dark:text-blue-400" title="Derived by correlation or state comparison; not directly observed.">
      <Sparkles className="h-3 w-3" aria-hidden /> Inferred
    </Pill>
  );
}

const SUPPORT: Record<Support, string> = {
  observed: "border-success/30 bg-success/10 text-emerald-700 dark:text-emerald-400",
  partial: "border-warning/40 bg-warning/10 text-amber-700 dark:text-amber-400",
  inferred: "border-dashed border-info/50 bg-info/10 text-blue-700 dark:text-blue-400",
  unsupported: "border-border bg-muted text-muted-foreground line-through",
};
export function SupportBadge({ support }: { support: Support }) {
  return <Pill className={SUPPORT[support]}>{LABELS.support[support]}</Pill>;
}

export function UnknownBadge({ label = "Unknown" }: { label?: string }) {
  return (
    <Pill className="border-border bg-muted text-muted-foreground">
      <CircleHelp className="h-3 w-3" aria-hidden /> {label}
    </Pill>
  );
}
