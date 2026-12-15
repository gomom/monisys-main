// Receives warnings and errors from the server's own containers (deploy/logship) and writes them to
// system_logs as source "infra" (platform-wide: only platform admins see them).
// Auth: header x-infra-log-secret must equal INFRA_LOG_SECRET (32+ characters). Fails closed: with
// no secret configured nothing is accepted.
import { corsHeaders, HttpError, json, optionalEnv, readJsonBody, timingSafeEqual } from "../_shared/http.ts";
import { INFRA_LIMITS, parseInfraRows } from "../_shared/infra-logs.ts";
import { withRequestLog } from "../_shared/log.ts";
import { serviceLogClient } from "../_shared/log-client.ts";

Deno.serve(withRequestLog("edge.infra-log", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const secret = optionalEnv("INFRA_LOG_SECRET") ?? "";
  if (secret.length < 32) return json({ error: "Infrastructure log shipping is not configured" }, 503);
  if (!timingSafeEqual(req.headers.get("x-infra-log-secret") ?? "", secret)) return json({ error: "Unauthorized" }, 401);

  try {
    const body = await readJsonBody(req, INFRA_LIMITS.maxBytes);
    let parsed;
    try {
      parsed = parseInfraRows(body);
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : "Invalid body" }, 400);
    }
    if (parsed.rows.length === 0) return json({ accepted: 0, merged: 0, rejected: parsed.rejected, errors: parsed.errors });

    const client = serviceLogClient();
    if (!client) return json({ error: "Log storage is not configured" }, 503);
    const { data, error } = await client.rpc("log_write", { _rows: parsed.rows }) as {
      data: { inserted?: number; merged?: number; rejected?: number; errors?: unknown[] } | null; error: { message: string } | null;
    };
    if (error) {
      console.error("log-ingest-infra: log_write failed:", error.message);
      return json({ error: "Could not store the log rows" }, 502);
    }
    return json({
      accepted: data?.inserted ?? 0, merged: data?.merged ?? 0,
      rejected: parsed.rejected + (data?.rejected ?? 0),
      errors: [...parsed.errors, ...(Array.isArray(data?.errors) ? data.errors : [])].slice(0, 5),
    });
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("log-ingest-infra failed:", err instanceof Error ? err.message : String(err));
    return json({ error: "Internal server error" }, 500);
  }
}, { getClient: serviceLogClient }));
