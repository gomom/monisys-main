import { describe, expect, it } from "vitest";
import { continuesSession, SESSION_GAP_MS, type LastSession } from "../../supabase/functions/_shared/session";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const s = (over: Partial<LastSession> = {}): LastSession => ({ status: "idle", username: "IT", login_time: ago(3_600_000), last_activity: ago(120_000), ...over });

describe("continuesSession", () => {
  it.each<[string, LastSession | null, string, boolean]>([
    ["no session yet", null, "IT", false],
    ["two minutes away", s(), "IT", true],
    ["exactly at the limit", s({ last_activity: ago(SESSION_GAP_MS) }), "IT", true],
    ["just over the limit", s({ last_activity: ago(SESSION_GAP_MS + 1) }), "IT", false],
    ["still marked active after a long gap", s({ status: "active", last_activity: ago(1_800_000) }), "IT", false],
    ["ended by hand", s({ status: "logged_out" }), "IT", false],
    ["restart loop within a minute, even if closed", s({ status: "logged_out", login_time: ago(30_000) }), "IT", true],
    ["another person after a gap", s(), "sara", false],
    ["another person while active", s({ status: "active", last_activity: ago(20_000) }), "sara", true],
    ["another person after a gap the cleanup job has not seen yet", s({ status: "active" }), "sara", false],
    ["same person after such a gap", s({ status: "active" }), "IT", true],
    ["same name, other case", s(), "it", true],
    ["no activity stored: counts from the login", s({ last_activity: null, login_time: ago(120_000) }), "IT", true],
    ["unreadable time", s({ last_activity: "x" }), "IT", false],
    ["server clock slightly behind", s({ last_activity: ago(-5_000) }), "IT", true],
  ])("%s", (_name, last, user, want) => expect(continuesSession(last, user, NOW)).toBe(want));
});
