import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, Info, Minus } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/time-zone";
import type { DateStr, PeriodKind, PeriodRange, TimelinePoint } from "@/lib/analytics";

// Rating colours come from theme tokens (light and dark); each series also has a text label.
export const RATING_COLOR = {
  productive: "hsl(var(--rating-productive))",
  neutral: "hsl(var(--rating-neutral))",
  unproductive: "hsl(var(--rating-unproductive))",
  undefined: "hsl(var(--rating-undefined))",
  idle: "hsl(var(--border))",
} as const;
export type RatingKey = keyof typeof RATING_COLOR;
const RATING_TEXT: Record<RatingKey, string> = {
  productive: "Productive", neutral: "Neutral", unproductive: "Unproductive", undefined: "Not rated", idle: "Idle",
};

export function RatingDot({ rating }: { rating: RatingKey }) {
  return <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: RATING_COLOR[rating] }} />;
}

export function RatingLabel({ rating }: { rating: "productive" | "neutral" | "unproductive" | null }) {
  const key: RatingKey = rating ?? "undefined";
  return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><RatingDot rating={key} />{RATING_TEXT[key]}</span>;
}

export function Panel({ title, subtitle, action, children, className }: {
  title: string; subtitle?: string; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section className={cn("rounded-xl border bg-card", className)} aria-label={title}>
      <div className="flex items-start justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

/** Change badge. `goodWhenUp` false for metrics where a rise is bad (unproductive, idle). */
export function Delta({ value, unit = "%", goodWhenUp = true }: { value: number | null; unit?: string; goodWhenUp?: boolean }) {
  if (value === null) return <span className="text-[11px] text-muted-foreground">no comparison</span>;
  if (value === 0) return <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground"><Minus className="h-3 w-3" />0{unit}</span>;
  const up = value > 0;
  const good = up === goodWhenUp;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[11px] font-medium", good ? "text-success" : "text-destructive")}>
      {up ? <ArrowUpRight className="h-3 w-3" aria-hidden /> : <ArrowDownRight className="h-3 w-3" aria-hidden />}
      <span className="sr-only">{up ? "up" : "down"} </span>{up ? "+" : ""}{value}{unit}
    </span>
  );
}

export function KpiCard({ label, value, detail, delta, definition }: {
  label: string; value: string; detail?: string; delta?: ReactNode; definition: string;
}) {
  return (
    <div className="rounded-xl border bg-card p-4" role="group" aria-label={label}>
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        <TooltipProvider delayDuration={150}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label={`How ${label} is calculated`} className="rounded text-muted-foreground/70 hover:text-foreground">
                <Info className="h-3.5 w-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-xs">{definition}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <div className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        {detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
        {delta}
      </div>
    </div>
  );
}

export function PeriodPicker({ kind, onKind, range, onShift, anchor, customEnd, onAnchor, onCustomEnd, canGoForward }: {
  kind: PeriodKind; onKind: (k: PeriodKind) => void; range: PeriodRange | null; onShift: (dir: 1 | -1) => void;
  anchor: DateStr; customEnd: DateStr; onAnchor: (d: DateStr) => void; onCustomEnd: (d: DateStr) => void; canGoForward: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup type="single" value={kind} onValueChange={(v) => v && onKind(v as PeriodKind)} variant="outline" size="sm" aria-label="Period">
        <ToggleGroupItem value="day">Day</ToggleGroupItem>
        <ToggleGroupItem value="week">Week</ToggleGroupItem>
        <ToggleGroupItem value="month">Month</ToggleGroupItem>
        <ToggleGroupItem value="custom">Custom</ToggleGroupItem>
      </ToggleGroup>
      {kind === "custom" ? (
        <div className="flex items-center gap-1">
          <Input type="date" aria-label="First day" className="h-8 w-[150px]" value={anchor} onChange={(e) => e.target.value && onAnchor(e.target.value)} />
          <span className="text-xs text-muted-foreground">to</span>
          <Input type="date" aria-label="Last day" className="h-8 w-[150px]" value={customEnd} onChange={(e) => e.target.value && onCustomEnd(e.target.value)} />
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Previous period" onClick={() => onShift(-1)}><ChevronLeft className="h-4 w-4" /></Button>
          <Input type="date" aria-label="Date in period" className="h-8 w-[150px]" value={anchor} onChange={(e) => e.target.value && onAnchor(e.target.value)} />
          <Button size="icon" variant="outline" className="h-8 w-8" aria-label="Next period" disabled={!canGoForward} onClick={() => onShift(1)}><ChevronRight className="h-4 w-4" /></Button>
        </div>
      )}
      {range ? <span className="text-sm font-medium" aria-live="polite">{range.label}</span> : null}
    </div>
  );
}

/** Axis labels in minutes below two hours, otherwise in hours (avoids repeated rounded labels). */
function durationTick(maxSeconds: number) {
  return maxSeconds < 7200 ? (s: number) => `${Math.round(s / 60)}m` : (s: number) => `${Math.round(s / 3600)}h`;
}

export function RatingTimeline({ points, bucket }: { points: TimelinePoint[]; bucket: "hour" | "day" }) {
  const data = points.map((p) => ({ ...p, label: bucket === "hour" ? p.bucket.slice(11, 13) : p.bucket.slice(5) }));
  const series: RatingKey[] = ["productive", "neutral", "unproductive", "undefined", "idle"];
  const max = Math.max(0, ...points.map((p) => series.reduce((sum, k) => sum + p[k], 0)));
  const step = max < 7200 ? 60 : 3600;
  return (
    <div>
      <div className="h-[240px]" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={8} />
            <YAxis tickFormatter={durationTick(max)} allowDecimals={false} tickCount={5} domain={[0, (dataMax: number) => Math.max(step, Math.ceil(dataMax / step) * step)]} tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }} tickLine={false} axisLine={false} width={40} />
            <ChartTooltip
              formatter={(v: number, name: string) => [formatDuration(v), RATING_TEXT[name as RatingKey] ?? name]}
              labelFormatter={(_l, payload) => (payload?.[0]?.payload as { bucket?: string } | undefined)?.bucket ?? ""}
              contentStyle={{ backgroundColor: "hsl(var(--card))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, color: "hsl(var(--foreground))" }}
            />
            <Legend formatter={(v: string) => <span className="text-xs text-muted-foreground">{RATING_TEXT[v as RatingKey] ?? v}</span>} iconType="square" iconSize={9} />
            {series.map((k) => <Bar key={k} dataKey={k} stackId="t" fill={RATING_COLOR[k]} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
      {/* Same data for screen readers and keyboard users. */}
      <table className="sr-only">
        <caption>Activity by {bucket}</caption>
        <thead><tr><th>{bucket === "hour" ? "Hour" : "Day"}</th>{series.map((k) => <th key={k}>{RATING_TEXT[k]}</th>)}</tr></thead>
        <tbody>{points.filter((p) => series.some((k) => p[k] > 0)).map((p) => (
          <tr key={p.bucket}><td>{p.bucket}</td>{series.map((k) => <td key={k}>{formatDuration(p[k])}</td>)}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Horizontal bar list (categories, apps, websites). */
export function TopList({ items, empty }: {
  items: { key: string; label: string; seconds: number; rating: "productive" | "neutral" | "unproductive" | null; change: number | null }[];
  empty: string;
}) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...items.map((i) => i.seconds), 1);
  return (
    <ol className="space-y-2.5">
      {items.map((i) => (
        <li key={i.key}>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate" title={i.label}>{i.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{formatDuration(i.seconds)}</span>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-muted">
              <div className="h-full rounded" style={{ width: `${(i.seconds / max) * 100}%`, background: RATING_COLOR[i.rating ?? "undefined"] }} />
            </div>
            <RatingLabel rating={i.rating} />
            <Delta value={i.change} goodWhenUp={i.rating !== "unproductive"} />
          </div>
        </li>
      ))}
    </ol>
  );
}
