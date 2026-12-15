// Notification content: grouping claimed deliveries per channel, human-readable event lines,
// email text and webhook payloads. Pure functions (no I/O) so they are unit-tested.

export interface ClaimedDelivery {
  delivery_id: number;
  kind: "event" | "test";
  attempts: number;
  company_id: string;
  company_name: string;
  timezone: string | null;
  channel_id: string;
  channel_name: string;
  channel_kind: "email" | "webhook";
  recipients: string[] | null;
  webhook_url: string | null;
  webhook_secret: string | null;
  event_id: string | null;
  occurred_at: string | null;
  employee_name: string | null;
  rule_name: string | null;
  rule_type: string | null;
  severity: string | null;
  details: Record<string, unknown> | null;
}

export const MAX_EVENTS_PER_MESSAGE = 50;

/**
 * Group by channel and recipient list (with "notify managers" the recipients depend on each
 * employee's department), keeping order; split into messages of at most `size` items.
 */
export function batchByChannel(rows: readonly ClaimedDelivery[], size = MAX_EVENTS_PER_MESSAGE): ClaimedDelivery[][] {
  const byChannel = new Map<string, ClaimedDelivery[]>();
  for (const r of rows) {
    const key = `${r.channel_id}|${[...(r.recipients ?? [])].sort().join(",")}`;
    byChannel.set(key, [...(byChannel.get(key) ?? []), r]);
  }
  const out: ClaimedDelivery[][] = [];
  for (const list of byChannel.values()) for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, 120) : null);

/** One-line description of an event from its rule type and minimal details. */
export function describeEvent(type: string | null, d: Record<string, unknown> | null): string {
  const m = num(d?.minutes);
  const mins = m === null ? "" : `${m} min`;
  switch (type) {
    case "late_start": return `Late start (${mins} after the scheduled start)`;
    case "early_departure": return `Early departure (${mins} before the scheduled end)`;
    case "absence": return "Absent on a workday";
    case "overtime": return `Overtime (${mins} over the schedule)`;
    case "unproductive_day": return `Unproductive time today: ${mins}`;
    case "low_productive_day": return `Low productive time today: ${mins}`;
    case "category_day": return `${str(d?.category) ?? "Category"}: ${mins} today`;
    case "app_day": return `App "${str(d?.app) ?? "?"}": ${mins} today`;
    case "unproductive_hour": return `Unproductive time in one hour: ${mins}`;
    case "category_hour": return `${str(d?.category) ?? "Category"}: ${mins} in one hour`;
    case "app_hour": return `App "${str(d?.app) ?? "?"}": ${mins} in one hour`;
    case "site_visit": return `Visited ${str(d?.domain) ?? "a restricted site"}`;
    case "inactivity": return `Inactive for ${mins}`;
    case "title_keyword": return `Keyword "${str(d?.keyword) ?? "?"}" in a window title${str(d?.app) ? ` (${str(d?.app)})` : ""}`;
    default: return "Event";
  }
}

export function formatTime(iso: string | null, timeZone: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const tz = timeZone || "UTC";
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  } catch {
    return d.toISOString().slice(0, 16).replace("T", " ");
  }
}

export function emailFor(batch: readonly ClaimedDelivery[], siteUrl: string | null): { subject: string; text: string } {
  const first = batch[0];
  const company = first.company_name;
  if (batch.every((b) => b.kind === "test")) {
    return {
      subject: `[MoniSys] Test notification for ${company}`,
      text: `This is a test message for the notification channel "${first.channel_name}".\nIf you received it, email notifications work.\n`,
    };
  }
  const events = batch.filter((b) => b.kind === "event");
  const tz = first.timezone || "UTC";
  const lines = events.map((e) =>
    `- ${formatTime(e.occurred_at, tz)}  ${e.employee_name ?? "Unknown"}  [${e.severity ?? "warning"}] ${e.rule_name ?? "Rule"}: ${describeEvent(e.rule_type, e.details)}`);
  const link = siteUrl ? `\nOpen the events report: ${siteUrl.replace(/\/+$/, "")}/events\n` : "";
  return {
    subject: `[MoniSys] ${events.length} new event${events.length === 1 ? "" : "s"} for ${company}`,
    text: `${events.length} new event${events.length === 1 ? "" : "s"} (times in ${tz}):\n\n${lines.join("\n")}\n${link}\nSent by the "${first.channel_name}" notification channel.\n`,
  };
}

export function webhookPayload(batch: readonly ClaimedDelivery[], now = new Date()): string {
  const first = batch[0];
  const test = batch.every((b) => b.kind === "test");
  return JSON.stringify({
    type: test ? "test" : "events",
    sent_at: now.toISOString(),
    company: { id: first.company_id, name: first.company_name, timezone: first.timezone },
    channel: { id: first.channel_id, name: first.channel_name },
    events: test ? [] : batch.filter((b) => b.kind === "event").map((e) => ({
      id: e.event_id, occurred_at: e.occurred_at, employee: e.employee_name, rule: e.rule_name, type: e.rule_type,
      severity: e.severity, details: e.details ?? {}, summary: describeEvent(e.rule_type, e.details),
    })),
  });
}

// ---- scheduled reports (K6) ---------------------------------------------------------------

export interface ClaimedReport {
  run_id: number;
  company_name: string;
  timezone: string | null;
  schedule_name: string;
  report_type: "workforce" | "attendance" | "events";
  frequency: "daily" | "weekly" | "monthly";
  period_from: string; // inclusive, YYYY-MM-DD
  period_to: string; // exclusive, YYYY-MM-DD
  recipients: string[] | null;
  filename: string;
  content: string;
  row_count: number;
  truncated: boolean;
}

export const REPORT_TITLES: Record<ClaimedReport["report_type"], string> = {
  workforce: "Workforce summary",
  attendance: "Attendance",
  events: "Events",
};

/** The last day of a half-open period, as YYYY-MM-DD (the period end is exclusive). */
export function lastDayOf(periodTo: string): string {
  const d = new Date(`${periodTo}T00:00:00Z`);
  if (isNaN(d.getTime())) return periodTo;
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export function reportEmail(r: ClaimedReport, siteUrl: string | null): { subject: string; text: string } {
  const title = REPORT_TITLES[r.report_type] ?? "Report";
  const last = lastDayOf(r.period_to);
  const period = last === r.period_from ? r.period_from : `${r.period_from} to ${last}`;
  const rows = r.row_count === 0
    ? "The report has no rows for this period."
    : `${r.row_count} row${r.row_count === 1 ? "" : "s"} attached as CSV.`;
  const cut = r.truncated ? `\nThe report was cut at ${r.row_count} rows; open MoniSys for the full data.` : "";
  const link = siteUrl ? `\nMoniSys: ${siteUrl.replace(/\/+$/, "")}\n` : "";
  return {
    subject: `[MoniSys] ${title} ${period}: ${r.schedule_name}`,
    text: `${title} for ${r.company_name}, ${period} (${r.timezone || "UTC"}).\n\n${rows}${cut}\n${link}\nSent by the scheduled report "${r.schedule_name}" (${r.frequency}).\n`,
  };
}
