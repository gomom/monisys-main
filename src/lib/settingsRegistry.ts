/**
 * Settings registry (docs/ideas/settings-redesign.md, Phase 1): the ten task cards of the Settings
 * home, the pages behind each card (shown as tabs on those pages), a search index of individual
 * settings, and the status/checklist logic. Pure data and functions; unit-tested.
 *
 * Routes are unchanged: a card groups existing pages, so old links keep working.
 */
import { z } from "zod";
import { addressStatus, type ServerInfo } from "@/lib/serverAddress";

export type CardId =
  | "organization" | "labeling" | "schedules" | "events" | "reports"
  | "users" | "data" | "mail" | "security" | "address" | "branding";

export interface SettingsPage { path: string; label: string }
export type CardGroup = "People & time" | "Monitoring" | "System";
export interface SettingsCard { id: CardId; group: CardGroup; title: string; description: string; pages: SettingsPage[] }

/** Fixed order (people remember positions; status never reorders cards), grouped for scanning. */
export const CARD_GROUPS: CardGroup[] = ["People & time", "Monitoring", "System"];

export const SETTINGS_CARDS: SettingsCard[] = [
  { id: "users", group: "People & time", title: "Users & access", description: "Console accounts, approval of sign-ups, invitations and roles with their department scope.",
    pages: [{ path: "/admin/users", label: "Users" }, { path: "/admin/invitations", label: "Invitations" }, { path: "/admin/role-assignments", label: "Role assignments" }] },
  { id: "organization", group: "People & time", title: "Organization", description: "Departments, monitored employees, the agent identities bound to them, console accounts for self-monitoring, company time zone.",
    pages: [{ path: "/admin/organization", label: "Organization & employees" }] },
  { id: "schedules", group: "People & time", title: "Work schedules", description: "Working hours, breaks and tolerances, holidays, and which employees or departments follow which schedule.",
    pages: [{ path: "/admin/schedules", label: "Work schedules" }] },
  { id: "labeling", group: "Monitoring", title: "Productivity labeling", description: "Which category each app and website belongs to, how categories count toward productivity, and what is redacted before storage.",
    pages: [{ path: "/admin/activity-rules", label: "Categories & privacy" }, { path: "/admin/productivity-ratings", label: "Ratings" }, { path: "/admin/app-rules", label: "App & website rules (legacy)" }] },
  { id: "events", group: "Monitoring", title: "Events & notifications", description: "Rules that turn behaviour into events (late start, inactivity, restricted sites, keywords) and the email or webhook channels that deliver them.",
    pages: [{ path: "/admin/event-rules", label: "Event rules & channels" }] },
  { id: "reports", group: "Monitoring", title: "Report distribution", description: "Workforce, attendance and events reports emailed as CSV on a daily, weekly or monthly schedule.",
    pages: [{ path: "/admin/reports", label: "Report distribution" }] },
  { id: "data", group: "Monitoring", title: "Data collection & storage", description: "Screenshot policies, monitoring pauses and retention periods; agent health, background jobs and the storage estimate.",
    pages: [{ path: "/admin/evidence", label: "Evidence & retention" }, { path: "/admin/system-status", label: "System status" }] },
  { id: "security", group: "System", title: "Security", description: "Connection protocol and API address, license, DLP policies and the tamper-evident audit log.",
    pages: [{ path: "/admin/security", label: "Overview" }, { path: "/admin/policies", label: "DLP policies" }, { path: "/admin/audit", label: "Audit log" }] },
  { id: "address", group: "System", title: "Server address", description: "The address agents and people use to reach this server, whether agents really use it, and how to make it stable.",
    pages: [{ path: "/admin/server-address", label: "Server address" }] },
  { id: "mail", group: "System", title: "Mail server", description: "Whether outgoing email (notifications, reports) is configured, the sender address, and how to change it.",
    pages: [{ path: "/admin/mail-server", label: "Mail server" }] },
  { id: "branding", group: "System", title: "Branding", description: "Product name, logo and colours of the console.",
    pages: [{ path: "/admin/branding", label: "Branding" }] },
];

/** All settings changes, filterable, with Undo (Settings Phase 4). */
export const HISTORY_PAGE: SettingsPage = { path: "/admin/settings-history", label: "Change history" };

