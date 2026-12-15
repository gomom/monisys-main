import { CARD_AUDIT_TABLES, type CardId, describeAuditAction } from "@/lib/settingsRegistry";

/** Tables whose changes can be undone; mirrors public.setting_undo_key() (Settings Phase 4). */
export const UNDOABLE_TABLES = [
  "retention_policies", "screenshot_policies", "work_schedules", "work_calendar_days", "activity_categories",
  "department_category_ratings", "classification_rules", "privacy_rules", "event_rules",
] as const;
const UNDOABLE = new Set<string>(UNDOABLE_TABLES);

export const HISTORY_PAGE_SIZE = 50;

export interface HistoryRow {
  id: number;
  occurred_at: string;
  actor_id: string | null;
  actor_kind: string;
  action: string;
  target_type: string | null;
  purpose: string | null;
  details: unknown;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = Record<string, Json>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const detailsOf = (r: HistoryRow): Obj => (isObj(r.details) ? r.details : {});
const opOf = (r: HistoryRow) => r.action.split(".")[1] ?? "";

/** The card a settings table belongs to. */
export function cardOfTable(table: string | null): CardId | null {
  if (!table) return null;
  for (const [card, tables] of Object.entries(CARD_AUDIT_TABLES) as [CardId, string[]][]) if (tables.includes(table)) return card;
  return null;
}

const FIELD_LABELS: Record<string, string> = {
  retention_days: "Retention days", data_type: "Data type", interval_seconds: "Interval (seconds)", blur_mode: "Blur",
  schedule_days: "Days", schedule_start: "From", schedule_end: "Until", start_time: "Start", end_time: "End",
  workdays: "Workdays", late_tolerance_min: "Late tolerance (min)", early_tolerance_min: "Early tolerance (min)",
  is_default: "Default", match_type: "Match", category_key: "Category", channel_ids: "Channels", params: "Settings",
  scope_type: "Applies to", scope_id: "Scope", sort_order: "Order",
};
/** "retention_days" → "Retention days". */
export function fieldLabel(col: string): string {
  return FIELD_LABELS[col] ?? (col.charAt(0).toUpperCase() + col.slice(1)).replace(/_/g, " ");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** A short, readable form of a stored value. */
export function formatValue(v: unknown, col = ""): string {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (Array.isArray(v)) {
    if (v.length === 0) return "none";
    if ((col === "workdays" || col === "schedule_days") && v.every((d) => typeof d === "number" && d >= 0 && d <= 7)) {
      return v.map((d) => DAYS[(d as number) % 7]).join(", ");
    }
    return clip(v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x))).join(", "));
  }
  if (typeof v === "object") return clip(JSON.stringify(v));
  return clip(String(v));
}
const clip = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export interface FieldChange { field: string; from: string | null; to: string | null }

/** The fields a change touched, with before and after values when they were recorded. */
export function fieldChanges(r: HistoryRow): FieldChange[] {
  const d = detailsOf(r);
  const before = isObj(d.before) ? d.before : null;
  const after = isObj(d.after) ? d.after : null;
  const op = opOf(r);
  if (op === "update" && before && after) {
    return Object.keys(before).sort().map((k) => ({ field: fieldLabel(k), from: formatValue(before[k], k), to: formatValue(after[k], k) }));
  }
  if (op === "update" && Array.isArray(d.changed_columns)) {
    return d.changed_columns.filter((c): c is string => typeof c === "string").map((c) => ({ field: fieldLabel(c), from: null, to: null }));
  }
  return [];
}

const SUBJECT_KEYS = ["name", "label", "pattern", "data_type", "category_key", "day"] as const;
/** What the change was about ("Holiday 2027", "events"), from the recorded values, or null. */
export function subjectOf(r: HistoryRow): string | null {
  const d = detailsOf(r);
  for (const src of [d.row, d.after, d.before, d.key]) {
    if (!isObj(src)) continue;
    for (const k of SUBJECT_KEYS) {
      const v = src[k];
      if (typeof v === "string" && v.trim()) return clip(v.trim(), 50);
    }
  }
  return null;
}

/** "Retention period changed: events". */
export function describeHistory(r: HistoryRow): string {
  const what = describeAuditAction(r.action, r.target_type);
  const subject = subjectOf(r);
  return subject ? `${what}: ${subject}` : what;
}

export type UndoCheck = { ok: true } | { ok: false; why: string };

/** Whether the console offers Undo for an entry. The server re-checks everything. */
export function canUndo(r: HistoryRow, undoneBy?: number): UndoCheck {
  const d = detailsOf(r);
  const op = opOf(r);
  if (!r.target_type || !UNDOABLE.has(r.target_type) || r.action !== `${r.target_type}.${op}` || !["insert", "update", "delete"].includes(op)) {
    return { ok: false, why: "This kind of setting can't be undone here." };
  }
  if (undoneBy !== undefined) return { ok: false, why: "Already undone." };
  if (d.values_omitted === true) return { ok: false, why: "Too large to record its values, so it can't be undone." };
  const has = op === "update" ? isObj(d.before) && isObj(d.after) : op === "insert" ? isObj(d.after) : isObj(d.row);
  if (!isObj(d.key) || !has) return { ok: false, why: "Made before Undo existed, so its values were not recorded." };
  return { ok: true };
}

/** What undoing an entry does, in plain sentences, for the confirmation dialog. */
export function undoConsequences(r: HistoryRow): string[] {
  const op = opOf(r);
  const subject = subjectOf(r);
  const noun = describeAuditAction(r.action, r.target_type).replace(/ (added|changed|removed)$/, "");
  const name = subject ? `${noun} "${subject}"` : noun;
  if (op === "update") {
    const lines = fieldChanges(r).map((c) => `${c.field} goes back from ${c.to} to ${c.from}.`);
    return [`${name} is set back to how it was before this change.`, ...lines];
  }
  if (op === "insert") return [`${name} is removed again.`];
  return [`${name} is added back, with the settings it had when it was removed.`];
}

/** For each entry that was undone, the id of the undo entry (among the loaded rows). */
export function undoneMap(rows: readonly HistoryRow[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    const rev = detailsOf(r).reverts;
    if (typeof rev === "number") out.set(rev, r.id);
  }
  return out;
}

/** The id this entry reverts, if it is an undo. */
export function revertsOf(r: HistoryRow): number | null {
  const rev = detailsOf(r).reverts;
  return typeof rev === "number" ? rev : null;
}

/** Inclusive local-date range → ISO bounds [from, toExclusive); invalid or empty input → undefined. */
export function dateBounds(from: string, to: string): { gte?: string; lt?: string } {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const out: { gte?: string; lt?: string } = {};
  if (day.test(from)) { const d = new Date(`${from}T00:00:00`); if (!Number.isNaN(d.getTime())) out.gte = d.toISOString(); }
  if (day.test(to)) { const d = new Date(`${to}T00:00:00`); if (!Number.isNaN(d.getTime())) { d.setDate(d.getDate() + 1); out.lt = d.toISOString(); } }
  return out;
}

/** Friendly error text for a failed undo, by the server's hint. */
export function undoErrorText(e: unknown): string {
  if (isObj(e) && e.hint === "change_reason_required") return "A reason of 5 to 500 characters is required.";
  // Conflicts and unsupported entries carry a plain message from the server.
  if (e instanceof Error) return e.message;
  return isObj(e) && typeof e.message === "string" && e.message ? e.message : "Undo failed";
}
