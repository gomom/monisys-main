import { describe, expect, it } from "vitest";
import {
  canUndo, cardOfTable, dateBounds, describeHistory, fieldChanges, fieldLabel, formatValue, type HistoryRow, revertsOf,
  UNDOABLE_TABLES, undoConsequences, undoErrorText, undoneMap,
} from "@/lib/settingsHistory";
import { CARD_AUDIT_TABLES } from "@/lib/settingsRegistry";

const row = (over: Partial<HistoryRow>): HistoryRow => ({
  id: 10, occurred_at: "2026-12-06T10:00:00Z", actor_id: "u1", actor_kind: "user", action: "retention_policies.update",
  target_type: "retention_policies", purpose: null, details: {}, ...over,
});
const update = row({
  details: { changed_columns: ["retention_days", "updated_by"], key: { company_id: "c", data_type: "events" },
             before: { retention_days: 400 }, after: { retention_days: 200 } },
});

describe("undoable tables", () => {
  it("are all settings tables shown in the history", () => {
    const all = Object.values(CARD_AUDIT_TABLES).flat();
    for (const t of UNDOABLE_TABLES) expect(all).toContain(t);
  });
  it("map to their card", () => {
    expect(cardOfTable("retention_policies")).toBe("data");
    expect(cardOfTable("work_calendar_days")).toBe("schedules");
    expect(cardOfTable("nope")).toBeNull();
    expect(cardOfTable(null)).toBeNull();
  });
});

describe("wording", () => {
  it("labels fields and formats values", () => {
    expect(fieldLabel("retention_days")).toBe("Retention days");
    expect(fieldLabel("some_new_col")).toBe("Some new col");
    expect(formatValue(null)).toBe("empty");
    expect(formatValue("")).toBe("empty");
    expect(formatValue(true)).toBe("on");
    expect(formatValue(false)).toBe("off");
    expect(formatValue(0)).toBe("0");
    expect(formatValue([])).toBe("none");
    expect(formatValue([1, 2, 7], "workdays")).toBe("Mon, Tue, Sun");
    expect(formatValue({ min_minutes: 30 })).toBe('{"min_minutes":30}');
    expect(formatValue("x".repeat(100)).length).toBe(60);
  });
  it("describes changes with before and after", () => {
    expect(fieldChanges(update)).toEqual([{ field: "Retention days", from: "400", to: "200" }]);
    expect(describeHistory(update)).toBe("Retention period changed: events");
  });
  it("older entries list column names only", () => {
    const old = row({ details: { changed_columns: ["retention_days"] } });
    expect(fieldChanges(old)).toEqual([{ field: "Retention days", from: null, to: null }]);
    expect(fieldChanges(row({ details: null }))).toEqual([]);
  });
  it("names the subject from the stored row", () => {
    const del = row({ action: "work_calendar_days.delete", target_type: "work_calendar_days", details: { key: { id: "h" }, row: { id: "h", name: "Eid", day: "2027-03-20" } } });
    expect(describeHistory(del)).toBe("Holiday removed: Eid");
    expect(undoConsequences(del)).toEqual(['Holiday "Eid" is added back, with the settings it had when it was removed.']);
  });
  it("explains what an undo does", () => {
    expect(undoConsequences(update)).toEqual([
      'Retention period "events" is set back to how it was before this change.',
      "Retention days goes back from 200 to 400.",
    ]);
    const ins = row({ action: "classification_rules.insert", target_type: "classification_rules", details: { key: { id: "r" }, after: { pattern: "slack" } } });
    expect(undoConsequences(ins)).toEqual(['Category rule "slack" is removed again.']);
  });
});

describe("canUndo", () => {
  it("allows recorded changes, additions and removals of undoable tables", () => {
    expect(canUndo(update)).toEqual({ ok: true });
    expect(canUndo(row({ action: "retention_policies.insert", details: { key: {}, after: {} } }))).toEqual({ ok: true });
    expect(canUndo(row({ action: "retention_policies.delete", details: { key: {}, row: {} } }))).toEqual({ ok: true });
  });
  it("refuses other tables, old entries, omitted values and undone entries", () => {
    expect(canUndo(row({ action: "user_roles.update", target_type: "user_roles", details: update.details })).ok).toBe(false);
    expect(canUndo(row({ details: { changed_columns: ["retention_days"] } }))).toEqual({ ok: false, why: "Made before Undo existed, so its values were not recorded." });
    expect(canUndo(row({ details: { values_omitted: true, key: {} } })).ok).toBe(false);
    expect(canUndo(update, 99)).toEqual({ ok: false, why: "Already undone." });
    expect(canUndo(row({ action: "retention_policies.truncate" })).ok).toBe(false);
    expect(canUndo(row({ action: "retention_policies.delete", details: { key: {}, after: {} } })).ok).toBe(false);
  });
  it("finds undo entries among loaded rows", () => {
    const u = row({ id: 11, details: { reverts: 10 } });
    expect(undoneMap([update, u]).get(10)).toBe(11);
    expect(revertsOf(u)).toBe(10);
    expect(revertsOf(update)).toBeNull();
    expect(undoneMap([row({ details: { reverts: "10" } })]).size).toBe(0);
  });
});

describe("dates and errors", () => {
  it("turns a local date range into bounds, ignoring bad input", () => {
    const b = dateBounds("2026-12-01", "2026-12-01");
    expect(new Date(b.lt as string).getTime() - new Date(b.gte as string).getTime()).toBe(24 * 3600 * 1000);
    expect(dateBounds("", "")).toEqual({});
    expect(dateBounds("12/01/2026", "x")).toEqual({});
  });
  it("words undo errors", () => {
    expect(undoErrorText({ message: "A reason", hint: "change_reason_required" })).toBe("A reason of 5 to 500 characters is required.");
    expect(undoErrorText({ message: "This setting was changed again since.", hint: "revert_conflict" })).toBe("This setting was changed again since.");
    expect(undoErrorText(new Error("boom"))).toBe("boom");
    expect(undoErrorText(null)).toBe("Undo failed");
  });
});