/** Pages outside the task cards: shown as their own section of cards, without a status line. */
export interface AdminCard extends SettingsPage { id: "history" | "companies" | "license" | "api" | "system"; description: string; platformOnly?: boolean }
export const ADMIN_CARDS: AdminCard[] = [
  { ...HISTORY_PAGE, id: "history", description: "Every settings change: who, what, when and why, with Undo for simple settings." },
  { path: "/admin/companies", label: "Companies", id: "companies", platformOnly: true, description: "Every company on this server, each with its own users, devices and subscription." },
  { path: "/admin/licenses", label: "License", id: "license", description: "Plan, devices, seats and license keys." },
  { path: "/admin/api-docs", label: "Agent API reference", id: "api", description: "The REST endpoint desktop agents use to submit activity, with authentication and request examples." },
  { path: "/admin/system", label: "System overview", id: "system", description: "Platform features, architecture and documentation." },
];
/** Fails closed: a platform-only card stays hidden until the account is known to be a platform administrator. */
export const visibleAdminCards = (isPlatformAdmin: boolean | undefined): AdminCard[] =>
  ADMIN_CARDS.filter((c) => !c.platformOnly || isPlatformAdmin === true);

/** Retired from the hub; route kept for old links. */
export const LEGACY_PAGES: SettingsPage[] = [
  { path: "/admin/shifts", label: "Shift management (legacy)" },
];

const matchesPath = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** The card and page for a settings route, for the breadcrumb and the sibling tabs; null elsewhere. */
export function settingsContext(pathname: string): { card: SettingsCard; page: SettingsPage } | null {
  for (const card of SETTINGS_CARDS) {
    const page = card.pages.find((p) => matchesPath(pathname, p.path));
    if (page) return { card, page };
  }
  return null;
}

// ---- search --------------------------------------------------------------------------------

/** highImpact: changing it asks for a confirmation and a reason (Phase 2; enforced in the database). */
export interface SettingEntry { label: string; card: CardId; path: string; keywords: string[]; highImpact?: boolean }

