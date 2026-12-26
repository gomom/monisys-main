import { serverNow } from "@/lib/serverClock";

/**
 * One definition of "online" for devices, shared with the server (Live Monitoring, System Status and
 * the cleanup job that resets devices.status): the agent checked in during the last 3 minutes.
 */
export const ONLINE_WINDOW_MS = 3 * 60 * 1000;

export function isDeviceOnline(d: { last_seen?: string | null } | null | undefined, now = serverNow()): boolean {
  if (!d?.last_seen) return false;
  const t = new Date(d.last_seen).getTime();
  // A clock a little ahead of the server still counts as online; garbage never does.
  return Number.isFinite(t) && now - t <= ONLINE_WINDOW_MS;
}

export function deviceStatusLabel(d: { last_seen?: string | null } | null | undefined, now = serverNow()): "online" | "offline" {
  return isDeviceOnline(d, now) ? "online" : "offline";
}

/** Longer than a night or a day off is worth a notice: figures that include the device may be low. */
export const SILENT_AFTER_MS = 24 * 60 * 60 * 1000;

export interface SilentAgent { device_id: string; last_seen: string | null }

/** Devices with no check-in for over 24 hours, longest silence first; never or unreadable counts as silent. */
export function silentAgents(rows: readonly { device_id: string; last_seen: string | null }[], now = serverNow()): SilentAgent[] {
  const seen = (r: SilentAgent) => {
    const t = r.last_seen ? new Date(r.last_seen).getTime() : NaN;
    return Number.isFinite(t) ? t : 0;
  };
  return rows.filter((r) => now - seen(r) > SILENT_AFTER_MS)
    .map(({ device_id, last_seen }) => ({ device_id, last_seen }))
    .sort((a, b) => seen(a) - seen(b));
}

const NAMED = 3;

export function describeSilentAgents(silent: readonly SilentAgent[], total: number): { title: string; detail: string } {
  const names = silent.slice(0, NAMED).map(({ device_id, last_seen }) => {
    const t = last_seen ? new Date(last_seen) : null;
    return `${device_id} (${t && Number.isFinite(t.getTime()) ? `last seen ${t.toLocaleDateString()}` : "never seen"})`;
  });
  const more = silent.length - names.length;
  return {
    title: `${silent.length} of ${total} ${total === 1 ? "agent has" : "agents have"} not reported for over 24 hours.`,
    detail: `${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}. Figures since then may be too low.`,
  };
}
