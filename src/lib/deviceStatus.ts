/**
 * One definition of "online" for devices, shared with the server (Live Monitoring, System Status and
 * the cleanup job that resets devices.status): the agent checked in during the last 3 minutes.
 */
export const ONLINE_WINDOW_MS = 3 * 60 * 1000;

export function isDeviceOnline(d: { last_seen?: string | null } | null | undefined, now = Date.now()): boolean {
  if (!d?.last_seen) return false;
  const t = new Date(d.last_seen).getTime();
  // A clock a little ahead of the server still counts as online; garbage never does.
  return Number.isFinite(t) && now - t <= ONLINE_WINDOW_MS;
}

export function deviceStatusLabel(d: { last_seen?: string | null } | null | undefined, now = Date.now()): "online" | "offline" {
  return isDeviceOnline(d, now) ? "online" : "offline";
}
