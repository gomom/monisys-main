import { describe, expect, it } from "vitest";
import {
  cardStatus, CARD_GROUPS, LEGACY_PAGES, SETTING_ENTRIES, SETTINGS_CARDS, settingsContext, settingsOverviewSchema, searchSettings, setupChecklist, visibleAdminCards,
  type SettingsOverview,
} from "@/lib/settingsRegistry";

const base: SettingsOverview = settingsOverviewSchema.parse({
  generated_at: "2026-12-01T10:00:00Z",
  organization: { timezone: "Africa/Cairo", departments: 3, employees: 7, employees_bound: 6, unassigned_identities_7d: 0 },
  labeling: { active_seconds_7d: 10_000, uncategorized_seconds_7d: 500, privacy_rules: 1 },
  schedules: { schedules: 1, assignments: 2 },
  events: { rules_enabled: 2, rules_with_errors: 0, channels_enabled: 1, deliveries_failed_24h: 0 },
  reports: { schedules_enabled: 1, failed_7d: 0 },
  users: { approved: 5, pending: 0, invitations_pending: 0 },
  data: { agents: 4, agents_online: 3, agents_silent_7d: 0, screenshot_policies: 1, screenshot_retention_days: 30, events_retention_days: 180 },
  security: { license: { plan: "enterprise", status: "active", expires_at: null, trial_ends_at: null, valid: true }, dlp_policies_enabled: 0, admins: 2 },
  branding: { name: "Aroma", has_logo: true },
});
const mailOk = { configured: true, from: "monisys@example.com", problem: null };
const now = Date.parse("2026-12-01T10:00:00Z");

describe("settings cards", () => {
  it("eleven cards in three fixed groups; every page belongs to one card only", () => {
    expect(SETTINGS_CARDS).toHaveLength(11);
    expect(new Set(SETTINGS_CARDS.map((c) => c.group))).toEqual(new Set(CARD_GROUPS));
    const paths = SETTINGS_CARDS.flatMap((c) => c.pages.map((p) => p.path));
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).not.toContain("/admin/alert-rules");
    expect(paths).not.toContain(LEGACY_PAGES[0].path);
  });
  it("finds the card and page for a route (breadcrumb, tabs)", () => {
    expect(settingsContext("/admin/invitations")).toMatchObject({ card: { id: "users" }, page: { label: "Invitations" } });
    expect(settingsContext("/admin/audit")?.card.id).toBe("security");
    expect(settingsContext("/admin")).toBeNull();
    expect(settingsContext("/admin/auditing")).toBeNull();
    expect(settingsContext("/events")).toBeNull();
  });
  it("every search entry points at a page of its own card", () => {
    for (const e of SETTING_ENTRIES) {
      if (e.path === HISTORY_PAGE.path) continue; // the change history spans all cards
      expect(settingsContext(e.path)?.card.id, e.label).toBe(e.card);
    }
    expect(searchSettings("undo")[0]?.path).toBe(HISTORY_PAGE.path);
  });
});

describe("administration cards", () => {
  it("shows Companies only to a known platform administrator", () => {
    expect(visibleAdminCards(true).map((c) => c.label)).toEqual(["Change history", "Companies", "License", "Agent API reference", "System overview"]);
    for (const v of [false, undefined]) expect(visibleAdminCards(v).map((c) => c.id)).toEqual(["history", "license", "api", "system"]);
  });
  it("does not repeat a page of a task card", () => {
    const paths = SETTINGS_CARDS.flatMap((c) => c.pages.map((p) => p.path));
    for (const c of visibleAdminCards(true)) expect(paths).not.toContain(c.path);
  });
});

describe("settings search", () => {
  it("finds settings by the words admins type", () => {
    expect(searchSettings("smtp")[0].card).toBe("mail");
    expect(searchSettings("time zone")[0].label).toMatch(/time zone/i);
    expect(searchSettings("retention")[0].label).toMatch(/Retention/);
    expect(searchSettings("idle")[0].card).toBe("events");
    expect(searchSettings("invite")[0].path).toBe("/admin/invitations");
    expect(searchSettings("RÉTENTION")[0].card).toBe("data");
  });
  it("requires every word, ranks label matches first, limits results", () => {
    expect(searchSettings("webhook secret")[0].label).toBe("Webhook signing secret");
    expect(searchSettings("screenshot nonsenseword")).toEqual([]);
    expect(searchSettings("   ")).toEqual([]);
    expect(searchSettings("e", undefined, 3)).toHaveLength(3);
  });
});

