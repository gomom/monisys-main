// Notification sender. Triggered every minute by a system timer with the `x-cron-secret` header
// (deploy/scripts/notify-run.sh), like retention-run. Each run:
//   1. claims due deliveries (claim_notification_deliveries: locking, rate limit, stale reclaim)
//   2. sends one email per channel batch (<= 50 events) or one signed webhook POST per batch
//   3. records the outcome (complete_notification_deliveries: sent, or retry with backoff)
//   4. sends due scheduled reports (claim_report_runs builds the CSV; complete_report_run records it)
// SMTP settings come only from the environment (SMTP_*); they are never stored in the database.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, json, optionalEnv, requireEnv, timingSafeEqual } from "../_shared/http.ts";
import { type Connector, type Duplex, sendMail, smtpConfigFrom } from "../_shared/smtp.ts";
import { checkWebhookUrl, isPrivateAddress, signWebhook, WebhookError } from "../_shared/webhook.ts";
import { batchByChannel, type ClaimedDelivery, type ClaimedReport, emailFor, reportEmail, webhookPayload } from "../_shared/notify.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

const TIME_BUDGET_MS = 45 * 1000;
const WEBHOOK_TIMEOUT_MS = 10 * 1000;
const REPORTS_PER_RUN = 5;

const denoConnector: Connector = {
  connect: (hostname, port) => Deno.connect({ hostname, port }) as Promise<Duplex>,
  connectTls: (hostname, port) => Deno.connectTls({ hostname, port }) as Promise<Duplex>,
  startTls: (conn, hostname) => Deno.startTls(conn as Deno.TcpConn, { hostname }) as Promise<Duplex>,
};

async function assertPublicHost(host: string): Promise<void> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (/^[\d.]+$/.test(bare) || bare.includes(":")) {
    if (isPrivateAddress(bare)) throw new WebhookError("Webhook target is a private address");
    return;
  }
  const addrs: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    try { addrs.push(...(await Deno.resolveDns(bare, type))); } catch { /* no records of this type */ }
  }
  if (addrs.length === 0) throw new WebhookError("Webhook host does not resolve");
  if (addrs.some(isPrivateAddress)) throw new WebhookError("Webhook host resolves to a private address");
}

async function sendWebhook(batch: ClaimedDelivery[], allowPrivate: boolean): Promise<void> {
  const ch = batch[0];
  const url = checkWebhookUrl(ch.webhook_url ?? "", allowPrivate);
  if (!allowPrivate) await assertPublicHost(url.hostname);
  const body = webhookPayload(batch);
  const signature = await signWebhook(ch.webhook_secret ?? "", Math.floor(Date.now() / 1000), body);
  const res = await fetch(url, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    headers: { "content-type": "application/json", "user-agent": "MoniSys-Webhook/1", "x-monisys-signature": signature },
    body,
  });
  await res.body?.cancel();
  if (res.status < 200 || res.status >= 300) throw new WebhookError(`Webhook answered HTTP ${res.status}`);
}

