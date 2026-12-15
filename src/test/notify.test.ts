import { describe, expect, it } from "vitest";
import {
  attachmentName, buildMessage, type Connector, dataBlock, type Duplex, encodeHeader, isValidAddress, sendMail, smtpConfigFrom, SmtpError,
} from "../../supabase/functions/_shared/smtp";
import { checkWebhookUrl, isPrivateAddress, signWebhook } from "../../supabase/functions/_shared/webhook";
import {
  batchByChannel, type ClaimedDelivery, type ClaimedReport, describeEvent, emailFor, lastDayOf, reportEmail, webhookPayload,
} from "../../supabase/functions/_shared/notify";

// ---- fake SMTP server ------------------------------------------------------------------------
type Script = { greet?: string; ehlo?: string; replies?: Record<string, string> };
class FakeServer implements Duplex {
  out: string[] = [];
  private pending: string[] = [];
  private waiters: ((v: number | null) => void)[] = [];
  private target: Uint8Array | null = null;
  inData = false;
  data = "";
  tls = false;
  closed = false;
  constructor(private script: Script) { this.push(script.greet ?? "220 fake ESMTP\r\n"); }
  private push(s: string) { this.pending.push(s); this.flush(); }
  private flush() {
    while (this.waiters.length && this.pending.length) {
      const chunk = new TextEncoder().encode(this.pending.shift() as string);
      (this.target as Uint8Array).set(chunk);
      (this.waiters.shift() as (v: number) => void)(chunk.length);
    }
  }
  read(p: Uint8Array): Promise<number | null> {
    this.target = p;
    return new Promise((res) => { this.waiters.push(res); this.flush(); });
  }
  async write(p: Uint8Array): Promise<number> {
    const s = new TextDecoder().decode(p);
    if (this.inData) {
      this.data += s;
      if (this.data.endsWith("\r\n.\r\n")) { this.inData = false; this.push("250 queued\r\n"); }
      return p.length;
    }
    for (const line of s.split("\r\n").filter(Boolean)) {
      this.out.push(line);
      const verb = line.split(" ")[0].toUpperCase();
      const custom = this.script.replies?.[verb];
      if (custom) { this.push(custom); continue; }
      if (verb === "EHLO") this.push(this.script.ehlo ?? "250-fake\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN\r\n");
      else if (verb === "STARTTLS") this.push("220 go ahead\r\n");
      else if (verb === "AUTH") this.push("235 ok\r\n");
      else if (verb === "DATA") { this.inData = true; this.push("354 send\r\n"); }
      else if (verb === "QUIT") this.push("221 bye\r\n");
      else this.push("250 ok\r\n");
    }
    return p.length;
  }
  close() { this.closed = true; }
}
const connectorFor = (server: FakeServer): Connector => ({
  connect: async () => server,
  connectTls: async () => { server.tls = true; return server; },
  startTls: async (c) => { server.tls = true; return c; },
});
const cfg = { host: "smtp.example.com", port: 587, security: "starttls" as const, username: "user", password: "pw", from: "monisys@example.com", timeoutMs: 1000 };

