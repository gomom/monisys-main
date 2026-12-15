import { describe, expect, it } from "vitest";
import { encodeReason, isReasonRequired, reasonProblem, withReason } from "@/lib/changeReason";

describe("change reasons", () => {
  it("validates length after trimming", () => {
    expect(reasonProblem("  ok  ")).toMatch(/at least 5/);
    expect(reasonProblem("Agreed with HR")).toBeNull();
    expect(reasonProblem("x".repeat(501))).toMatch(/under 500/);
  });
  it("encodes UTF-8 as base64 (Arabic survives the ASCII header)", () => {
    const enc = encodeReason(" Policy review لجنة ");
    expect(enc).toMatch(/^[A-Za-z0-9+/]+=*$/);
    const bytes = Uint8Array.from(atob(enc), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe("Policy review لجنة");
  });
  it("attaches the header, refusing an unusable reason", () => {
    const headers: Record<string, string> = {};
    const q = { setHeader(n: string, v: string) { headers[n] = v; return q; } };
    withReason(q, "Ticket 1423 approved");
    expect(Object.keys(headers)).toEqual(["x-change-reason"]);
    expect(() => withReason(q, "no")).toThrow(/at least 5/);
  });
  it("recognises the database's refusal", () => {
    expect(isReasonRequired({ hint: "change_reason_required", message: "A reason is required to change a role" })).toBe(true);
    expect(isReasonRequired({ hint: null })).toBe(false);
    expect(isReasonRequired(null)).toBe(false);
  });
});