Deno.serve(withRequestLog("edge.notify", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = optionalEnv("CRON_SECRET");
  const given = req.headers.get("x-cron-secret") ?? "";
  // Fail closed: no configured secret means the job cannot be triggered at all.
  if (!secret || secret.length < 32 || !timingSafeEqual(given, secret)) return json({ error: "Unauthorized" }, 401);

  const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let smtp: ReturnType<typeof smtpConfigFrom> = null;
  let smtpProblem: string | null = null;
  try {
    smtp = smtpConfigFrom((n) => optionalEnv(n));
    if (!smtp) smtpProblem = "SMTP is not configured (SMTP_HOST, SMTP_FROM)";
  } catch (e) {
    smtpProblem = e instanceof Error ? e.message : "Invalid SMTP settings";
  }
  const allowPrivate = optionalEnv("WEBHOOK_ALLOW_PRIVATE") === "true";
  const siteUrl = optionalEnv("SITE_URL") ?? null;

  const started = Date.now();
  const result = { claimed: 0, sent: 0, failed: 0, messages: 0, errors: [] as string[] };
  const { data, error } = await db.rpc("claim_notification_deliveries", { _limit: 200 });
  if (error) {
    console.error("notify-run: claim failed:", error.message);
    log.error(`Could not claim notification deliveries: ${error.message}`, { event: "notify.claim_failed" });
    return json({ error: "Could not claim deliveries" }, 500);
  }
  const rows = (data ?? []) as ClaimedDelivery[];
  result.claimed = rows.length;

  for (const batch of batchByChannel(rows)) {
    const ids = batch.map((b) => b.delivery_id);
    if (Date.now() - started > TIME_BUDGET_MS) {
      // Out of time: give the rest back without counting an attempt (reclaimed after 10 minutes otherwise).
      await db.from("notification_deliveries").update({ status: "pending", claimed_at: null }).in("id", ids).eq("status", "sending");
      continue;
    }
    let failure: string | null = null;
    try {
      if (batch[0].channel_kind === "email") {
        if (!smtp) throw new Error(smtpProblem ?? "SMTP is not configured");
        const recipients = [...new Set((batch[0].recipients ?? []).filter(Boolean))];
        if (recipients.length === 0) throw new Error("No recipients (no addresses and no managers with an email)");
        const { subject, text } = emailFor(batch, siteUrl);
        await sendMail(smtp, denoConnector, { to: recipients, subject, text });
      } else {
        await sendWebhook(batch, allowPrivate);
      }
    } catch (e) {
      failure = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    }
    const { error: doneErr } = await db.rpc("complete_notification_deliveries", { _ids: ids, _ok: failure === null, _error: failure });
    if (doneErr) result.errors.push(`complete: ${doneErr.message}`.slice(0, 200));
    result.messages += 1;
    if (failure === null) result.sent += ids.length;
    else {
      result.failed += ids.length;
      // Channel name and the error only; never recipients, URLs with tokens or secrets.
      console.error(`notify-run: channel "${batch[0].channel_name}" failed: ${failure}`);
      log.error(`Notification channel "${batch[0].channel_name}" failed: ${failure}`, {
        event: "notify.channel_failed", company_id: batch[0].company_id,
        context: { channel: batch[0].channel_name, kind: batch[0].channel_kind, deliveries: ids.length, attempts: batch[0].attempts },
      });
      result.errors.push(`${batch[0].channel_name}: ${failure}`.slice(0, 200));
    }
  }

  // Scheduled reports. Claimed only with time left; each run is one email with a CSV attachment.
  const reports = { claimed: 0, sent: 0, failed: 0 };
  if (Date.now() - started < TIME_BUDGET_MS - 15_000) {
    const { data: rdata, error: rerr } = await db.rpc("claim_report_runs", { _limit: REPORTS_PER_RUN });
    if (rerr) {
      console.error("notify-run: report claim failed:", rerr.message);
      log.error(`Could not claim scheduled reports: ${rerr.message}`, { event: "notify.report_claim_failed" });
      result.errors.push("reports: claim failed");
    }
    const runs = (rdata ?? []) as ClaimedReport[];
    reports.claimed = runs.length;
    for (const r of runs) {
      let failure: string | null = null;
      try {
        if (!smtp) throw new Error(smtpProblem ?? "SMTP is not configured");
        const recipients = [...new Set((r.recipients ?? []).filter(Boolean))];
        if (recipients.length === 0) throw new Error("No recipients");
        const { subject, text } = reportEmail(r, siteUrl);
        await sendMail(smtp, denoConnector, {
          to: recipients, subject, text,
          attachments: [{ filename: r.filename, contentType: "text/csv", content: r.content }],
        });
      } catch (e) {
        failure = (e instanceof Error ? e.message : String(e)).slice(0, 300);
      }
      const { error: doneErr } = await db.rpc("complete_report_run", {
        _run_id: r.run_id, _ok: failure === null, _error: failure, _row_count: r.row_count, _truncated: r.truncated,
      });
      if (doneErr) result.errors.push(`report complete: ${doneErr.message}`.slice(0, 200));
      if (failure === null) reports.sent += 1;
      else {
        reports.failed += 1;
        // Schedule name and the error only; never recipients or report content.
        console.error(`notify-run: report "${r.schedule_name}" failed: ${failure}`);
        log.error(`Scheduled report "${r.schedule_name}" failed: ${failure}`, { event: "notify.report_failed", context: { schedule: r.schedule_name } });
        result.errors.push(`report ${r.schedule_name}: ${failure}`.slice(0, 200));
      }
    }
  }
  const delivered = result.sent + reports.sent;
  const attempted = result.claimed + reports.claimed;
  return json({ ...result, reports }, result.errors.length && delivered === 0 && attempted > 0 ? 502 : 200);
}, { getClient: serviceLogClient, slowMs: 120_000 }));