describe("card status", () => {
  it("is calm when everything is set up", () => {
    const server = { site_url: "http://gomgom.local:3080", api_external_url: "http://gomgom.local:8000" };
    for (const c of SETTINGS_CARDS) expect(["ok", "info"], c.id).toContain(cardStatus(c.id, base, mailOk, true, now, server).tone);
    expect(cardStatus("address", base, mailOk, true, now)).toEqual({ tone: "info", text: "Checking…" });
    expect(cardStatus("data", base, mailOk, true, now).text).toBe("3 of 4 agents online · screenshots kept 30 days");
  });
  it("flags what needs attention", () => {
    const o = structuredClone(base);
    o.organization.employees = 0; o.schedules.assignments = 0; o.events.rules_with_errors = 1;
    o.users.pending = 2; o.data.agents_silent_7d = 1; o.labeling.uncategorized_seconds_7d = 3_000;
    o.security.license = { plan: "trial", status: "trial", expires_at: null, trial_ends_at: "2026-12-05T00:00:00Z", valid: true };
    expect(cardStatus("organization", o, mailOk, true, now)).toEqual({ tone: "attention", text: "No employees yet" });
    expect(cardStatus("schedules", o, mailOk, true, now).text).toBe("Schedules not assigned");
    expect(cardStatus("events", o, mailOk, true, now)).toEqual({ tone: "problem", text: "1 rule failing" });
    expect(cardStatus("users", o, mailOk, true, now).text).toBe("2 sign-ups waiting for approval");
    expect(cardStatus("data", o, mailOk, true, now).tone).toBe("problem");
    expect(cardStatus("data", { ...base, data: { ...base.data, agents_online: 0 } }, mailOk, true, now))
      .toEqual({ tone: "attention", text: "No agent online now (4 agents connected before)" });
    expect(cardStatus("labeling", o, mailOk, true, now).text).toBe("30% of time uncategorised");
    expect(cardStatus("security", o, mailOk, true, now).text).toBe("License ends in 4 days");
    expect(cardStatus("mail", o, { configured: false, from: null, problem: "x" }, true, now).text).toBe("Email not configured");
    expect(cardStatus("mail", o, null, true, now).text).toBe("Checking…");
    expect(cardStatus("security", base, mailOk, false, now).text).toBe("Console served over HTTP");
    expect(cardStatus("security", { ...base, security: { ...base.security, license: null } }, mailOk, true, now).tone).toBe("problem");
  });
});

describe("setup checklist", () => {
  it("tracks first-run steps", () => {
    expect(setupChecklist(base, mailOk).every((i) => i.done)).toBe(true);
    const fresh = structuredClone(base);
    fresh.data.agents = 0; fresh.organization.employees = 0; fresh.schedules.schedules = 0;
    fresh.events.rules_enabled = 0; fresh.reports.schedules_enabled = 0;
    expect(setupChecklist(fresh, null).filter((i) => !i.done).map((i) => i.id)).toEqual(["agent", "employees", "schedule", "mail", "rules"]);
  });
});

import { AUDITED_SETTINGS_TABLES, CARD_AUDIT_TABLES, describeAuditAction, HISTORY_PAGE, recentChangesByCard } from "@/lib/settingsRegistry";

describe("recent changes per card", () => {
  const row = (id: number, action: string, purpose: string | null = null, actor: string | null = "u1") => ({
    id, occurred_at: `2026-12-06T10:00:${String(id).padStart(2, "0")}Z`, actor_id: actor, actor_kind: actor ? "user" : "service",
    action, target_type: action.split(".")[0], purpose,
  });
  const who = (id: string | null, kind: string) => (id === "u1" ? "admin@example.com" : kind);

  it("words actions plainly", () => {
    expect(describeAuditAction("employees.delete", "employees")).toBe("Employee removed");
    expect(describeAuditAction("retention_policies.update", "retention_policies")).toBe("Retention period changed");
    expect(describeAuditAction("mystery_table.insert", "mystery_table")).toBe("mystery table added");
  });
  it("groups by card, newest first, at most three, with reasons", () => {
    const rows = [row(1, "employees.insert"), row(2, "employees.update"), row(3, "departments.delete", "Merged into Sales"),
      row(4, "employees.delete", "Left the company"), row(5, "retention_policies.update", "Legal advice", null), row(6, "activity_events.insert")];
    const r = recentChangesByCard(rows, who);
    expect(r.organization.map((c) => c.what)).toEqual(["Employee removed", "Department removed", "Employee changed"]);
    expect(r.organization[0]).toMatchObject({ who: "admin@example.com", reason: "Left the company" });
    expect(r.data[0]).toMatchObject({ who: "service", reason: "Legal advice" });
    expect(r.mail).toEqual([]);
    expect(Object.values(r).flat().some((c) => c.what.startsWith("activity events"))).toBe(false);
  });
  it("every audited table maps to exactly one card", () => {
    const all = Object.values(CARD_AUDIT_TABLES).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(AUDITED_SETTINGS_TABLES).toHaveLength(all.length);
  });
});
