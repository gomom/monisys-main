import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { histogramData, type Facets, SEVERITIES } from "@/lib/system-logs";
import { formatInZone } from "@/lib/time-zone";
import { SEVERITY_STYLE } from "./severity-style";

/**
 * Entries over time, stacked by severity (repeats counted). Clicking a bar zooms the time range to
 * it. The total is also given as text for screen readers.
 */
export function LogHistogram({ facets, range, tz, onZoom }: {
  facets: Facets | undefined;
  range: { from: string; to: string };
  tz: string;
  onZoom: (bucketIso: string) => void;
}) {
  const data = histogramData(facets, range);
  if (!facets) return <div className="h-[120px]" />;
  const total = data.reduce((a, d) => a + d.sev10 + d.sev20 + d.sev30 + d.sev40 + d.sev50, 0);
  const longRange = data.length > 1 && data[data.length - 1].t - data[0].t > 36 * 3600_000;
  const tick = (t: number) => {
    const s = formatInZone(new Date(t).toISOString(), tz);
    return longRange ? s.slice(5, 16) : s.slice(11, 16);
  };
  return (
    <figure className="rounded-lg border bg-card p-2" aria-label={`Log entries over time: ${total} in this range`}>
      {total === 0 ? (
        <p className="flex h-[120px] items-center justify-center text-xs text-muted-foreground">No entries in this range.</p>
      ) : (
        <ResponsiveContainer width="100%" height={120}>
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barCategoryGap={1}
            onClick={(e) => { const b = e?.activePayload?.[0]?.payload as { bucket?: string } | undefined; if (b?.bucket) onZoom(b.bucket); }}>
            <XAxis dataKey="t" type="category" tickFormatter={tick} tick={{ fontSize: 10 }} minTickGap={40} />
            <YAxis allowDecimals={false} tick={{ fontSize: 10 }} width={36} />
            <Tooltip
              cursor={{ fill: "hsl(var(--muted))" }}
              labelFormatter={(t: number) => `${formatInZone(new Date(t).toISOString(), tz).slice(0, 16)} (${tz}), click to zoom in`}
              formatter={(v: number, name: string) => [v, SEVERITIES.find((s) => `sev${s.value}` === name)?.label ?? name]}
            />
            {SEVERITIES.map((s) => (
              <Bar key={s.value} dataKey={`sev${s.value}`} stackId="sev" fill={SEVERITY_STYLE[s.value].fill} isAnimationActive={false} className="cursor-pointer" />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
      <figcaption className="sr-only">{total} log entries in this range, grouped every {facets.bucket_seconds / 60} minutes.</figcaption>
    </figure>
  );
}
