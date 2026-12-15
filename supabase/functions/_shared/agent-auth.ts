// Agent authentication shared by agent-ingest and policy-bundle.
// Per-company keys (stored as SHA-256 in agent_keys) first; the legacy single shared key is
// honoured only when explicitly bound to one company. Per-device credentials (roadmap Phase 4)
// will replace both as the production model.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { optionalEnv, sha256Hex, timingSafeEqual } from "./http.ts";
import { isUuid } from "./validation.ts";

export interface AgentTenant {
  companyId: string;
  keyId: string | null;
}

export async function resolveAgentCompany(db: SupabaseClient, apiKey: string): Promise<AgentTenant | null> {
  if (apiKey.length < 16 || apiKey.length > 256) return null;

  const { data: key, error } = await db
    .from("agent_keys")
    .select("id, company_id")
    .eq("key_hash", await sha256Hex(apiKey))
    .is("revoked_at", null)
    .maybeSingle();
  if (error) throw new Error(`agent key lookup failed: ${error.message}`);
  if (key) return { companyId: key.company_id as string, keyId: key.id as string };

  const legacyKey = optionalEnv("AGENT_API_KEY");
  const legacyCompany = optionalEnv("LEGACY_AGENT_COMPANY_ID");
  if (legacyKey && legacyCompany && isUuid(legacyCompany) && timingSafeEqual(apiKey, legacyKey)) {
    return { companyId: legacyCompany, keyId: null };
  }
  return null;
}