describe("smtp", () => {
  it("sends with STARTTLS and AUTH PLAIN, dot-stuffs the body and quits", async () => {
    const s = new FakeServer({});
    await sendMail(cfg, connectorFor(s), { to: ["a@example.com", "b@example.org"], subject: "Hi", text: "line1\n.dot line\n" });
    expect(s.out.map((l) => l.split(" ")[0])).toEqual(["EHLO", "STARTTLS", "EHLO", "AUTH", "MAIL", "RCPT", "RCPT", "DATA", "QUIT"]);
    expect(s.tls).toBe(true);
    expect(s.out[3]).toBe(`AUTH PLAIN ${btoa("\u0000user\u0000pw")}`);
    expect(s.data).toContain("Content-Transfer-Encoding: base64");
    expect(s.data.endsWith("\r\n.\r\n")).toBe(true);
    expect(s.closed).toBe(true);
  });
  it("refuses credentials without TLS", async () => {
    const s = new FakeServer({});
    await expect(sendMail({ ...cfg, security: "none" }, connectorFor(s), { to: ["a@example.com"], subject: "x", text: "y" }))
      .rejects.toThrow(/without TLS/);
    expect(s.out.some((l) => l.startsWith("AUTH"))).toBe(false);
  });
  it("fails when STARTTLS is required but not offered", async () => {
    const s = new FakeServer({ ehlo: "250 fake\r\n" });
    await expect(sendMail(cfg, connectorFor(s), { to: ["a@example.com"], subject: "x", text: "y" })).rejects.toThrow(/STARTTLS/);
  });
  it("reports a rejected recipient with the server code", async () => {
    const s = new FakeServer({ replies: { RCPT: "550 no such user\r\n" } });
    const err = await sendMail({ ...cfg, security: "none", username: undefined, password: undefined }, connectorFor(s),
      { to: ["a@example.com"], subject: "x", text: "y" }).catch((e) => e);
    expect(err).toBeInstanceOf(SmtpError);
    expect((err as SmtpError).code).toBe(550);
  });
  it("times out on a silent server", async () => {
    const s = new FakeServer({ greet: "" });
    await expect(sendMail({ ...cfg, timeoutMs: 50 }, connectorFor(s), { to: ["a@example.com"], subject: "x", text: "y" }))
      .rejects.toThrow(/timed out/);
  });
  it("blocks header and command injection", () => {
    expect(isValidAddress("a@example.com")).toBe(true);
    expect(isValidAddress("a@example.com\r\nBcc: x@evil.com")).toBe(false);
    expect(isValidAddress("<a@example.com>")).toBe(false);
    expect(() => buildMessage("monisys@example.com", { to: ["x@y.com>\r\nRCPT TO:<z@evil.com"], subject: "s", text: "t" })).toThrow(/Invalid recipient/);
    expect(encodeHeader("Hi\r\nBcc: x@evil.com")).toBe("Hi Bcc: x@evil.com");
    expect(encodeHeader("تنبيه")).toMatch(/^=\?UTF-8\?B\?/);
  });
  it("dot-stuffs lines that start with a dot", () => {
    expect(dataBlock("a\r\n.b\r\n..c")).toBe("a\r\n..b\r\n...c\r\n.\r\n");
  });
  it("reads settings from the environment and validates them", () => {
    const env = (o: Record<string, string>) => (n: string) => o[n];
    expect(smtpConfigFrom(env({}))).toBeNull();
    expect(smtpConfigFrom(env({ SMTP_HOST: "mail.example.com", SMTP_FROM: "m@example.com" }))).toMatchObject({ port: 587, security: "starttls" });
    expect(smtpConfigFrom(env({ SMTP_HOST: "mail.example.com", SMTP_FROM: "m@example.com", SMTP_SECURITY: "tls" }))?.port).toBe(465);
    expect(() => smtpConfigFrom(env({ SMTP_HOST: "bad host", SMTP_FROM: "m@example.com" }))).toThrow(/SMTP_HOST/);
    expect(() => smtpConfigFrom(env({ SMTP_HOST: "h.example.com", SMTP_FROM: "m@example.com", SMTP_USER: "u" }))).toThrow(/both/);
  });
});

describe("webhook", () => {
  it("detects private and special addresses", () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "192.168.100.7", "172.16.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("allows only https public targets by default", () => {
    expect(checkWebhookUrl("https://hooks.example.com/x", false).hostname).toBe("hooks.example.com");
    expect(() => checkWebhookUrl("http://hooks.example.com/x", false)).toThrow(/https/);
    expect(() => checkWebhookUrl("https://169.254.169.254/latest", false)).toThrow(/private/);
    expect(() => checkWebhookUrl("https://localhost/x", false)).toThrow(/private host/);
    expect(() => checkWebhookUrl("https://user:pw@hooks.example.com/", false)).toThrow(/credentials/);
    expect(checkWebhookUrl("http://192.168.1.5:5678/hook", true).port).toBe("5678");
  });
  it("signs timestamp and body with HMAC-SHA256", async () => {
    const sig = await signWebhook("s".repeat(64), 1700000000, '{"a":1}');
    expect(sig).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    expect(await signWebhook("s".repeat(64), 1700000000, '{"a":2}')).not.toBe(sig);
    await expect(signWebhook("short", 1, "x")).rejects.toThrow(/secret/);
  });
});

describe("notification content", () => {
  const base: ClaimedDelivery = {
    delivery_id: 1, kind: "event", attempts: 0, company_id: "c1", company_name: "Aroma", timezone: "Africa/Cairo",
    channel_id: "ch1", channel_name: "HR", channel_kind: "email", recipients: ["hr@example.com"], webhook_url: null, webhook_secret: null,
    event_id: "e1", occurred_at: "2026-11-23T07:20:00Z", employee_name: "Amira", rule_name: "Late", rule_type: "late_start",
    severity: "warning", details: { minutes: 20 },
  };
  it("batches per channel in groups of 50", () => {
    const rows = [...Array(120)].map((_, i) => ({ ...base, delivery_id: i, channel_id: i < 110 ? "a" : "b" }));
    expect(batchByChannel(rows).map((b) => b.length)).toEqual([50, 50, 10, 10]);
  });
  it("never mixes recipient lists in one email", () => {
    const rows = [base, { ...base, delivery_id: 2, recipients: ["hr@example.com", "mgr@example.com"] }, { ...base, delivery_id: 3 }];
    expect(batchByChannel(rows).map((b) => b.map((r) => r.delivery_id))).toEqual([[1, 3], [2]]);
  });
  it("describes events without titles or URLs", () => {
    expect(describeEvent("late_start", { minutes: 20 })).toBe("Late start (20 min after the scheduled start)");
    expect(describeEvent("site_visit", { domain: "youtube.com" })).toBe("Visited youtube.com");
    expect(describeEvent("title_keyword", { keyword: "salary", app: "excel" })).toBe('Keyword "salary" in a window title (excel)');
    expect(describeEvent("unknown", null)).toBe("Event");
  });
  it("builds the email in the company time zone", () => {
    const m = emailFor([base, { ...base, delivery_id: 2, employee_name: "Basel" }], "http://console.local/");
    expect(m.subject).toBe("[MoniSys] 2 new events for Aroma");
    expect(m.text).toContain("2026-11-23 09:20  Amira  [warning] Late: Late start (20 min after the scheduled start)");
    expect(m.text).toContain("http://console.local/events");
  });
  it("builds test messages and webhook payloads", () => {
    expect(emailFor([{ ...base, kind: "test", event_id: null }], null).subject).toBe("[MoniSys] Test notification for Aroma");
    const p = JSON.parse(webhookPayload([base], new Date("2026-12-01T00:00:00Z")));
    expect(p.type).toBe("events");
    expect(p.events[0]).toMatchObject({ employee: "Amira", type: "late_start", summary: "Late start (20 min after the scheduled start)" });
    expect(JSON.parse(webhookPayload([{ ...base, kind: "test", event_id: null }])).events).toEqual([]);
  });
});

