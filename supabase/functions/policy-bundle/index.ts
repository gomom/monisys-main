// Signed policy bundle for one device (roadmap Phase 3).
//   GET ?device_id=<id>   header x-api-key, optional If-None-Match: "<version>"
//     200 { version, payload, signature, key_id, algorithm, expires_at }   payload = the exact signed string
//     304 when the agent already has this version
//     503 { status: "unavailable" } when signing is not configured: agents keep their last-known-good bundle
//   GET ?public_key=1     -> { key_id, algorithm, public_key }  (for pinning at agent build time)
// The private key comes only from the POLICY_SIGNING_KEY environment variable (base64 PKCS#8 Ed25519);
// it is never stored in the database or sent anywhere.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders, HttpError, json, optionalEnv, requireEnv } from "../_shared/http.ts";
import { resolveAgentCompany } from "../_shared/agent-auth.ts";
import { isLicenseValid } from "../_shared/license.ts";
import { canonicalJson, toPolicies } from "../_shared/policy.ts";
import { toPrivacyRules } from "../_shared/privacy.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

const BUNDLE_TTL_DAYS = 7;
const REUSE_MIN_REMAINING_MS = 24 * 60 * 60 * 1000;
const DEVICE_ID_RE = /^[^/\\]{1,128}$/;

interface Signer {
  keyId: string;
  publicKeyB64: string;
  sign(data: string): Promise<string>;
}
let signerPromise: Promise<Signer | null> | null = null;

const b64ToBytes = (b64: string) => Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
const bytesToB64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));

/** Load and self-test the key pair once per isolate; null when not configured or mismatched. */
function getSigner(): Promise<Signer | null> {
  signerPromise ??= (async () => {
    const priv = optionalEnv("POLICY_SIGNING_KEY");
    const pub = optionalEnv("POLICY_SIGNING_PUBLIC_KEY");
    if (!priv || !pub) {
      console.error("policy-bundle: POLICY_SIGNING_KEY / POLICY_SIGNING_PUBLIC_KEY not configured");
      return null;
    }
    try {
      const pubRaw = b64ToBytes(pub);
      const privateKey = await crypto.subtle.importKey("pkcs8", b64ToBytes(priv), { name: "Ed25519" }, false, ["sign"]);
      const publicKey = await crypto.subtle.importKey("raw", pubRaw, { name: "Ed25519" }, true, ["verify"]);
      const probe = new TextEncoder().encode("monisys-policy-key-selftest");
      const sig = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, probe);
      if (!(await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, probe))) {
        console.error("policy-bundle: signing key does not match the configured public key");
        return null;
      }
      const keyId = hex(await crypto.subtle.digest("SHA-256", pubRaw)).slice(0, 16);
      return {
        keyId,
        publicKeyB64: bytesToB64(pubRaw),
        sign: async (data: string) =>
          bytesToB64(await crypto.subtle.sign({ name: "Ed25519" }, privateKey, new TextEncoder().encode(data))),
      };
    } catch (err) {
      console.error("policy-bundle: invalid signing key material:", err instanceof Error ? err.name : "unknown");
      return null;
    }
  })();
  return signerPromise;
}

