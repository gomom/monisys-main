import type { Command } from "./layout/CommandMenu";

/** Sorted copy; text compares naturally ("PC-2" before "PC-10"). */
export function sortRows<T>(rows: readonly T[], value: ((row: T) => string | number) | undefined, dir: "asc" | "desc"): T[] {
  if (!value) return [...rows];
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = value(a), y = value(b);
    const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
    return order * sign;
  });
}

/** Top of the axis (seconds) and its step: whole minutes below two hours, otherwise whole hours. */
export function chartScale(maxSeconds: number): { top: number; step: number; label: (s: number) => string } {
  const unit = maxSeconds < 7200 ? 60 : 3600;
  const step = Math.max(1, Math.ceil(maxSeconds / unit / 4)) * unit;
  return { top: step * 4, step, label: (s) => (unit === 60 ? `${s / 60}m` : `${s / 3600}h`) };
}

export function pointLabel(bucket: string, kind: "hour" | "day"): string {
  return kind === "hour" ? bucket.slice(11, 13) : bucket.slice(5, 10);
}

const MAX_RESULTS = 8;

export function matchCommands(items: readonly Command[], query: string): Command[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((x) => { const text = `${x.label} ${x.hint}`.toLowerCase(); return words.every((w) => text.includes(w)); }).slice(0, MAX_RESULTS);
}
