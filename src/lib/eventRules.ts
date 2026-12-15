/**
 * Event rule catalogue for the console (K4). Parameter limits mirror event_rule_params_valid()
 * in supabase/migrations/20261201100500_k4_events.sql; the database is the final check.
 */
export { describeEvent } from "../../supabase/functions/_shared/notify";

export type ParamField = "min_minutes" | "max_minutes" | "category" | "app" | "domain" | "keyword";
export type RuleType = {
  type: string;
  label: string;
  group: "Work schedule" | "Productivity" | "Apps & websites" | "Behaviour";
  period: "day" | "hour" | "moment";
  fields: ParamField[];
  defaults: Record<string, string | number>;
  limits?: { min: number; max: number };
  help: string;
};

export const RULE_TYPES: RuleType[] = [
  { type: "late_start", label: "Late start", group: "Work schedule", period: "day", fields: ["min_minutes"], defaults: { min_minutes: 0 }, limits: { min: 0, max: 600 },
    help: "First activity later than the schedule's start plus its tolerance, by at least N minutes after the start." },
  { type: "early_departure", label: "Early departure", group: "Work schedule", period: "day", fields: ["min_minutes"], defaults: { min_minutes: 0 }, limits: { min: 0, max: 600 },
    help: "Last activity earlier than the schedule's end minus its tolerance, by at least N minutes before the end." },
  { type: "absence", label: "Absence", group: "Work schedule", period: "day", fields: [], defaults: {},
    help: "A workday with no activity and no approved offline time (holidays and time off excluded)." },
  { type: "overtime", label: "Overtime", group: "Work schedule", period: "day", fields: ["min_minutes"], defaults: { min_minutes: 60 }, limits: { min: 1, max: 720 },
    help: "Time at work at least N minutes longer than the scheduled hours." },
  { type: "unproductive_day", label: "Unproductive time per day", group: "Productivity", period: "day", fields: ["min_minutes"], defaults: { min_minutes: 60 }, limits: { min: 1, max: 1440 },
    help: "Unproductive time of at least N minutes in an attendance day." },
  { type: "low_productive_day", label: "Low productive time", group: "Productivity", period: "day", fields: ["max_minutes"], defaults: { max_minutes: 240 }, limits: { min: 1, max: 1440 },
    help: "Productive time below N minutes on a workday the person was present." },
  { type: "unproductive_hour", label: "Unproductive time per hour", group: "Productivity", period: "hour", fields: ["min_minutes"], defaults: { min_minutes: 15 }, limits: { min: 1, max: 60 },
    help: "Unproductive time of at least N minutes within one clock hour." },
  { type: "category_day", label: "Category time per day", group: "Apps & websites", period: "day", fields: ["category", "min_minutes"], defaults: { category: "", min_minutes: 60 }, limits: { min: 1, max: 1440 },
    help: "Time in a category (e.g. social media, AI platforms, video conferencing) of at least N minutes in a day." },
  { type: "category_hour", label: "Category time per hour", group: "Apps & websites", period: "hour", fields: ["category", "min_minutes"], defaults: { category: "", min_minutes: 20 }, limits: { min: 1, max: 60 },
    help: "Time in a category of at least N minutes within one hour." },
  { type: "app_day", label: "App time per day", group: "Apps & websites", period: "day", fields: ["app", "min_minutes"], defaults: { app: "", min_minutes: 120 }, limits: { min: 1, max: 1440 },
    help: "Time in apps whose name contains the text, at least N minutes in a day." },
  { type: "app_hour", label: "App time per hour", group: "Apps & websites", period: "hour", fields: ["app", "min_minutes"], defaults: { app: "", min_minutes: 30 }, limits: { min: 1, max: 60 },
    help: "Time in apps whose name contains the text, at least N minutes within one hour." },
  { type: "site_visit", label: "Restricted website visited", group: "Apps & websites", period: "hour", fields: ["domain"], defaults: { domain: "" },
    help: "Any active time on the domain or its subdomains (one event per hour)." },
  { type: "inactivity", label: "Inactivity", group: "Behaviour", period: "moment", fields: ["min_minutes"], defaults: { min_minutes: 30 }, limits: { min: 5, max: 600 },
    help: "One continuous idle stretch of at least N minutes." },
  { type: "title_keyword", label: "Keyword in window title", group: "Behaviour", period: "hour", fields: ["keyword"], defaults: { keyword: "" },
    help: "A window or page title contains the keyword (case-insensitive; one event per hour). Titles removed by privacy rules are never matched." },
];

