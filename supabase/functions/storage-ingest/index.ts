// Storage monitoring ingest for endpoint sensors and collectors (docs/operations/storage-monitoring.md).
// POST with `x-api-key` (per-company agent key) and a JSON body { action, device_id, agent_version?, ... }:
//   config         -> enabled storage_targets assigned to this device
//   heartbeat      -> upsert storage_target_status for the device's targets
//   events         -> insert storage_events (metadata only; honesty rules enforced)
//   claim_tests    -> pending connection tests for this device, atomically marked running
//   complete_test  -> running test -> passed|failed with checks[]
// The company always comes from the agent key, never from the payload. The device must already be
// registered to that company (agent-ingest registers it). No request bodies or keys are logged.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, HttpError, json, readJsonBody, requireEnv } from "../_shared/http.ts";
import { resolveAgentCompany } from "../_shared/agent-auth.ts";
import { isLicenseValid, isPlanFeatureEnabled } from "../_shared/license.ts";
import {
  parseEnvelope, parseEvents, parseHeartbeat, parseTestCompletion, SlidingWindowLimiter, STORAGE_LIMITS,
  targetMismatch, testConfigForSensor, type StorageEnvelope,
} from "../_shared/storage-validation.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

/** Tests older than this are expired in the console (TEST_EXPIRY_MS); do not hand them out. */
const TEST_PICKUP_WINDOW_MS = 120_000;
const MAX_TARGETS_PER_DEVICE = 200;

const limiter = new SlidingWindowLimiter(STORAGE_LIMITS.rateLimitRequests, STORAGE_LIMITS.rateLimitWindowMs);

interface Ctx {
  db: SupabaseClient;
  companyId: string;
  env: StorageEnvelope;
}

Deno.serve(withRequestLog("edge.storage", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const apiKey = req.headers.get("x-api-key");
    if (!apiKey) return json({ error: "Unauthorized" }, 401);

    const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const tenant = await resolveAgentCompany(db, apiKey);
    if (!tenant) return json({ error: "Unauthorized" }, 401);
    const companyId = tenant.companyId;
    log.setScope({ company_id: companyId });

    const parsed = parseEnvelope(await readJsonBody(req, STORAGE_LIMITS.maxBodyBytes));
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const env = parsed.value;

    if (!limiter.allow(`${companyId}:${env.device_id}`)) {
      return new Response(JSON.stringify({ error: "Too many requests" }), {
        status: 429,
        headers: { ...corsHeaders, "Content-Type": "application/json", "Retry-After": "30" },
      });
    }

    // License: storage monitoring is part of "File Activity". Fail closed.
    const { data: license, error: licErr } = await db
      .from("licenses")
      .select("plan, status, expires_at, trial_ends_at")
      .eq("company_id", companyId)
      .maybeSingle();
    if (licErr) throw new Error(`license lookup failed: ${licErr.message}`);
    if (!isLicenseValid(license)) return json({ error: "License inactive" }, 402);
    if (!isPlanFeatureEnabled(license.plan, "File Activity")) return json({ error: "Plan does not include File Activity" }, 402);

    // The device must be registered to the key's company. Unknown or foreign devices get nothing.
    const { data: device, error: devErr } = await db
      .from("devices")
      .select("device_id")
      .eq("device_id", env.device_id)
      .eq("company_id", companyId)
      .maybeSingle();
    if (devErr) throw new Error(`device lookup failed: ${devErr.message}`);
    if (!device) return json({ error: "Device is not registered to this company" }, 403);

    if (tenant.keyId) {
      const { error } = await db.from("agent_keys").update({ last_used_at: new Date().toISOString() }).eq("id", tenant.keyId);
      if (error) console.error("storage-ingest: agent key last_used_at update failed:", error.message);
    }

    const ctx: Ctx = { db, companyId, env };
    switch (env.action) {
      case "config":
        return await handleConfig(ctx);
      case "heartbeat":
        return await handleHeartbeat(ctx);
      case "events":
        return await handleEvents(ctx);
      case "claim_tests":
        return await handleClaimTests(ctx);
      case "complete_test":
        return await handleCompleteTest(ctx);
    }
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("storage-ingest failed:", err instanceof Error ? err.message : String(err));
    log.error("File activity upload failed", { event: "request.unhandled", error: err });
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));

