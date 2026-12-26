/** A device that stays away no longer than this carries on with the session it had. */
export const SESSION_GAP_MS = 5 * 60_000;
/** Without a check-in for this long, the device was away (the limit cleanup_stale_sessions uses). */
const AWAY_MS = 90_000;
/** An agent restarting in a loop reuses the session it just started, even a closed one. */
export const SESSION_DEDUP_MS = 60_000;

export interface LastSession {
  status: string | null;
  username: string | null;
  login_time: string;
  last_activity: string | null;
}

/**
 * Whether a check-in belongs to the device's newest session (true) or starts a new one (false).
 * cleanup_stale_sessions marks a session idle after 90 seconds without a check-in, so "idle" alone
 * does not mean that the person left. It runs every 5 minutes, so "active" does not mean they stayed.
 * Unreadable times never resume a session.
 */
export function continuesSession(last: LastSession | null, username: string, now: number): boolean {
  if (!last) return false;
  const login = Date.parse(last.login_time);
  if (now - login < SESSION_DEDUP_MS) return true;
  if (last.status !== "active" && last.status !== "idle") return false; // ended, by hand or by a later session
  const seen = last.last_activity ? Date.parse(last.last_activity) : login;
  if (!(now - seen <= SESSION_GAP_MS)) return false;
  // While active, people sharing a device share its session, as before. After a gap, only the same person resumes.
  return (last.status === "active" && now - seen <= AWAY_MS) || (last.username ?? "").toLowerCase() === username.toLowerCase();
}