export const ruleType = (t: string): RuleType | undefined => RULE_TYPES.find((r) => r.type === t);

const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/;

/** Builds the params object for a rule type from form values; returns an error message instead when invalid. */
export function buildParams(type: string, values: Record<string, string>): { params: Record<string, string | number> } | { error: string } {
  const rt = ruleType(type);
  if (!rt) return { error: "Choose a rule type" };
  const params: Record<string, string | number> = {};
  for (const f of rt.fields) {
    const raw = (values[f] ?? "").trim();
    if (f === "min_minutes" || f === "max_minutes") {
      const n = Number(raw);
      if (raw === "" || !Number.isInteger(n) || !rt.limits || n < rt.limits.min || n > rt.limits.max) {
        return { error: `Minutes must be a whole number from ${rt.limits?.min} to ${rt.limits?.max}` };
      }
      params[f] = n;
    } else if (f === "category") {
      if (!/^[a-z0-9][a-z0-9 _-]{0,63}$/.test(raw)) return { error: "Choose a category" };
      params[f] = raw;
    } else if (f === "app") {
      if (raw.length < 1 || raw.length > 100) return { error: "App text must be 1-100 characters" };
      params[f] = raw;
    } else if (f === "domain") {
      const d = raw.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      if (d.length > 253 || !DOMAIN.test(d)) return { error: "Enter a domain such as example.com" };
      params[f] = d;
    } else if (f === "keyword") {
      if (raw.length < 2 || raw.length > 100) return { error: "Keyword must be 2-100 characters" };
      params[f] = raw;
    }
  }
  return { params };
}

/** Short human summary of a rule's condition. */
export function ruleSummary(type: string, params: unknown): string {
  const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
  const n = (k: string) => (typeof p[k] === "number" ? p[k] : "?");
  switch (type) {
    case "late_start": return `late ≥ ${n("min_minutes")} min after start (beyond tolerance)`;
    case "early_departure": return `left ≥ ${n("min_minutes")} min before end (beyond tolerance)`;
    case "absence": return "absent on a workday";
    case "overtime": return `≥ ${n("min_minutes")} min over the schedule`;
    case "unproductive_day": return `unproductive ≥ ${n("min_minutes")} min / day`;
    case "low_productive_day": return `productive < ${n("max_minutes")} min / day`;
    case "unproductive_hour": return `unproductive ≥ ${n("min_minutes")} min / hour`;
    case "category_day": return `${String(p.category ?? "?")} ≥ ${n("min_minutes")} min / day`;
    case "category_hour": return `${String(p.category ?? "?")} ≥ ${n("min_minutes")} min / hour`;
    case "app_day": return `app "${String(p.app ?? "?")}" ≥ ${n("min_minutes")} min / day`;
    case "app_hour": return `app "${String(p.app ?? "?")}" ≥ ${n("min_minutes")} min / hour`;
    case "site_visit": return `visited ${String(p.domain ?? "?")}`;
    case "inactivity": return `idle ≥ ${n("min_minutes")} min`;
    case "title_keyword": return `title contains "${String(p.keyword ?? "?")}"`;
    default: return type;
  }
}

/** Email list from free text (comma, semicolon, space or newline separated). */
export function parseRecipients(text: string): { emails: string[] } | { error: string } {
  const emails = [...new Set(text.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
  if (emails.length > 20) return { error: "At most 20 addresses" };
  const bad = emails.find((e) => e.length > 254 || !/^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$/.test(e));
  return bad ? { error: `Invalid email address: ${bad.slice(0, 60)}` } : { emails };
}