/** Individual settings, with the words admins actually type. */
export const SETTING_ENTRIES: SettingEntry[] = [
  { card: "organization", path: "/admin/organization", label: "Departments and department tree", keywords: ["department", "team", "hierarchy", "structure", "subtree"], highImpact: true },
  { card: "organization", path: "/admin/organization", label: "Monitored employees (add, archive, delete)", keywords: ["employee", "staff", "people", "person", "archive"], highImpact: true },
  { card: "organization", path: "/admin/organization", label: "Bind agent usernames and devices to employees", keywords: ["identity", "username", "device", "bind", "agent", "computer"] },
  { card: "organization", path: "/admin/organization", label: "Unassigned activity", keywords: ["unbound", "unknown", "unassigned", "identity"] },
  { card: "organization", path: "/admin/organization", label: "Console account for self-monitoring (My activity)", keywords: ["self-monitoring", "employee account", "link", "portal", "my activity"] },
  { card: "organization", path: "/admin/organization", label: "Company time zone and first day of the week", keywords: ["timezone", "time zone", "week start", "monday", "sunday", "saturday", "reporting time"] },
  { card: "labeling", path: "/admin/activity-rules", label: "Categorise apps and websites", keywords: ["category", "classify", "classification", "app", "website", "domain", "site", "uncategorized"] },
  { card: "labeling", path: "/admin/activity-rules", label: "Privacy rules: redact or exclude titles, URLs and paths", keywords: ["privacy", "redact", "exclude", "title", "url", "gdpr", "mask"], highImpact: true },
  { card: "labeling", path: "/admin/productivity-ratings", label: "Productive, neutral or unproductive rating per category", keywords: ["rating", "productive", "unproductive", "neutral", "score"] },
  { card: "labeling", path: "/admin/productivity-ratings", label: "Department overrides of ratings", keywords: ["department", "override", "rating"] },
  { card: "labeling", path: "/admin/app-rules", label: "Legacy app and website rules", keywords: ["app rules", "legacy", "classic"] },
  { card: "schedules", path: "/admin/schedules", label: "Working hours, breaks and late/early tolerances", keywords: ["schedule", "shift", "hours", "break", "lunch", "tolerance", "late", "early"] },
  { card: "schedules", path: "/admin/schedules", label: "Holidays and calendar exceptions", keywords: ["holiday", "calendar", "exception", "day off", "weekend"] },
  { card: "schedules", path: "/admin/schedules", label: "Assign schedules to employees or departments", keywords: ["assign", "assignment", "schedule"] },
  { card: "events", path: "/admin/event-rules", label: "Event rules (late start, absence, inactivity, restricted sites, keywords)", keywords: ["event", "rule", "alert", "threshold", "late", "absence", "idle", "inactive", "inactivity", "keyword", "website", "restricted"] },
  { card: "events", path: "/admin/event-rules", label: "Notification channels: email and webhooks", keywords: ["notification", "channel", "email", "webhook", "recipient", "notify"] },
  { card: "events", path: "/admin/event-rules", label: "Webhook signing secret", keywords: ["secret", "hmac", "signature", "webhook"] },
  { card: "events", path: "/admin/event-rules", label: "Notification delivery log", keywords: ["delivery", "log", "failed", "sent"] },
  { card: "reports", path: "/admin/reports", label: "Scheduled email reports (CSV)", keywords: ["report", "schedule", "email", "csv", "daily", "weekly", "monthly", "export"] },
  { card: "reports", path: "/admin/reports", label: "Report send history", keywords: ["history", "sent", "failed", "report"] },
  { card: "users", path: "/admin/users", label: "Approve, suspend and remove console users", keywords: ["user", "account", "approve", "pending", "suspend", "login", "sign up"], highImpact: true },
  { card: "users", path: "/admin/users", label: "Create a console user", keywords: ["create", "new user", "password", "account"] },
  { card: "users", path: "/admin/invitations", label: "Invite people by email", keywords: ["invite", "invitation", "email"] },
  { card: "users", path: "/admin/role-assignments", label: "Roles and department scope (admin, manager, viewer, analyst, auditor, employee)", keywords: ["role", "permission", "access", "manager", "viewer", "auditor", "analyst", "employee", "scope"], highImpact: true },
  { card: "data", path: "/admin/evidence", label: "Screenshot policies (interval, schedule, blur)", keywords: ["screenshot", "capture", "interval", "blur", "evidence"] },
  { card: "data", path: "/admin/evidence", label: "Monitoring pauses", keywords: ["pause", "stop monitoring", "break", "privacy"] },
  { card: "data", path: "/admin/evidence", label: "Retention periods per data type", keywords: ["retention", "delete", "keep", "storage", "days", "gdpr", "purge"], highImpact: true },
  { card: "data", path: "/admin/system-status", label: "Agents online, background jobs and queues", keywords: ["status", "health", "agent", "online", "offline", "cron", "job", "queue"] },
  { card: "data", path: "/admin/system-status", label: "Storage estimate", keywords: ["storage", "disk", "size", "space", "estimate"] },
  { card: "mail", path: "/admin/mail-server", label: "Outgoing email (SMTP) status and sender address", keywords: ["smtp", "mail", "email", "sender", "server", "from address"] },
  { card: "security", path: "/admin/security", label: "HTTPS / TLS and the API address", keywords: ["https", "tls", "ssl", "certificate", "protocol", "api", "address", "url"] },
  { card: "security", path: "/admin/security", label: "License status", keywords: ["license", "plan", "seats", "expiry"] },
  { card: "security", path: "/admin/policies", label: "DLP policies (versioned, approved, simulated)", keywords: ["dlp", "policy", "data loss", "block", "usb"], highImpact: true },
  { card: "security", path: "/admin/settings-history", label: "Settings change history and undo", keywords: ["history", "undo", "revert", "roll back", "who changed", "changes", "restore"] },
  { card: "security", path: "/admin/audit", label: "Audit log and chain verification", keywords: ["audit", "log", "history", "who changed", "verify", "tamper"] },
  { card: "address", path: "/admin/server-address", label: "Server address (IP, DNS name, agents can't connect)", keywords: ["address", "ip", "dns", "hostname", "local", "mdns", "server url", "agent offline", "cannot connect", "network"], highImpact: true },
  { card: "branding", path: "/admin/branding", label: "Product name, logo and colours", keywords: ["brand", "logo", "colour", "color", "name", "theme"] },
];

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * Ranked search over settings: every word of the query must appear in the label, a keyword or the
 * card title. Label matches rank above keyword matches. At most `limit` results.
 */
