/**
 * Reasons for high-risk changes (Settings Phase 2, tasks/settings-phase2.md). The reason travels
 * with the change as the `x-change-reason` request header (base64 UTF-8, so any language survives
 * the ASCII-only header), the database requires it for high-risk changes and stores it in the audit
 * log (`audit_events.purpose`).
 */
export const REASON_MIN = 5;
export const REASON_MAX = 500;

/** A message when the reason cannot be used, else null. */
export function reasonProblem(text: string): string | null {
  const t = text.trim();
  if (t.length < REASON_MIN) return `Give a reason of at least ${REASON_MIN} characters.`;
  if (t.length > REASON_MAX) return `Keep the reason under ${REASON_MAX} characters.`;
  return null;
}

/** Base64 of the UTF-8 bytes (what the database decodes). */
export function encodeReason(text: string): string {
  const bytes = new TextEncoder().encode(text.trim().slice(0, REASON_MAX));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** Attaches the reason to a Supabase query builder (table call or RPC). */
export function withReason<T extends { setHeader(name: string, value: string): T }>(query: T, reason: string): T {
  const problem = reasonProblem(reason);
  if (problem) throw new Error(problem);
  return query.setHeader("x-change-reason", encodeReason(reason));
}

/** True for the database's "reason required" refusal (shown as a plain message). */
export function isReasonRequired(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { hint?: unknown }).hint === "change_reason_required";
}
