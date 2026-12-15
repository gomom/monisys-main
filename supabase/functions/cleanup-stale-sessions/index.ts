import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, json, optionalEnv, requireEnv, timingSafeEqual } from "../_shared/http.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

// System job. Callers must present either the service-role key as a Bearer token
// or `x-cron-secret` matching the CRON_SECRET function secret. Fails closed.
function isAuthorized(req: Request, serviceRoleKey: string): boolean {
  const token = bearerToken(req);
  if (token && timingSafeEqual(token, serviceRoleKey)) return true;

  const cronSecret = optionalEnv("CRON_SECRET");
  const presented = req.headers.get("x-cron-secret");
  return !!cronSecret && cronSecret.length >= 16 && !!presented && timingSafeEqual(presented, cronSecret);
}

Deno.serve(withRequestLog("edge.sessions", async (req, log) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST" && req.method !== "GET") return json({ error: "Method not allowed" }, 405);

  try {
    const serviceRoleKey = requireEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!isAuthorized(req, serviceRoleKey)) return json({ error: "Unauthorized" }, 401);

    const db = createClient(requireEnv("SUPABASE_URL"), serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await db.rpc("cleanup_stale_sessions");
    if (error) {
      console.error("cleanup_stale_sessions failed:", error.message);
      log.error(`Stale session cleanup failed: ${error.message}`, { event: "sessions.cleanup_failed" });
      return json({ error: "Cleanup failed" }, 500);
    }

    console.log(`Marked ${data} sessions as idle`);
    if (typeof data === "number" && data > 0) log.info(`Marked ${data} stale sessions as idle`, { event: "sessions.cleaned", context: { sessions: data } });
    return json({ cleaned: data });
  } catch (err) {
    console.error("cleanup-stale-sessions failed:", err instanceof Error ? err.message : String(err));
    log.error("Stale session cleanup failed", { event: "request.unhandled", error: err });
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));