export function searchSettings(query: string, entries: readonly SettingEntry[] = SETTING_ENTRIES, limit = 8): SettingEntry[] {
  const words = norm(query).split(/\s+/).filter((w) => w.length > 0).slice(0, 8);
  if (words.length === 0) return [];
  const title = new Map(SETTINGS_CARDS.map((c) => [c.id, norm(c.title)]));
  const scored: { e: SettingEntry; score: number; i: number }[] = [];
  entries.forEach((e, i) => {
    const label = norm(e.label);
    const keys = e.keywords.map(norm);
    let score = 0;
    for (const w of words) {
      if (label.startsWith(w)) score += 4;
      else if (label.includes(w)) score += 3;
      else if (keys.some((k) => k === w)) score += 3;
      else if (keys.some((k) => k.includes(w))) score += 2;
      else if (title.get(e.card)?.includes(w)) score += 1;
      else return;
    }
    scored.push({ e, score, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, Math.max(0, limit)).map((x) => x.e);
}

// ---- status --------------------------------------------------------------------------------

const n = z.number().finite();
export const settingsOverviewSchema = z.object({
  generated_at: z.string(),
  organization: z.object({ timezone: z.string().nullable(), departments: n, employees: n, employees_bound: n, unassigned_identities_7d: n }),
  labeling: z.object({ active_seconds_7d: n, uncategorized_seconds_7d: n, privacy_rules: n }),
  schedules: z.object({ schedules: n, assignments: n }),
  events: z.object({ rules_enabled: n, rules_with_errors: n, channels_enabled: n, deliveries_failed_24h: n }),
  reports: z.object({ schedules_enabled: n, failed_7d: n }),
  users: z.object({ approved: n, pending: n, invitations_pending: n }),
  data: z.object({ agents: n, agents_online: n, agents_silent_7d: n, screenshot_policies: n, screenshot_retention_days: n.nullable(), events_retention_days: n.nullable() }),
  security: z.object({
    license: z.object({ plan: z.string().nullable(), status: z.string().nullable(), expires_at: z.string().nullable(), trial_ends_at: z.string().nullable(), valid: z.boolean().nullable() }).nullable(),
    dlp_policies_enabled: n,
    admins: n,
  }),
  branding: z.object({ name: z.string().nullable().optional(), has_logo: z.boolean().optional() }),
  // Phase 3; older servers omit it.
  address: z.object({ agents_by_host: z.array(z.object({ host: z.string().nullable(), agents: n, last_seen: z.string().nullable() })) })
    .default({ agents_by_host: [] }),
});
export type SettingsOverview = z.infer<typeof settingsOverviewSchema>;

/** Outgoing email as reported by the notify-status function; null while unknown. */
export interface MailStatus { configured: boolean; from: string | null; problem: string | null }

export type Tone = "ok" | "attention" | "problem" | "info";
export interface CardStatus { tone: Tone; text: string }

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const DAY = 86_400_000;

/** One short status line per card. `now`, `secure` and `server` are parameters so the logic is testable. */
export function cardStatus(id: CardId, o: SettingsOverview, mail: MailStatus | null, secure: boolean, now = Date.now(), server: ServerInfo | null | undefined = undefined): CardStatus {
  switch (id) {
    case "address":
      if (server === undefined) return { tone: "info", text: "Checking…" };
      return addressStatus(server, o.address.agents_by_host);
    case "organization": {
      if (o.organization.employees === 0) return { tone: "attention", text: "No employees yet" };
      if (o.organization.unassigned_identities_7d > 0) return { tone: "attention", text: `${plural(o.organization.unassigned_identities_7d, "unassigned identity", "unassigned identities")} this week` };
      return { tone: "ok", text: `${plural(o.organization.employees, "employee")} · ${plural(o.organization.departments, "department")}` };
    }
    case "labeling": {
      const { active_seconds_7d: a, uncategorized_seconds_7d: u } = o.labeling;
      if (a === 0) return { tone: "info", text: "No activity this week" };
      const pct = Math.round((100 * u) / a);
      return pct >= 20 ? { tone: "attention", text: `${pct}% of time uncategorised` } : { tone: "ok", text: `${pct}% uncategorised` };
    }
    case "schedules":
      if (o.schedules.schedules === 0) return { tone: "attention", text: "No work schedule yet" };
      if (o.schedules.assignments === 0) return { tone: "attention", text: "Schedules not assigned" };
      return { tone: "ok", text: `${plural(o.schedules.schedules, "schedule")} · ${plural(o.schedules.assignments, "assignment")}` };
    case "events":
      if (o.events.rules_with_errors > 0) return { tone: "problem", text: `${plural(o.events.rules_with_errors, "rule")} failing` };
      if (o.events.deliveries_failed_24h > 0) return { tone: "problem", text: `${plural(o.events.deliveries_failed_24h, "delivery", "deliveries")} failed today` };
      if (o.events.rules_enabled === 0) return { tone: "info", text: "No rules yet" };
      return { tone: "ok", text: `${plural(o.events.rules_enabled, "rule")} · ${plural(o.events.channels_enabled, "channel")}` };
    case "reports":
      if (o.reports.failed_7d > 0) return { tone: "problem", text: `${plural(o.reports.failed_7d, "report")} failed this week` };
      if (o.reports.schedules_enabled === 0) return { tone: "info", text: "No scheduled reports" };
      return { tone: "ok", text: `${plural(o.reports.schedules_enabled, "schedule")}` };
    case "users":
      if (o.users.pending > 0) return { tone: "attention", text: `${plural(o.users.pending, "sign-up")} waiting for approval` };
      return { tone: "ok", text: `${plural(o.users.approved, "user")}${o.users.invitations_pending ? ` · ${plural(o.users.invitations_pending, "invitation")} open` : ""}` };
    case "data":
      if (o.data.agents === 0) return { tone: "attention", text: "No agent connected yet" };
      if (o.data.agents_silent_7d > 0) return { tone: "problem", text: `${plural(o.data.agents_silent_7d, "agent")} silent over 7 days` };
      if (o.data.agents_online === 0) return { tone: "attention", text: `No agent online now (${plural(o.data.agents, "agent")} connected before)` };
      return { tone: "ok", text: `${o.data.agents_online} of ${o.data.agents} agents online · screenshots kept ${o.data.screenshot_retention_days ?? "—"} days` };
    case "mail":
      if (!mail) return { tone: "info", text: "Checking…" };
      return mail.configured ? { tone: "ok", text: `Sending from ${mail.from ?? "configured address"}` } : { tone: "attention", text: "Email not configured" };
    case "security": {
      const lic = o.security.license;
      if (!lic || lic.valid === false) return { tone: "problem", text: "License not valid" };
      const end = lic.expires_at ?? lic.trial_ends_at;
      const days = end ? Math.ceil((new Date(end).getTime() - now) / DAY) : null;
      if (days !== null && Number.isFinite(days) && days <= 14) return { tone: "attention", text: `License ends in ${plural(Math.max(days, 0), "day")}` };
      if (!secure) return { tone: "attention", text: "Console served over HTTP" };
      return { tone: "ok", text: `HTTPS · ${plural(o.security.admins, "admin")}` };
    }
    case "branding":
      return { tone: "info", text: o.branding.has_logo ? `${o.branding.name ?? "Custom"} · logo set` : (o.branding.name ?? "Default branding") };
  }
}

// ---- setup checklist -----------------------------------------------------------------------

export interface ChecklistItem { id: string; label: string; done: boolean; path: string }

/** First-run steps; the home shows them until all are done (or the viewer hides the list). */
export function setupChecklist(o: SettingsOverview, mail: MailStatus | null): ChecklistItem[] {
  return [
    { id: "agent", label: "Connect a first agent", done: o.data.agents > 0, path: "/admin/api-docs" },
    { id: "employees", label: "Add employees and bind them to agent usernames or devices", done: o.organization.employees > 0 && o.organization.employees_bound > 0, path: "/admin/organization" },
    { id: "schedule", label: "Create a work schedule and assign it", done: o.schedules.schedules > 0 && o.schedules.assignments > 0, path: "/admin/schedules" },
    { id: "mail", label: "Configure outgoing email", done: mail?.configured === true, path: "/admin/mail-server" },
    { id: "rules", label: "Add an event rule or a scheduled report", done: o.events.rules_enabled > 0 || o.reports.schedules_enabled > 0, path: "/admin/event-rules" },
  ];
}

// ---- recent changes (Phase 2) -----------------------------------------------------------------

/** Which audited tables belong to which card (the audit log's target_type). */
export const CARD_AUDIT_TABLES: Record<CardId, string[]> = {
  users: ["user_roles", "profiles", "invitations"],
  organization: ["employees", "departments", "employee_identities", "companies"],
  schedules: ["work_schedules", "work_schedule_assignments", "work_calendar_days"],
  labeling: ["classification_rules", "privacy_rules", "activity_categories", "department_category_ratings", "app_rules"],
  events: ["event_rules", "event_rule_targets", "notification_channels"],
  reports: ["report_schedules"],
  data: ["retention_policies", "screenshot_policies", "monitoring_pauses"],
  security: ["dlp_policies", "licenses", "agent_keys"],
  mail: [],
  address: [],
  branding: ["branding"],
};
export const AUDITED_SETTINGS_TABLES = [...new Set(Object.values(CARD_AUDIT_TABLES).flat())];

const NOUNS: Record<string, string> = {
  user_roles: "Role", profiles: "User", invitations: "Invitation", employees: "Employee", departments: "Department",
  employee_identities: "Agent identity", companies: "Company", work_schedules: "Work schedule", work_schedule_assignments: "Schedule assignment",
  work_calendar_days: "Holiday", classification_rules: "Category rule", privacy_rules: "Privacy rule", activity_categories: "Category",
  department_category_ratings: "Rating override", app_rules: "App rule", event_rules: "Event rule", event_rule_targets: "Rule target",
  notification_channels: "Notification channel", report_schedules: "Report schedule", retention_policies: "Retention period",
  screenshot_policies: "Screenshot policy", monitoring_pauses: "Monitoring pause", dlp_policies: "DLP policy", licenses: "License",
  agent_keys: "Agent key", branding: "Branding",
};
const VERBS: Record<string, string> = { insert: "added", update: "changed", delete: "removed" };

export interface AuditRow { id: number; occurred_at: string; actor_id: string | null; actor_kind: string; action: string; target_type: string | null; purpose: string | null }
export interface RecentChange { id: number; when: string; who: string; what: string; reason: string | null }

/** Plain wording for an audit action such as "employees.delete" → "Employee removed". */
export function describeAuditAction(action: string, targetType: string | null): string {
  const [table, op] = action.split(".");
  const noun = NOUNS[targetType ?? table] ?? NOUNS[table] ?? (targetType ?? table).replace(/_/g, " ");
  return `${noun} ${VERBS[op] ?? op ?? "changed"}`;
}

/** The newest `limit` changes per card, newest first. `who` resolves an actor id to a name. */
export function recentChangesByCard(rows: readonly AuditRow[], who: (actorId: string | null, kind: string) => string, limit = 3): Record<CardId, RecentChange[]> {
  const byTable = new Map<string, CardId>();
  for (const [card, tables] of Object.entries(CARD_AUDIT_TABLES) as [CardId, string[]][]) for (const t of tables) byTable.set(t, card);
  const out = Object.fromEntries(SETTINGS_CARDS.map((c) => [c.id, [] as RecentChange[]])) as Record<CardId, RecentChange[]>;
  for (const r of [...rows].sort((a, b) => b.id - a.id)) {
    const card = r.target_type ? byTable.get(r.target_type) : undefined;
    if (!card || out[card].length >= limit) continue;
    out[card].push({ id: r.id, when: r.occurred_at, who: who(r.actor_id, r.actor_kind), what: describeAuditAction(r.action, r.target_type), reason: r.purpose });
  }
  return out;
}
