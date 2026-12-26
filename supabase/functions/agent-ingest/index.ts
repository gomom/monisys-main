import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serverHostFrom } from "../_shared/serverHost.ts";
import { corsHeaders, HttpError, json, optionalEnv, readJsonBody, requireEnv, sha256Hex } from "../_shared/http.ts";
import { INGEST_LIMITS, parseIngest, safePathSegment, type IngestEvent } from "../_shared/validation.ts";
import { deviceRefusal, filterEventsByPlan, isLicenseValid, isPlanFeatureEnabled } from "../_shared/license.ts";
import { applyPrivacyRules, toPrivacyRules } from "../_shared/privacy.ts";
import { resolveAgentCompany } from "../_shared/agent-auth.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";
import { activeLogLevel, deviceHealthFrom, parseAgentLogs } from "../_shared/agent-logs.ts";

const TYPE_NORMALIZATION: Record<string, string> = { app: "app_usage", web: "web_activity" };
const SESSION_DEDUP_MS = 60_000;
// Dropped while an approved monitoring pause covers the event time. Security events
// (usb, app_install, heartbeat, session, lock) are kept.
const PAUSE_DROPPED_TYPES = new Set(["app", "app_usage", "web", "web_activity", "search_query", "file", "screenshot", "clipboard"]);
const PRIVACY_EXEMPT_TYPES = new Set(["heartbeat", "screenshot"]);
const MAX_IDLE_SECONDS_PER_EVENT = 24 * 60 * 60;

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s === "" ? null : s.slice(0, max);
}

function firstStr(data: Record<string, unknown>, keys: string[], max: number): string | null {
  for (const k of keys) {
    const s = str(data[k], max);
    if (s) return s;
  }
  return null;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function sniffImage(bytes: Uint8Array): "image/jpeg" | "image/png" | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return null;
}

