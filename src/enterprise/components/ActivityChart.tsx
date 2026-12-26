import { useEffect, useRef, useState } from "react";
import type { TimelinePoint } from "@/lib/analytics";
import { formatDuration } from "@/lib/time-zone";
import { chartScale, pointLabel } from "../helpers";
import { RATINGS } from "./ratings";

const HEIGHT = 286, LEFT = 40, BOTTOM = 24, TOP = 8;
const total = (p: TimelinePoint) => RATINGS.reduce((sum, r) => sum + p[r.key], 0);

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => { if (entry.contentRect.width > 0) setWidth(entry.contentRect.width); });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** Path of one segment; only the top one has rounded corners. */
function segmentPath(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x} ${y + h}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h}Z`;
}

/** Time per hour or day, stacked by rating. The table view holds the same numbers. */
export function ActivityChart({ points, bucket, view }: { points: readonly TimelinePoint[]; bucket: "hour" | "day"; view: "chart" | "table" }) {
  const { ref, width } = useWidth();
  const [hovered, setHovered] = useState<number | null>(null);

  if (view === "table") {
    return (
      <div className="ms-tablewrap ms-chart-table" tabIndex={0} role="region" aria-label={`Activity by ${bucket} table`}>
        <table className="ms-table is-compact">
          <thead><tr><th>{bucket === "hour" ? "Hour" : "Day"}</th>{RATINGS.map((r) => <th key={r.key} className="is-right">{r.label}</th>)}</tr></thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.bucket}><td>{p.bucket.replace("T", " ")}</td>{RATINGS.map((r) => <td key={r.key} className="is-right">{formatDuration(p[r.key])}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const scale = chartScale(Math.max(0, ...points.map(total)));
  const plot = HEIGHT - BOTTOM - TOP;
  const slot = (width - LEFT) / Math.max(points.length, 1);
  const bar = Math.min(28, slot * 0.6);
  const y = (s: number) => TOP + plot - (s / scale.top) * plot;
  const every = Math.max(1, Math.ceil((bucket === "hour" ? 28 : 46) / slot));
  const active = hovered === null ? undefined : points[hovered];

  const segments = (p: TimelinePoint, x: number) => {
    const shown = RATINGS.filter((r) => p[r.key] > 0);
    let below = 0;
    return shown.map((r, n) => {
      const bottom = y(below), top = y(below + p[r.key]);
      below += p[r.key];
      const h = Math.max(1, bottom - top - (n > 0 ? 2 : 0)); // 2px gap between segments
      return <path key={r.key} className={`r-${r.key}`} d={segmentPath(x, top, bar, h, n === shown.length - 1 ? Math.min(4, h, bar / 2) : 0)} />;
    });
  };

  return (
    <div>
      <ul className="ms-legend">{RATINGS.map((r) => <li key={r.key}><i className={`r-${r.key}`} />{r.label}</li>)}</ul>
      <div className="ms-plot" ref={ref} onMouseLeave={() => setHovered(null)}>
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} role="img" aria-label={`Activity by ${bucket}, stacked by rating. Switch to Table for the numbers.`}>
          {[0, 1, 2, 3, 4].map((n) => (
            <g key={n}>
              <line x1={LEFT} x2={width} y1={y(n * scale.step)} y2={y(n * scale.step)} className="ms-grid" />
              <text x={LEFT - 8} y={y(n * scale.step) + 4} textAnchor="end">{scale.label(n * scale.step)}</text>
            </g>
          ))}
          {points.map((p, i) => {
            const x = LEFT + i * slot;
            return (
              <g key={p.bucket} opacity={hovered === null || hovered === i ? 1 : 0.45}>
                {segments(p, x + (slot - bar) / 2)}
                {i % every === 0 ? <text x={x + slot / 2} y={HEIGHT - 6} textAnchor="middle">{pointLabel(p.bucket, bucket)}</text> : null}
                <rect x={x} y={0} width={slot} height={HEIGHT} fill="transparent" onMouseEnter={() => setHovered(i)} />
              </g>
            );
          })}
        </svg>
        {active && hovered !== null ? (
          <div className="ms-charttip" style={hovered > points.length / 2 ? { right: width - (LEFT + hovered * slot) } : { left: LEFT + (hovered + 1) * slot }}>
            <strong>{active.bucket.replace("T", " ")}</strong>
            {RATINGS.map((r) => <div key={r.key}><i className={`r-${r.key}`} /><span>{r.label}</span><b>{formatDuration(active[r.key])}</b></div>)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
