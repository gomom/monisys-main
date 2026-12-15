// Notification settings status for the console (admins only): whether SMTP is configured, the
// sender address, and whether private webhook targets are allowed. Never returns host
// credentials. Settings themselves live in the deployment environment (SMTP_*).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { bearerToken, corsHeaders, json, optionalEnv, requireEnv } from "../_shared/http.ts";
import { smtpConfigFrom } from "../_shared/smtp.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

Deno.serve(withRequestLog("edge.status", async (req, log) => {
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

  let smtp: { configured: boolean; from: string | null; security: string | null; problem: string | null };
  try {
    const cfg = smtpConfigFrom((n) => optionalEnv(n));
    smtp = { configured: !!cfg, from: cfg?.from ?? null, security: cfg?.security ?? null, problem: cfg ? null : "SMTP_HOST and SMTP_FROM are not set" };
  } catch (e) {
    smtp = { configured: false, from: null, security: null, problem: e instanceof Error ? e.message : "Invalid SMTP settings" };
  }
  return json({ smtp, webhook_allow_private: optionalEnv("WEBHOOK_ALLOW_PRIVATE") === "true" });
}, { getClient: serviceLogClient }));