function decodeBase64(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64.replace(/^data:[^,]*,/, "").replace(/\s+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

// Refusals and failures are written to system_logs (module edge.ingest, tasks/system-status-logs.md
// section 2.6) so admins see them in System Status, not only the agent's local log.
Deno.serve(withRequestLog("edge.ingest", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST" && req.method !== "GET") return json({ error: "Method not allowed" }, 405);

  try {
    const apiKey = req.headers.get("x-api-key");
    if (!apiKey) {
      log.warn("Agent request without an API key", { event: "ingest.auth_missing" });
      return json({ error: "Unauthorized" }, 401);
    }

    const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const tenant = await resolveAgentCompany(db, apiKey);
    if (!tenant) {
      // key_fp identifies the key without revealing it. Platform-wide row: the key names no company.
      log.warn("Unknown or revoked agent API key", {
        event: "ingest.auth_failed",
        context: { key_fp: (await sha256Hex(apiKey)).slice(0, 8) },
      });
      return json({ error: "Unauthorized" }, 401);
    }
    const companyId = tenant.companyId;
    log.setScope({ company_id: companyId });

    // ---- GET ?action=get_blocklist&device_id=…: the agent's poll (every 60 s). Returns the USB
    // blocklist and any temporary log level an admin set for this device. Not license-gated: the
    // blocklist is a protection, and enforcing it costs the server nothing.
    if (req.method === "GET") {
      const url = new URL(req.url);
      if (url.searchParams.get("action") !== "get_blocklist") return json({ error: "Unknown action" }, 400);
      const deviceId = (url.searchParams.get("device_id") ?? "").trim();
      if (!deviceId || deviceId.length > 128 || /[\\/]/.test(deviceId)) {
        return json({ error: "device_id is required (1-128 chars, no slashes)" }, 400);
      }
      log.setScope({ device_id: deviceId });
      const claimed = url.searchParams.get("company_id");
      if (claimed && claimed !== companyId) {
        log.warn("Agent sent a company_id that does not match its API key", { event: "ingest.company_mismatch" });
        return json({ error: "company_id does not match the API key" }, 403);
      }
      const [rulesRes, levelRes] = await Promise.all([
        db.from("usb_blocked_devices")
          .select("vendor_id, product_id, serial_number, usb_device_name, reason, status")
          .eq("company_id", companyId)
          .eq("status", "blocked")
          .order("created_at", { ascending: false })
          .limit(1000),
        db.from("device_log_levels").select("level, until").eq("company_id", companyId).eq("device_id", deviceId).maybeSingle(),
      ]);
      if (rulesRes.error) throw new Error(`blocklist lookup failed: ${rulesRes.error.message}`);
      if (levelRes.error) log.error("Device log level lookup failed", { event: "ingest.log_level_failed", error: levelRes.error });
      const level = levelRes.error ? null : activeLogLevel(levelRes.data);
      return json({
        blocklist: rulesRes.data ?? [],
        log_level: level?.level ?? null,
        log_level_remaining_s: level?.remaining_s ?? null,
      });
    }

    const body = await readJsonBody(req, INGEST_LIMITS.maxBodyBytes);
    const parsed = parseIngest(body);
    if (!parsed.ok) {
      log.warn(`Agent batch rejected: ${parsed.error}`, { event: "ingest.invalid_batch" });
      return json({ error: parsed.error }, 400);
    }
    const p = parsed.value;
    log.setScope({ device_id: p.device_id, agent_version: p.agent_version });

    // The key decides the tenant. A mismatching company_id means a misconfigured agent.
    if (p.company_id && p.company_id !== companyId) {
      log.warn("Agent sent a company_id that does not match its API key", { event: "ingest.company_mismatch" });
      return json({ error: "company_id does not match the API key" }, 403);
    }

    // ---- License: no valid license => 402, nothing stored. The plan decides which
    // event types are kept (screenshots / USB / file activity are Pro+).
    const { data: license, error: licErr } = await db
      .from("licenses")
      .select("plan, status, expires_at, trial_ends_at")
      .eq("company_id", companyId)
      .maybeSingle();
    if (licErr) throw licErr;
    const licenseInfo = license ? { plan: license.plan, status: license.status } : { license: "missing" };
    if (!isLicenseValid(license)) {
      log.warn("Agent refused: license inactive", { event: "ingest.license_inactive", context: licenseInfo });
      return json({ error: "License inactive", code: "license_inactive" }, 402);
    }

    const planFiltered = filterEventsByPlan(p.events, license.plan);
    p.events = planFiltered.allowed;
    const skippedByPlan = planFiltered.skipped;
    if (p.screenshots.length > 0 && !isPlanFeatureEnabled(license.plan, "Screenshots")) {
      skippedByPlan.screenshot = (skippedByPlan.screenshot ?? 0) + p.screenshots.length;
      p.screenshots = [];
    }

    const errors: string[] = [];
    const nowIso = new Date().toISOString();
    const skippedByPolicy: Record<string, number> = {};
    const bump = (k: string, n = 1) => { if (n > 0) skippedByPolicy[k] = (skippedByPolicy[k] ?? 0) + n; };

    // ---- Agent log rows: operational data, so plan filters, pauses and privacy rules do not apply
    // (they are still redacted). Company, device and source are decided by log_write_agent.
    const agentLogs = parseAgentLogs((body as { logs?: unknown }).logs);
    const logsResult = { accepted: 0, rejected: agentLogs.rejected, dropped: agentLogs.dropped };
    if (agentLogs.dropped > 0) {
      log.warn("Agent log rows over the per-request limit", { event: "ingest.logs_dropped", context: { dropped: agentLogs.dropped } });
    }
    if (agentLogs.rows.length > 0) {
      const { data: lw, error: lwErr } = await db.rpc("log_write_agent", {
        _company_id: companyId,
        _device_id: p.device_id,
        _agent_version: p.agent_version,
        _correlation_id: log.correlationId,
        _rows: agentLogs.rows,
      });
      if (lwErr) {
        errors.push("agent log rows not stored");
      } else {
        const r = (lw ?? {}) as { inserted?: number; merged?: number; rejected?: number; dropped?: number };
        logsResult.accepted = (r.inserted ?? 0) + (r.merged ?? 0);
        logsResult.rejected += r.rejected ?? 0;
        logsResult.dropped += r.dropped ?? 0;
      }
    }

    // ---- Monitoring pauses (approved, covering the event time). Fails closed: if pauses
    // cannot be read the batch is rejected (agent retries) instead of storing paused data.
    const eventTimes = [...p.events.map((e) => e.ts), ...p.screenshots.map((s) => s.ts)];
    if (eventTimes.length > 0) {
      const minTs = Math.min(...eventTimes);
      const maxTs = Math.max(...eventTimes);
      const { data: pauses, error: pauseErr } = await db
        .from("monitoring_pauses")
        .select("starts_at, ends_at")
        .eq("company_id", companyId)
        .eq("device_id", p.device_id)
        .eq("status", "approved")
        .lte("starts_at", new Date(maxTs * 1000).toISOString())
        .gt("ends_at", new Date(minTs * 1000).toISOString())
        .limit(50);
      if (pauseErr) throw new Error(`pause lookup failed: ${pauseErr.message}`);
      const windows = (pauses ?? [])
        .map((w) => [Date.parse(String(w.starts_at)) / 1000, Date.parse(String(w.ends_at)) / 1000] as const)
        .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e));
      if (windows.length > 0) {
        const paused = (ts: number) => windows.some(([s, e]) => ts >= s && ts < e);
        const before = p.events.length;
        p.events = p.events.filter((e) => !(PAUSE_DROPPED_TYPES.has(e.type) && paused(e.ts)));
        bump("paused", before - p.events.length);
        const beforeShots = p.screenshots.length;
        p.screenshots = p.screenshots.filter((s) => !paused(s.ts));
        bump("paused", beforeShots - p.screenshots.length);
      }
    }

    // ---- Privacy rules, applied before persistence. Fails closed like pauses.
    const { data: privacyRows, error: privacyErr } = await db
      .from("privacy_rules")
      .select("field, match_type, pattern, action")
      .eq("company_id", companyId)
      .eq("enabled", true)
      .limit(500);
    if (privacyErr) throw new Error(`privacy rules lookup failed: ${privacyErr.message}`);
    const privacyRules = toPrivacyRules(privacyRows);
    let redactedEvents = 0;
    if (privacyRules.length > 0) {
      const kept: IngestEvent[] = [];
      for (const e of p.events) {
        if (PRIVACY_EXEMPT_TYPES.has(e.type)) {
          kept.push(e);
          continue;
        }
        const r = applyPrivacyRules(e.data, privacyRules);
        if (!r.keep) {
          bump("privacy_excluded");
          continue;
        }
        if (r.redacted.length > 0) redactedEvents++;
        kept.push({ ...e, data: r.data });
      }
      p.events = kept;
    }

    if (tenant.keyId) {
      const { error } = await db.from("agent_keys").update({ last_used_at: nowIso }).eq("id", tenant.keyId);
      if (error) errors.push("agent key last_used_at update failed");
    }

    // ---- Device. Device ids are unique within a company; the key decides the company.
    const serverHost = serverHostFrom((n) => req.headers.get(n));
    const { error: deviceErr } = await db.from("devices").upsert(
      {
        device_id: p.device_id,
        username: p.username,
        company_id: companyId,
        os: p.os,
        agent_version: p.agent_version,
        ip_address: p.ip_address,
        status: "online",
        last_seen: nowIso,
        // The address this agent is configured with (shown on Settings → Server address).
        ...(serverHost ? { server_host: serverHost } : {}),
        ...(p.policy_version !== null ? { policy_version: p.policy_version } : {}),
        ...(p.policy_status !== null ? { policy_status: p.policy_status } : {}),
      },
      { onConflict: "company_id,device_id" },
    );
    // The enforce_device_limit trigger refuses a new device when the subscription is full (or lapsed
    // since the check above). Already-registered devices are never refused here.
    const refused = deviceRefusal(deviceErr);
    if (refused) {
      log.warn(`Agent refused: ${refused.code === "device_limit" ? "device limit reached" : "license inactive"}`, {
        event: "ingest.device_refused",
        context: { code: refused.code },
      });
      return json(refused, 402);
    }
    if (deviceErr) throw new Error(`device upsert failed: ${deviceErr.message}`);

    // ---- Agent health (System Status → Agents): the newest heartbeat's self-metrics.
    const health = deviceHealthFrom(p.events, p.agent_version);
    if (health) {
      const { error } = await db.from("device_health").upsert(
        { company_id: companyId, device_id: p.device_id, ...health, updated_at: nowIso },
        { onConflict: "company_id,device_id" },
      );
      if (error) errors.push("device health update failed");
    }

    // ---- Session tracking
    let batchIdleSeconds = 0;
    for (const evt of p.events) {
      if (evt.type === "idle") {
        const d = Number(evt.data.duration);
        if (Number.isFinite(d) && d > 0) batchIdleSeconds += Math.min(Math.floor(d), MAX_IDLE_SECONDS_PER_EVENT);
      }
    }
    const sessionStatus = p.events.length > 0 && p.events.every((e) => e.type === "idle") ? "idle" : "active";

    const { data: activeSession, error: sessErr } = await db
      .from("sessions")
      .select("id")
      .eq("device_id", p.device_id)
      .eq("company_id", companyId)
      .eq("status", "active")
      .order("login_time", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (sessErr) throw new Error(`session lookup failed: ${sessErr.message}`);

    let sessionToTouch: string | null = activeSession?.id ?? null;

    if (!sessionToTouch) {
      const { data: recent, error: recentErr } = await db
        .from("sessions")
        .select("id, login_time")
        .eq("device_id", p.device_id)
        .eq("company_id", companyId)
        .order("login_time", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (recentErr) throw new Error(`session lookup failed: ${recentErr.message}`);

      const recentAge = recent ? Date.now() - new Date(recent.login_time as string).getTime() : Infinity;
      if (recent && recentAge < SESSION_DEDUP_MS) {
        sessionToTouch = recent.id as string; // agent crash-loop: reuse instead of creating a new session
      } else {
        // The database moves logout_time back to the last activity (trigger end_session_at_last_activity).
        const { error: closeErr } = await db
          .from("sessions")
          .update({ status: "logged_out", logout_time: nowIso })
          .eq("device_id", p.device_id)
          .eq("company_id", companyId)
          .in("status", ["active", "idle"]);
        if (closeErr) errors.push("closing previous sessions failed");

        const { data: profile, error: profErr } = await db
          .from("profiles")
          .select("email")
          .eq("company_id", companyId)
          .ilike("username", escapeLike(p.username))
          .limit(1)
          .maybeSingle();
        if (profErr) errors.push("profile email lookup failed");

        const { error: insErr } = await db.from("sessions").insert({
          device_id: p.device_id,
          username: p.username,
          email: profile?.email ?? null,
          device_name: p.device_id,
          company_id: companyId,
          ip_address: p.ip_address,
          status: sessionStatus,
          idle_time_seconds: batchIdleSeconds,
        });
        if (insErr) errors.push("session insert failed");
      }
    }

    if (sessionToTouch) {
      const { error } = await db.rpc("touch_agent_session", {
        _session_id: sessionToTouch,
        _status: sessionStatus,
        _ip_address: p.ip_address,
        _idle_seconds: batchIdleSeconds,
      });
      if (error) errors.push("session update failed");
    }

    // ---- Screenshots: policy check (schedule / enabled / blur contract), then upload to the
    // private bucket and store the object path with its retention deadline.
    type ScreenshotRow = {
      device_id: string; username: string; company_id: string; image_url: string; ts: number;
      redaction: "none" | "blurred"; policy_id: string | null; retention_until: string | null;
    };
    const screenshotRows: ScreenshotRow[] = [];
    const cleanedEvents: IngestEvent[] = [];
    const deviceSeg = safePathSegment(p.device_id);

    type Decision = { allowed: boolean; reason: string; policy_id: string | null; blur_mode: string; retention_days: number | null };
    const decide = async (ts: number): Promise<Decision> => {
      const { data, error } = await db.rpc("screenshot_decision", {
        _company: companyId, _device_id: p.device_id, _at: new Date(ts * 1000).toISOString(),
      });
      // Fail closed: without a decision the screenshot is not stored.
      if (error) throw new Error(`screenshot policy lookup failed: ${error.message}`);
      const row = Array.isArray(data) ? data[0] : null;
      if (!row || typeof row.allowed !== "boolean") throw new Error("screenshot policy lookup returned no decision");
      return {
        allowed: row.allowed,
        reason: String(row.reason ?? "unknown"),
        policy_id: typeof row.policy_id === "string" ? row.policy_id : null,
        blur_mode: String(row.blur_mode ?? "none"),
        retention_days: typeof row.retention_days === "number" ? row.retention_days : null,
      };
    };
    const retentionUntil = (ts: number, days: number | null) =>
      days === null ? null : new Date((ts + days * 86400) * 1000).toISOString();

    for (const event of p.events) {
      const b64 = event.data.image_base64 ?? event.data.image;
      if (event.type !== "screenshot" || typeof b64 !== "string") {
        cleanedEvents.push(event);
        continue;
      }
      const decision = await decide(event.ts);
      if (!decision.allowed) {
        bump(`screenshot_${decision.reason}`);
        continue;
      }
      // Blur must happen on the endpoint; unblurred images are never stored under a blur policy.
      const redaction = event.data.redaction === "blurred" ? "blurred" : "none";
      if (decision.blur_mode === "blur" && redaction !== "blurred") {
        bump("screenshot_unblurred");
        continue;
      }
      cleanedEvents.push({ type: event.type, ts: event.ts, data: { message: "Screenshot captured", redaction } });

      const bytes = decodeBase64(b64);
      const contentType = bytes ? sniffImage(bytes) : null;
      if (!bytes || !contentType || bytes.length > INGEST_LIMITS.maxScreenshotBytes) {
        errors.push(`screenshot at ts ${event.ts} rejected (not a JPEG/PNG or too large)`);
        continue;
      }
      const ext = contentType === "image/png" ? "png" : "jpg";
      const path = `${companyId}/${deviceSeg}/${event.ts}-${crypto.randomUUID()}.${ext}`;
      const { error: upErr } = await db.storage.from("screenshots").upload(path, bytes, { contentType, upsert: false });
      if (upErr) {
        errors.push(`screenshot upload failed at ts ${event.ts}`);
        continue;
      }
      screenshotRows.push({
        device_id: p.device_id, username: p.username, company_id: companyId, image_url: path, ts: event.ts,
        redaction, policy_id: decision.policy_id, retention_until: retentionUntil(event.ts, decision.retention_days),
      });
    }

    // Legacy agents that host images elsewhere (validated as https URLs); same policy check.
    for (const s of p.screenshots) {
      const decision = await decide(s.ts);
      if (!decision.allowed) {
        bump(`screenshot_${decision.reason}`);
        continue;
      }
      if (decision.blur_mode === "blur") {
        bump("screenshot_unblurred");
        continue;
      }
      screenshotRows.push({
        device_id: p.device_id, username: p.username, company_id: companyId, image_url: s.image_url, ts: s.ts,
        redaction: "none", policy_id: decision.policy_id, retention_until: retentionUntil(s.ts, decision.retention_days),
      });
    }

    // ---- Events (core write: failure => 500 so the agent retries)
    const eventRows = cleanedEvents.map((e) => ({
      device_id: p.device_id,
      username: p.username,
      company_id: companyId,
      type: TYPE_NORMALIZATION[e.type] ?? e.type,
      ts: e.ts,
      data: e.data,
    }));
    if (eventRows.length > 0) {
      const { error } = await db.from("events").insert(eventRows);
      if (error) throw new Error(`events insert failed: ${error.message}`);
    }

    if (screenshotRows.length > 0) {
      const { error } = await db.from("screenshots").insert(screenshotRows);
      if (error) errors.push("screenshot rows insert failed");
    }

    // ---- USB events
    const usbRows = cleanedEvents
      .filter((e) => e.type === "usb")
      .map((e) => {
        const action = firstStr(e.data, ["action"], 32) ?? "connected";
        const duration = Number(e.data.duration);
        return {
          device_id: p.device_id,
          username: p.username,
          company_id: companyId,
          usb_device_name: firstStr(e.data, ["usb_device_name", "device", "name"], 256) ?? "Unknown USB Device",
          usb_device_type: firstStr(e.data, ["device_type", "usb_device_type"], 64) ?? "unknown",
          vendor_id: firstStr(e.data, ["vendor_id", "vid"], 32),
          product_id: firstStr(e.data, ["product_id", "pid"], 32),
          serial_number: firstStr(e.data, ["serial_number", "serial"], 128),
          action,
          status: action === "disconnected" || action === "removed" ? "disconnected" : "active",
          ts: e.ts,
          duration_seconds: Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0,
        };
      });
    if (usbRows.length > 0) {
      const { error } = await db.from("usb_events").insert(usbRows);
      if (error) errors.push("usb events insert failed");
    }

    // ---- Alerts
    let blacklistedApps: string[] = [];
    const { data: settings, error: settingsErr } = await db
      .from("settings")
      .select("blacklisted_apps")
      .eq("company_id", companyId)
      .limit(1)
      .maybeSingle();
    if (settingsErr) errors.push("settings lookup failed; blacklist alerts skipped");
    else if (Array.isArray(settings?.blacklisted_apps)) {
      blacklistedApps = (settings.blacklisted_apps as unknown[])
        .filter((b): b is string => typeof b === "string" && b.trim() !== "")
        .map((b) => b.toLowerCase());
    }

    const alertRows: { device_id: string; username: string; company_id: string; type: string; severity: string; message: string; ts: number }[] = [];
    for (const e of cleanedEvents) {
      const type = TYPE_NORMALIZATION[e.type] ?? e.type;
      const base = { device_id: p.device_id, username: p.username, company_id: companyId, ts: e.ts };

      if (type === "usb" && e.data.action === "connected") {
        const name = firstStr(e.data, ["usb_device_name", "name", "device"], 256) ?? "Unknown";
        alertRows.push({ ...base, type: "usb", severity: "high", message: `USB device connected: ${name}` });
      }
      if (type === "app_usage" && blacklistedApps.length > 0) {
        const appName = firstStr(e.data, ["app_name", "app", "name"], 256) ?? "";
        const lower = appName.toLowerCase();
        if (appName && blacklistedApps.some((b) => lower.includes(b))) {
          alertRows.push({ ...base, type: "blacklist", severity: "medium", message: `Blacklisted app detected: ${appName}` });
        }
      }
      if (type === "file" && e.data.action === "deleted") {
        const path = firstStr(e.data, ["path"], 1024) ?? "Unknown";
        alertRows.push({ ...base, type: "file", severity: "high", message: `File deleted: ${path}` });
      }
    }
    if (alertRows.length > 0) {
      const { error } = await db.from("alerts").insert(alertRows);
      if (error) errors.push("alerts insert failed");
    }

    if (errors.length > 0) {
      console.error("agent-ingest partial failure:", errors.join("; "));
      log.error("Agent batch stored with failures", { event: "ingest.partial_failure", context: { errors } });
    }

    return json({
      success: errors.length === 0,
      events_count: eventRows.length,
      screenshots_count: screenshotRows.length,
      alerts_count: alertRows.length,
      rejected_events: p.rejected,
      skipped_by_plan: skippedByPlan,
      skipped_by_policy: skippedByPolicy,
      redacted_events: redactedEvents,
      logs: logsResult,
      errors,
    });
  } catch (err) {
    if (err instanceof HttpError) {
      log.warn(`Agent request refused: ${err.message}`, { event: "ingest.http_error", context: { status: err.status } });
      return json({ error: err.message }, err.status);
    }
    const message = err instanceof Error ? err.message : (err as { message?: unknown })?.message ?? String(err);
    console.error("agent-ingest failed:", message);
    log.error(`Agent batch failed: ${String(message)}`, { event: "ingest.failed", error: err });
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient, onUnhandled: () => json({ error: "Internal server error" }, 500) }));
