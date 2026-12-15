// Dry run of a draft or saved DLP policy against recent stored events (roadmap Phase 3).
// POST { policy_id? , policy? (draft fields), from, to, max_events? }  with a user JWT.
// Roles: admin, manager, analyst. Bounded: range <= 7 days, <= 10,000 events scanned.
// Returns aggregate counts and up to 50 sample matches (ids and metadata only, no payloads).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, HttpError, json, readJsonBody, requireEnv } from "../_shared/http.ts";
import { isUuid } from "../_shared/validation.ts";
import {
  enforceabilityError, evaluate, eventSignals, POLICY_SEVERITIES, SCOPE_TYPES, toPolicies, validateConditions,
  type DlpPolicy,
} from "../_shared/policy.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

const ROLES = new Set(["admin", "manager", "analyst"]);
const MAX_RANGE_MS = 7 * 86400 * 1000;
const PAGE = 1000;

Deno.serve(withRequestLog("edge.simulate", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    const token = bearerToken(req);
    if (!token) return json({ error: "Not authenticated" }, 401);
    const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authErr } = await db.auth.getUser(token);
    if (authErr || !user) return json({ error: "Invalid session" }, 401);

    const { data: profile, error: profErr } = await db
      .from("profiles").select("company_id, status").eq("user_id", user.id).maybeSingle();
    if (profErr) throw profErr;
    const companyId = profile?.company_id ?? null;
    log.setScope({ company_id: companyId });
    if (!companyId || profile?.status !== "approved") return json({ error: "Access denied" }, 403);
    const { data: roles, error: roleErr } = await db.from("user_roles").select("role, company_id").eq("user_id", user.id);
    if (roleErr) throw roleErr;
    if (!(roles ?? []).some((r) => ROLES.has(String(r.role)) && (r.company_id === null || r.company_id === companyId))) {
      return json({ error: "Your role cannot run policy simulations" }, 403);
    }

    const raw = await readJsonBody(req, 64 * 1024);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return json({ error: "Body must be a JSON object" }, 400);
    const body = raw as Record<string, unknown>;
    const from = typeof body.from === "string" ? new Date(body.from) : new Date(NaN);
    const to = typeof body.to === "string" ? new Date(body.to) : new Date(NaN);
    if (isNaN(from.getTime()) || isNaN(to.getTime()) || to <= from) return json({ error: "from/to must be valid ISO times, from < to" }, 400);
    if (to.getTime() - from.getTime() > MAX_RANGE_MS) return json({ error: "Range must not exceed 7 days" }, 400);
    const maxEvents = Math.min(Math.max(Number.isInteger(body.max_events) ? (body.max_events as number) : 5000, 1), 10000);

    // Policy under test: a saved one (same company) or a validated draft.
    let policy: DlpPolicy;
    if (body.policy_id !== undefined) {
      if (!isUuid(body.policy_id)) return json({ error: "policy_id must be a UUID" }, 400);
      const { data: row, error } = await db.from("dlp_policies")
        .select("id, name, priority, scope_type, scope_ids, conditions, action, severity, version, effective_from, effective_to")
        .eq("id", body.policy_id).eq("company_id", companyId).maybeSingle();
      if (error) throw error;
      if (!row) return json({ error: "Policy not found" }, 404);
      const { policies } = toPolicies([row]);
      if (policies.length !== 1) return json({ error: "Stored policy is invalid" }, 422);
      policy = policies[0];
    } else {
      const d = body.policy;
      if (typeof d !== "object" || d === null || Array.isArray(d)) return json({ error: "policy or policy_id is required" }, 400);
      const draft = d as Record<string, unknown>;
      const cond = validateConditions(draft.conditions);
      if (!cond.ok) return json({ error: cond.error }, 400);
      const action = String(draft.action ?? "monitor");
      const enfErr = enforceabilityError(action, cond.value);
      if (enfErr) return json({ error: enfErr }, 400);
      const scopeType = String(draft.scope_type ?? "company");
      if (!(SCOPE_TYPES as readonly string[]).includes(scopeType)) return json({ error: "invalid scope_type" }, 400);
      const scopeIds = Array.isArray(draft.scope_ids) ? draft.scope_ids.filter((x): x is string => typeof x === "string").slice(0, 500) : [];
      const severity = String(draft.severity ?? "medium");
      if (!(POLICY_SEVERITIES as readonly string[]).includes(severity)) return json({ error: "invalid severity" }, 400);
      policy = {
        id: "draft", name: "draft", priority: 0, scope_type: scopeType as DlpPolicy["scope_type"], scope_ids: scopeIds,
        conditions: cond.value, action: action as DlpPolicy["action"], severity: severity as DlpPolicy["severity"],
        version: 0, effective_from: null, effective_to: null,
      };
    }

    const { data: devices, error: devErr } = await db.from("devices").select("device_id, department_id").eq("company_id", companyId).limit(10000);
    if (devErr) throw devErr;
    const deptOf = new Map((devices ?? []).map((d) => [String(d.device_id), (d.department_id as string | null) ?? null]));

    const fromTs = Math.floor(from.getTime() / 1000);
    const toTs = Math.ceil(to.getTime() / 1000);
    let scanned = 0;
    let matched = 0;
    const byType: Record<string, number> = {};
    const samples: { event_id: string; ts: number; device_id: string; username: string | null; event_type: string }[] = [];
    let cursor: { ts: number; id: string } | null = null;

    while (scanned < maxEvents) {
      let q = db.from("events").select("id, ts, type, device_id, username, data")
        .eq("company_id", companyId).gte("ts", fromTs).lt("ts", toTs)
        .order("ts", { ascending: false }).order("id", { ascending: false })
        .limit(Math.min(PAGE, maxEvents - scanned));
      if (cursor) q = q.or(`ts.lt.${cursor.ts},and(ts.eq.${cursor.ts},id.lt.${cursor.id})`);
      const { data: rows, error } = await q;
      if (error) throw error;
      if (!rows || rows.length === 0) break;
      for (const e of rows) {
        scanned++;
        const data = typeof e.data === "object" && e.data !== null && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : {};
        const sig = eventSignals(String(e.type), data);
        const hits = evaluate([policy], sig, {
          device_id: String(e.device_id), username: (e.username as string | null) ?? null,
          department_id: deptOf.get(String(e.device_id)) ?? null, at: new Date(Number(e.ts) * 1000),
        });
        if (hits.length > 0) {
          matched++;
          byType[sig.event_type] = (byType[sig.event_type] ?? 0) + 1;
          if (samples.length < 50) {
            samples.push({ event_id: String(e.id), ts: Number(e.ts), device_id: String(e.device_id), username: (e.username as string | null) ?? null, event_type: sig.event_type });
          }
        }
      }
      const last = rows[rows.length - 1];
      cursor = { ts: Number(last.ts), id: String(last.id) };
      if (rows.length < PAGE) break;
    }

    const { error: auditErr } = await db.rpc("log_audit_event_service", {
      _company_id: companyId, _actor_id: user.id, _actor_kind: "user", _action: "policy.simulate",
      _target_type: "dlp_policy", _target_id: policy.id, _outcome: "success", _purpose: null,
      _details: { scanned, matched, from: from.toISOString(), to: to.toISOString() },
    });
    if (auditErr) throw new Error(`audit write failed: ${auditErr.message}`);

    return json({
      scanned, matched, truncated: scanned >= maxEvents, by_event_type: byType,
      would_apply: { action: policy.action, severity: policy.severity },
      note: "Simulation over stored events. Removable-media and file-type signals depend on what agents reported; file types are extension-based until content inspection exists.",
      samples,
    });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("policy-simulate failed:", err instanceof Error ? err.message : String(err));
    log.error("Policy simulation failed", { event: "request.unhandled", error: err });
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));
