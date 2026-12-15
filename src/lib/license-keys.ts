import { formatLicenseKey } from "../../supabase/functions/_shared/license";

/** New vendor license key (shown once to the platform operator; only its hash is stored). */
export function generateLicenseKey(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return formatLicenseKey(bytes);
}
