import type { ReactNode } from "react";
import {
  ArrowDownRight, ArrowUpRight, CircleAlert, CircleCheck, CircleDot, CircleHelp, Clock, Inbox, Info, Minus, OctagonAlert,
  TriangleAlert, WifiOff, type LucideIcon,
} from "lucide-react";
import type { ComputedStatus } from "@/hooks/useDeviceStatus";
import { cn } from "@/lib/utils";
import { Hint } from "./controls";

export type Tone = "neutral" | "success" | "warning" | "high" | "destructive" | "info";

export function Tag({ tone = "neutral", solid, icon: Icon, children }: { tone?: Tone; solid?: boolean; icon?: LucideIcon; children: ReactNode }) {
  return <span className={cn("ms-tag", `ms-tone-${tone}`, solid && "is-solid")}>{Icon ? <Icon aria-hidden /> : null}{children}</span>;
}

interface TagSpec { tone: Tone; icon: LucideIcon; label: string; solid?: boolean }

/** The one severity style: colour, icon and word together. Values the app does not know show as Unknown. */
const SEVERITY = new Map<string, TagSpec>([
  ["critical", { tone: "destructive", icon: OctagonAlert, label: "Critical", solid: true }],
  ["high", { tone: "high", icon: TriangleAlert, label: "High" }],
  ["medium", { tone: "warning", icon: CircleAlert, label: "Medium" }],
  ["low", { tone: "neutral", icon: Info, label: "Low" }],
]);

const STATUS: Record<ComputedStatus | "open" | "resolved", TagSpec> = {
  active: { tone: "success", icon: CircleCheck, label: "Active" },
  idle: { tone: "warning", icon: Clock, label: "Idle" },
  offline: { tone: "neutral", icon: WifiOff, label: "Offline" },
  open: { tone: "destructive", icon: CircleDot, label: "Open" },
  resolved: { tone: "success", icon: CircleCheck, label: "Resolved" },
};

export function SeverityTag({ severity }: { severity: string }) {
  const s = SEVERITY.get(severity);
  return s ? <Tag tone={s.tone} icon={s.icon} solid={s.solid}>{s.label}</Tag> : <Tag icon={CircleHelp}>Unknown</Tag>;
}

export function StatusTag({ status }: { status: keyof typeof STATUS }) {
  const s = STATUS[status];
  return <Tag tone={s.tone} icon={s.icon}>{s.label}</Tag>;
}

/** Change against the previous period. `goodWhenUp` is false where a rise is bad (unproductive, idle). */
export function Delta({ value, unit = "%", goodWhenUp = true }: { value: number | null; unit?: string; goodWhenUp?: boolean }) {
  if (value === null) return <span className="ms-delta">No comparison</span>;
  if (value === 0) return <span className="ms-delta"><Minus aria-hidden />0{unit}</span>;
  const up = value > 0;
  return (
    <span className={cn("ms-delta", up === goodWhenUp ? "is-good" : "is-bad")}>
      {up ? <ArrowUpRight aria-hidden /> : <ArrowDownRight aria-hidden />}
      <span className="ms-sr">{up ? "up" : "down"} </span>{up ? "+" : "−"}{Math.abs(value)}{unit}
    </span>
  );
}

export function Panel({ title, subtitle, action, flush, children }: {
  title?: string; subtitle?: string; action?: ReactNode; flush?: boolean; children: ReactNode;
}) {
  return (
    <section className="ms-panel" aria-label={title}>
      {title ? <header><div><h2>{title}</h2>{subtitle ? <p>{subtitle}</p> : null}</div>{action}</header> : null}
      <div className={flush ? undefined : "ms-panel-body"}>{children}</div>
    </section>
  );
}

export interface Kpi { label: string; value: string; detail?: string; delta?: ReactNode; definition: string }

export function KpiStrip({ items }: { items: readonly Kpi[] }) {
  return (
    <div className="ms-kpis">
      {items.map((k) => (
        <div key={k.label} role="group" aria-label={k.label}>
          <div className="ms-kpi-label">{k.label}<Hint label={`How ${k.label} is calculated`}>{k.definition}</Hint></div>
          <div className="ms-kpi-value">{k.value}</div>
          <div className="ms-kpi-meta">{k.delta}{k.detail ? <span>{k.detail}</span> : null}</div>
        </div>
      ))}
    </div>
  );
}

const BANNER_ICON = { info: Info, warning: TriangleAlert, destructive: OctagonAlert } as const;

export function Banner({ tone = "info", title, children, action }: { tone?: keyof typeof BANNER_ICON; title: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = BANNER_ICON[tone];
  return (
    <div className={`ms-banner ms-tone-${tone}`} role={tone === "destructive" ? "alert" : "status"}>
      <Icon aria-hidden /><div><strong>{title}</strong>{children ? <p>{children}</p> : null}</div>{action}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="ms-empty"><Icon aria-hidden /><h3>{title}</h3>{children ? <div className="ms-empty-text">{children}</div> : null}{action}</div>;
}

const SKELETON_WIDTHS = [92, 78, 85, 64];

export function Skeleton({ rows = 4, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div className="ms-skel" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => <span key={i} style={{ width: `${SKELETON_WIDTHS[i % SKELETON_WIDTHS.length]}%` }} />)}
    </div>
  );
}

export function Facts({ items }: { items: readonly { label: string; value: ReactNode; mono?: boolean }[] }) {
  return (
    <dl className="ms-facts">
      {items.map((f, i) => <div key={`${i}:${f.label}`}><dt>{f.label}</dt><dd className={f.mono ? "ms-mono" : undefined}>{f.value}</dd></div>)}
    </dl>
  );
}
