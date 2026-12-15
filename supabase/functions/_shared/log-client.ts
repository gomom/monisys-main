// The client edge functions use to write their request logs (rpc log_write, service role).
// Deno only; kept apart from log.ts so that stays unit-testable without network imports.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { optionalEnv } from "./http.ts";
import type { LogRpcClient } from "./log.ts";

let cached: LogRpcClient | null = null;

/** A service-role client for log_write, or null when the environment lacks URL or key. */
export function serviceLogClient(): LogRpcClient | null {
  if (cached) return cached;
  const url = optionalEnv("SUPABASE_URL");
  const key = optionalEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  cached = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return cached;
}
