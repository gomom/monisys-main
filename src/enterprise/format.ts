/** Lower sorts first; severities the app does not know come last. */
const SEVERITY_ORDER = ["critical", "high", "medium", "low"];

export function severityRank(severity: string): number {
  const i = SEVERITY_ORDER.indexOf(severity);
  return i === -1 ? SEVERITY_ORDER.length : i;
}

/** "5 min ago" from a time in milliseconds; missing or invalid times are "Never", never a made-up one. */
export function ago(ms: number | null, now = Date.now()): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return "Never";
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
}

export const dateTime = (ms: number): string => (Number.isFinite(ms) ? new Date(ms).toLocaleString() : "Unknown");

/** Milliseconds from an ISO time, or null when missing or unreadable. */
export function isoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

export const plural = (n: number, noun: string): string => `${n.toLocaleString()} ${noun}${n === 1 ? "" : "s"}`;

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  // Supabase errors are plain objects with a message.
  if (e && typeof e === "object" && "message" in e && typeof e.message === "string" && e.message) return e.message;
  return "Something went wrong";
}