describe("report attachments (K6)", () => {
  const from = "monisys@example.com";
  const decode = (b: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(atob(b.replace(/\r\n/g, "")), (c) => c.charCodeAt(0)));
  const csv = "\uFEFFemployee,active_hours\r\nسارة,1.50\r\n";

  it("builds multipart/mixed with a text part and a base64 CSV attachment", () => {
    const m = buildMessage(from, { to: ["a@example.com"], subject: "R", text: "hello", attachments: [{ filename: "workforce-2026-11-30.csv", contentType: "text/csv", content: csv }] }, new Date(0), "abc-1-2-3-4");
    expect(m).toMatch(/Content-Type: multipart\/mixed; boundary="=_monisys_abc1234"/);
    expect(m).toContain('Content-Disposition: attachment; filename="workforce-2026-11-30.csv"');
    expect(m.trimEnd().endsWith("--=_monisys_abc1234--")).toBe(true);
    const parts = m.split("--=_monisys_abc1234");
    expect(parts).toHaveLength(4); // headers, text, attachment, closing
    expect(decode(parts[1].split("\r\n\r\n")[1])).toBe("hello");
    expect(decode(parts[2].split("\r\n\r\n")[1])).toBe(csv);
  });

  it("keeps the plain single-part message when there are no attachments", () => {
    const m = buildMessage(from, { to: ["a@example.com"], subject: "R", text: "hi" }, new Date(0), "x-y-z-w-v");
    expect(m).toContain("Content-Type: text/plain; charset=utf-8");
    expect(m).not.toContain("multipart");
  });

  it("sanitises attachment names and rejects header injection in the content type", () => {
    expect(attachmentName('../evil"\r\nX-Bad: 1.csv')).toBe("evil-X-Bad-1.csv");
    expect(attachmentName("...")).toBe("attachment");
    expect(() => buildMessage(from, { to: ["a@example.com"], subject: "R", text: "x",
      attachments: [{ filename: "a.csv", contentType: "text/csv\r\nBcc: x@example.com", content: "x" }] })).toThrow(SmtpError);
  });

  it("rejects oversized messages and too many attachments", () => {
    const big = new Uint8Array(11 * 1024 * 1024);
    expect(() => buildMessage(from, { to: ["a@example.com"], subject: "R", text: "x",
      attachments: [{ filename: "a.bin", contentType: "application/octet-stream", content: big }] })).toThrow(/too large/);
    const many = Array.from({ length: 11 }, () => ({ filename: "a.csv", contentType: "text/csv", content: "x" }));
    expect(() => buildMessage(from, { to: ["a@example.com"], subject: "R", text: "x", attachments: many })).toThrow(/10 attachments/);
  });

  const run: ClaimedReport = {
    run_id: 1, company_name: "Acme", timezone: "Africa/Cairo", schedule_name: "Weekly HR", report_type: "attendance",
    frequency: "weekly", period_from: "2026-11-23", period_to: "2026-11-30", recipients: ["hr@example.com"],
    filename: "attendance.csv", content: csv, row_count: 12, truncated: false,
  };

  it("report email: inclusive period, row count, schedule name", () => {
    const { subject, text } = reportEmail(run, "https://monisys.example.com/");
    expect(subject).toBe("[MoniSys] Attendance 2026-11-23 to 2026-11-29: Weekly HR");
    expect(text).toContain("12 rows attached as CSV.");
    expect(text).toContain("(Africa/Cairo)");
    expect(text).toContain("MoniSys: https://monisys.example.com\n");
  });

  it("report email: single day, empty and truncated reports", () => {
    expect(reportEmail({ ...run, frequency: "daily", period_from: "2026-11-30", period_to: "2026-12-01" }, null).subject)
      .toBe("[MoniSys] Attendance 2026-11-30: Weekly HR");
    expect(reportEmail({ ...run, row_count: 0 }, null).text).toContain("no rows for this period");
    expect(reportEmail({ ...run, row_count: 5000, truncated: true }, null).text).toContain("cut at 5000 rows");
    expect(lastDayOf("2026-03-01")).toBe("2026-02-28");
    expect(lastDayOf("bad")).toBe("bad");
  });
});
