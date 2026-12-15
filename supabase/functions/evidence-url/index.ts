// Returns a short-lived signed URL for one screenshot, after checking the caller's role and a
// stated purpose. Every attempt (allowed or denied) is written to audit_events.
// Browsers have no direct read access to the screenshots bucket (migration 20261130100300).
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, HttpError, json, readJsonBody, requireEnv } from "../_shared/http.ts";
import { isLicenseValid } from "../_shared/license.ts";
import { isUuid } from "../_shared/validation.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

const EVIDENCE_ROLES = new Set(["admin", "manager", "analyst"]);
const SIGNED_URL_SECONDS = 60;
const PURPOSE_MIN = 10;
const PURPOSE_MAX = 500;

type Audit = (outcome: "success" | "denied" | "error", details: Record<string, unknown>) => Promise<void>;

Deno.serve(withRequestLog("edge.evidence", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  let db: SupabaseClient | null = null;
  let audit: Audit | null = null;
  try {
    const token = bearerToken(req);
    if (!token) return json({ error: "Not authenticated" }, 401);

    db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authErr } = await db.auth.getUser(token);
    if (authErr || !user) return json({ error: "Invalid session" }, 401);

    const body = await readJsonBody(req, 4096);
    if (typeof body !== "object" || body === null || Array.isArray(body)) return json({ error: "Body must be a JSON object" }, 400);
    const b = body as Record<string, unknown>;
    const screenshotId = b.screenshot_id;
    const purpose = typeof b.purpose === "string" ? b.purpose.trim() : "";
    const disposition = b.disposition === "download" ? "download" : "view";
    if (!isUuid(screenshotId)) return json({ error: "screenshot_id must be a UUID" }, 400);
    if (purpose.length < PURPOSE_MIN || purpose.length > PURPOSE_MAX) {
      return json({ error: `purpose must be ${PURPOSE_MIN}-${PURPOSE_MAX} characters` }, 400);
    }

    // Tenant and role come from the server, never from the request.
    const { data: profile, error: profErr } = await db
      .from("profiles").select("company_id, status").eq("user_id", user.id).maybeSingle();
    if (profErr) throw profErr;
    const companyId = profile?.company_id ?? null;
    log.setScope({ company_id: companyId });
    if (!companyId || profile?.status !== "approved") return json({ error: "Access denied" }, 403);

    const client = db;
    audit = async (outcome, details) => {
      const { error } = await client.rpc("log_audit_event_service", {
        _company_id: companyId, _actor_id: user.id, _actor_kind: "user",
        _action: `evidence.screenshot_${disposition}`, _target_type: "screenshot", _target_id: screenshotId as string,
        _outcome: outcome, _purpose: purpose, _details: details,
      });
      if (error) throw new Error(`audit write failed: ${error.message}`);
    };

    const { data: roles, error: roleErr } = await db
      .from("user_roles").select("role, company_id").eq("user_id", user.id);
    if (roleErr) throw roleErr;
    const allowed = (roles ?? []).some(
      (r) => EVIDENCE_ROLES.has(String(r.role)) && (r.company_id === null || r.company_id === companyId),
    );
    if (!allowed) {
      await audit("denied", { reason: "role" });
      return json({ error: "Your role cannot view evidence" }, 403);
    }

    const { data: license, error: licErr } = await db
      .from("licenses").select("status, expires_at, trial_ends_at").eq("company_id", companyId).maybeSingle();
    if (licErr) throw licErr;
    if (!isLicenseValid(license)) {
      await audit("denied", { reason: "license" });
      return json({ error: "Your company's license is not active" }, 402);
    }

    const { data: shot, error: shotErr } = await db
      .from("screenshots").select("id, company_id, image_url, redaction, device_id, ts")
      .eq("id", screenshotId).eq("company_id", companyId).maybeSingle();
    if (shotErr) throw shotErr;
    if (!shot) {
      await audit("denied", { reason: "not_found" });
      return json({ error: "Screenshot not found" }, 404);
    }

    const ref = String(shot.image_url);
    let url: string;
    if (/^https:\/\//i.test(ref)) {
      url = ref; // legacy externally hosted image; access is still audited
    } else {
      // Stored object paths always start with the owning company id.
      if (!ref.startsWith(`${companyId}/`)) {
        await audit("denied", { reason: "path_scope" });
        return json({ error: "Screenshot not found" }, 404);
      }
      const { data: signed, error: signErr } = await db.storage
        .from("screenshots")
        .createSignedUrl(ref, SIGNED_URL_SECONDS, disposition === "download" ? { download: true } : undefined);
      if (signErr || !signed?.signedUrl) {
        await audit("error", { reason: "sign_failed" });
        return json({ error: "Could not create a link for this screenshot" }, 502);
      }
      // Return an API-relative path: the absolute URL would use this function's internal
      // SUPABASE_URL (e.g. http://gateway:8000), which browsers cannot reach.
      const u = new URL(signed.signedUrl);
      const at = u.pathname.indexOf("/storage/v1/");
      url = at >= 0 ? u.pathname.slice(at) + u.search : `/storage/v1${u.pathname}${u.search}`;
    }

    // Audit before releasing the URL: no audit row, no evidence.
    await audit("success", { device_id: shot.device_id, captured_ts: shot.ts, redaction: shot.redaction });
    // `url` is absolute for legacy external images, otherwise relative to the API base URL.
    return json({ url, expires_in: SIGNED_URL_SECONDS, redaction: shot.redaction });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("evidence-url failed:", err instanceof Error ? err.message : String(err));
    log.error("Evidence link request failed", { event: "request.unhandled", error: err });
    if (audit) {
      try {
        await audit("error", { reason: "internal" });
      } catch (auditErr) {
        console.error("evidence-url audit of failure failed:", auditErr instanceof Error ? auditErr.message : String(auditErr));
      }
    }
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));