Deno.serve(withRequestLog("edge.policy", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const params = new URL(req.url).searchParams;

  try {
    const signer = await getSigner();
    if (params.get("public_key") === "1") {
      if (!signer) return json({ status: "unavailable", error: "Policy signing is not configured" }, 503);
      return json({ key_id: signer.keyId, algorithm: "Ed25519", public_key: signer.publicKeyB64 });
    }

    const apiKey = req.headers.get("x-api-key");
    if (!apiKey) return json({ error: "Unauthorized" }, 401);
    const deviceId = (params.get("device_id") ?? "").trim();
    if (!DEVICE_ID_RE.test(deviceId)) return json({ error: "device_id is required (1-128 chars, no slashes)" }, 400);

    const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const tenant = await resolveAgentCompany(db, apiKey);
    if (!tenant) return json({ error: "Unauthorized" }, 401);
    const companyId = tenant.companyId;
    log.setScope({ company_id: companyId });

    const { data: license, error: licErr } = await db
      .from("licenses").select("status, expires_at, trial_ends_at").eq("company_id", companyId).maybeSingle();
    if (licErr) throw licErr;
    if (!isLicenseValid(license)) return json({ error: "License inactive" }, 402);

    // Explicit, distinguishable state: the agent keeps its last-known-good bundle.
    if (!signer) return json({ status: "unavailable", error: "Policy signing is not configured" }, 503);

    const { data: device, error: devErr } = await db
      .from("devices").select("department_id").eq("company_id", companyId).eq("device_id", deviceId).maybeSingle();
    if (devErr) throw devErr;
    const departmentId: string | null = device?.department_id ?? null;

    const content = await buildContent(db, companyId, deviceId, departmentId);
    const contentHash = await sha256(canonicalJson(content));
    const bundle = await getOrCreateBundle(db, signer, companyId, contentHash, content);

    const etag = `"${bundle.version}"`;
    if (req.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { ...corsHeaders, ETag: etag } });
    }
    return new Response(
      JSON.stringify({
        version: bundle.version, payload: bundle.payload, signature: bundle.signature,
        key_id: bundle.key_id, algorithm: "Ed25519", expires_at: bundle.expires_at,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json", ETag: etag, "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("policy-bundle failed:", err instanceof Error ? err.message : String(err));
    log.error("Policy bundle request failed", { event: "request.unhandled", error: err });
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));

/** Everything the device needs, without volatile fields (stable hash => cache reuse). */
async function buildContent(db: SupabaseClient, companyId: string, deviceId: string, departmentId: string | null) {
  const nowIso = new Date().toISOString();
  const { data: rows, error } = await db
    .from("dlp_policies")
    .select("id, name, priority, scope_type, scope_ids, conditions, action, severity, version, effective_from, effective_to")
    .eq("company_id", companyId).eq("status", "active").eq("enabled", true)
    .or(`effective_to.is.null,effective_to.gt."${nowIso}"`) // quoted: ISO time contains "." and ":"
    .order("priority").order("id")
    .limit(1000);
  if (error) throw new Error(`policy lookup failed: ${error.message}`);
  const { policies, invalid } = toPolicies(rows);
  // Fail closed on corrupt policy rows: never ship a bundle that silently omits a rule.
  if (invalid.length > 0) throw new Error(`invalid active policies: ${invalid.slice(0, 5).join(", ")}`);
  const applicable = policies.filter((p) =>
    p.scope_type === "company" || p.scope_type === "user" ||
    (p.scope_type === "device" && p.scope_ids.includes(deviceId)) ||
    (p.scope_type === "department" && departmentId !== null && p.scope_ids.includes(departmentId))
  );

  const { data: shotRows, error: shotErr } = await db
    .from("screenshot_policies")
    .select("id, scope_type, scope_id, enabled, interval_seconds, schedule_days, schedule_start, schedule_end, timezone, blur_mode, retention_days")
    .eq("company_id", companyId);
  if (shotErr) throw new Error(`screenshot policy lookup failed: ${shotErr.message}`);
  const rank = (t: string) => (t === "device" ? 0 : t === "department" ? 1 : 2);
  const screenshot = (shotRows ?? [])
    .filter((r) => r.scope_type === "company" || (r.scope_type === "device" && r.scope_id === deviceId) ||
      (r.scope_type === "department" && departmentId !== null && r.scope_id === departmentId))
    .sort((a, b) => rank(a.scope_type) - rank(b.scope_type))[0] ?? null;

  const { data: privRows, error: privErr } = await db
    .from("privacy_rules").select("field, match_type, pattern, action")
    .eq("company_id", companyId).eq("enabled", true).order("id").limit(500);
  if (privErr) throw new Error(`privacy rule lookup failed: ${privErr.message}`);

  return {
    schema: "monisys.policy.v1",
    company_id: companyId,
    device_id: deviceId,
    evaluation: "first-match-by-priority",
    policies: applicable,
    screenshot_policy: screenshot,
    privacy_rules: toPrivacyRules(privRows),
  };
}

type BundleRow = { version: number; payload: string; signature: string; key_id: string; expires_at: string };

async function getOrCreateBundle(
  db: SupabaseClient, signer: Signer, companyId: string, contentHash: string, content: Record<string, unknown>,
): Promise<BundleRow> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: existing, error } = await db
      .from("policy_bundles").select("version, payload, signature, key_id, expires_at")
      .eq("company_id", companyId).eq("content_hash", contentHash).maybeSingle();
    if (error) throw new Error(`bundle lookup failed: ${error.message}`);
    if (existing && existing.key_id === signer.keyId &&
        Date.parse(existing.expires_at) - Date.now() > REUSE_MIN_REMAINING_MS) {
      return existing as BundleRow;
    }

    const { data: latest, error: latestErr } = await db
      .from("policy_bundles").select("version").eq("company_id", companyId)
      .order("version", { ascending: false }).limit(1).maybeSingle();
    if (latestErr) throw new Error(`bundle version lookup failed: ${latestErr.message}`);
    const version = Number(latest?.version ?? 0) + 1;
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + BUNDLE_TTL_DAYS * 86400 * 1000);
    // Version and expiry are inside the signed payload: agents reject replays of older bundles.
    const payload = canonicalJson({ ...content, version, issued_at: issuedAt.toISOString(), expires_at: expiresAt.toISOString() });
    const signature = await signer.sign(payload);

    // Re-signing the same content (expired or new key) replaces the old row for that hash.
    if (existing) {
      const { error: delErr } = await db.from("policy_bundles").delete().eq("company_id", companyId).eq("content_hash", contentHash);
      if (delErr) throw new Error(`bundle refresh failed: ${delErr.message}`);
    }
    const row = { company_id: companyId, version, content_hash: contentHash, payload, signature, key_id: signer.keyId, expires_at: expiresAt.toISOString() };
    const { error: insErr } = await db.from("policy_bundles").insert(row);
    if (!insErr) return { version, payload, signature, key_id: signer.keyId, expires_at: row.expires_at };
    if (insErr.code !== "23505") throw new Error(`bundle insert failed: ${insErr.message}`);
    // Concurrent request created the same version/hash: retry the lookup.
  }
  throw new Error("could not allocate a bundle version");
}
