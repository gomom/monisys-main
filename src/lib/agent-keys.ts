import { sha256 } from "./sha256";

export const AGENT_KEY_PREFIX = "msk_";

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 256-bit random agent key, e.g. "msk_3q2+...". Shown to the admin once, never stored raw. */
export function generateAgentKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${AGENT_KEY_PREFIX}${base64url(bytes)}`;
}

/** Display prefix stored alongside the hash so admins can tell keys apart. */
export function agentKeyDisplayPrefix(key: string): string {
  return key.slice(0, AGENT_KEY_PREFIX.length + 8);
}

/** Must match supabase/functions/_shared/http.ts#sha256Hex. */
export async function sha256Hex(input: string): Promise<string> {
  return sha256(input);
}