// ---------------------------------------------------------------------------
// (a) Config pull
// ---------------------------------------------------------------------------
async function handleConfig({ db, companyId, env }: Ctx): Promise<Response> {
  const { data, error } = await db
    .from("storage_targets")
    .select("id, name, version, target_type, path, server, share_or_export, sub_path, event_source, recursive, include_patterns, exclude_patterns, file_extensions, event_categories, max_inspect_bytes, credential_ref")
    .eq("company_id", companyId)
    .eq("sensor_device_id", env.device_id)
    .eq("enabled", true)
    .order("name")
    .limit(MAX_TARGETS_PER_DEVICE);
  if (error) throw new Error(`targets lookup failed: ${error.message}`);
  return json({ targets: data ?? [], heartbeat_interval_seconds: 60 });
}

/** Enabled targets assigned to this device, keyed by id. */
async function ownedTargets(
  { db, companyId, env }: Ctx,
  ids: string[],
): Promise<Map<string, { name: string; event_source: string; event_categories: string[] }>> {
  const out = new Map<string, { name: string; event_source: string; event_categories: string[] }>();
  if (ids.length === 0) return out;
  const { data, error } = await db
    .from("storage_targets")
    .select("id, name, event_source, event_categories")
    .eq("company_id", companyId)
    .eq("sensor_device_id", env.device_id)
    .eq("enabled", true)
    .in("id", ids);
  if (error) throw new Error(`targets lookup failed: ${error.message}`);
  for (const t of data ?? []) {
    out.set(String(t.id), {
      name: String(t.name),
      event_source: String(t.event_source),
      event_categories: Array.isArray(t.event_categories) ? t.event_categories.map(String) : [],
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// (b) Heartbeat
// ---------------------------------------------------------------------------
async function handleHeartbeat(ctx: Ctx): Promise<Response> {
  const parsed = parseHeartbeat(ctx.env.body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const owned = await ownedTargets(ctx, parsed.value.map((s) => s.target_id));

  const nowIso = new Date().toISOString(); // server time: a skewed sensor clock cannot fake freshness
  const rejected: { target_id: string; reason: string }[] = [];
  const rows = parsed.value.flatMap((s) => {
    if (!owned.has(s.target_id)) {
      rejected.push({ target_id: s.target_id, reason: "target is not assigned to this device or is paused" });
      return [];
    }
    return [{
      target_id: s.target_id,
      company_id: ctx.companyId,
      health: s.health,
      errors: s.errors,
      sensor_version: ctx.env.agent_version,
      last_heartbeat_at: nowIso,
      updated_at: nowIso,
    }];
  });
  if (rows.length > 0) {
    const { error } = await ctx.db.from("storage_target_status").upsert(rows, { onConflict: "target_id" });
    if (error) throw new Error(`status upsert failed: ${error.message}`);
  }
  return json({ accepted: rows.length, rejected });
}

// ---------------------------------------------------------------------------
// (c) Events
// ---------------------------------------------------------------------------
async function handleEvents(ctx: Ctx): Promise<Response> {
  const parsed = parseEvents(ctx.env.body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const { events } = parsed.value;
  const rejected = [...parsed.value.rejected];
  const indexOf = new Map<string, number>();
  (ctx.env.body.events as unknown[]).forEach((raw, i) => {
    if (typeof raw === "object" && raw !== null && typeof (raw as { id?: unknown }).id === "string") {
      indexOf.set(((raw as { id: string }).id).toLowerCase(), i);
    }
  });

  const owned = await ownedTargets(ctx, [...new Set(events.map((e) => e.target_id))]);
  const lastEventAt = new Map<string, string>();
  const rows = events.flatMap((e) => {
    const t = owned.get(e.target_id);
    const reason = !t ? "target is not assigned to this device or is paused" : targetMismatch(e, t);
    if (!t || reason) {
      rejected.push({ index: indexOf.get(e.id) ?? -1, reason: reason ?? "rejected" });
      return [];
    }
    const prev = lastEventAt.get(e.target_id);
    if (!prev || prev < e.occurred_at) lastEventAt.set(e.target_id, e.occurred_at);
    return [{
      ...e,
      company_id: ctx.companyId,
      target_name: t.name.slice(0, 120),
      device_id: ctx.env.device_id,
      // Policy verdicts are not taken from sensors; evaluation is server-side (not implemented yet).
      policy_id: null,
      policy_name: null,
      policy_match: false,
      severity: null,
    }];
  });

  if (rows.length > 0) {
    // Event ids are agent-generated: a retried batch is a no-op for rows already stored.
    const { error } = await ctx.db.from("storage_events").upsert(rows, { onConflict: "id", ignoreDuplicates: true });
    if (error) throw new Error(`storage_events insert failed: ${error.message}`);
  }

  // last_event_at only moves forward. Non-fatal: events are stored; the next batch retries.
  const errors: string[] = [];
  for (const [targetId, at] of lastEventAt) {
    const { error: seedErr } = await ctx.db
      .from("storage_target_status")
      .upsert({ target_id: targetId, company_id: ctx.companyId }, { onConflict: "target_id", ignoreDuplicates: true });
    if (seedErr) {
      errors.push("status row create failed");
      continue;
    }
    const { error } = await ctx.db
      .from("storage_target_status")
      .update({ last_event_at: at, updated_at: new Date().toISOString() })
      .eq("target_id", targetId)
      .eq("company_id", ctx.companyId)
      .or(`last_event_at.is.null,last_event_at.lt."${at}"`);
    if (error) errors.push("last_event_at update failed");
  }
  if (errors.length > 0) console.error("storage-ingest partial failure:", errors.join("; "));

  return json({ success: errors.length === 0, accepted: rows.length, rejected, errors });
}

// ---------------------------------------------------------------------------
// (d) Connection tests
// ---------------------------------------------------------------------------
async function handleClaimTests({ db, companyId, env }: Ctx): Promise<Response> {
  const since = new Date(Date.now() - TEST_PICKUP_WINDOW_MS).toISOString();
  const { data, error } = await db
    .from("storage_target_tests")
    .select("id, target_id, config, requested_at")
    .eq("company_id", companyId)
    .eq("status", "pending")
    .eq("config->>sensor_device_id", env.device_id)
    .gte("requested_at", since)
    .order("requested_at")
    .limit(STORAGE_LIMITS.maxClaimTests);
  if (error) throw new Error(`tests lookup failed: ${error.message}`);

  const claimed: { test_id: string; target_id: string | null; requested_at: string; config: Record<string, unknown> }[] = [];
  for (const t of data ?? []) {
    // Conditional update = atomic claim: two concurrent pollers cannot both get the same test.
    const { data: won, error: claimErr } = await db
      .from("storage_target_tests")
      .update({ status: "running" })
      .eq("id", t.id)
      .eq("company_id", companyId)
      .eq("status", "pending")
      .select("id");
    if (claimErr) throw new Error(`test claim failed: ${claimErr.message}`);
    if (Array.isArray(won) && won.length === 1) {
      claimed.push({
        test_id: String(t.id),
        target_id: t.target_id === null ? null : String(t.target_id),
        requested_at: String(t.requested_at),
        config: testConfigForSensor(t.config),
      });
    }
  }
  return json({ tests: claimed });
}

async function handleCompleteTest({ db, companyId, env }: Ctx): Promise<Response> {
  const parsed = parseTestCompletion(env.body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const c = parsed.value;
  const { data, error } = await db
    .from("storage_target_tests")
    .update({ status: c.status, checks: c.checks, completed_at: new Date().toISOString() })
    .eq("id", c.test_id)
    .eq("company_id", companyId)
    .eq("status", "running")
    .eq("config->>sensor_device_id", env.device_id)
    .select("id");
  if (error) throw new Error(`test completion failed: ${error.message}`);
  if (!Array.isArray(data) || data.length === 0) {
    return json({ error: "Test is not running or is not assigned to this device" }, 409);
  }
  return json({ success: true });
}
