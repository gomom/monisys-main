// The server's configured public addresses, for Settings → Server address (company admins only):
// SITE_URL (the console) and API_EXTERNAL_URL (what agents and email links use). Not secret.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, json, optionalEnv, requireEnv } from "../_shared/http.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

/** An http(s) URL without credentials, query or fragment, else null. */
function cleanUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

Deno.serve(withRequestLog("edge.server-info", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const token = bearerToken(req);
  if (!token) return json({ error: "Unauthorized" }, 401);
  const db = createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: isAdmin, error } = await db.rpc("has_any_role", { _roles: ["admin"] });
  if (error) return json({ error: "Unauthorized" }, 401);
  if (isAdmin !== true) return json({ error: "Forbidden" }, 403);
  return json({ site_url: cleanUrl(optionalEnv("SITE_URL")), api_external_url: cleanUrl(optionalEnv("API_EXTERNAL_URL")) });
}, { getClient: serviceLogClient }));
