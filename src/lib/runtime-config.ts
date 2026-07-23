const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1"]);

function browserHostname() {
  if (typeof window === "undefined") return null;
  return window.location.hostname;
}

export function resolveNetworkUrl(configuredUrl: string | undefined, fallbackPort: string) {
  if (!configuredUrl) return "";

  try {
    const url = new URL(configuredUrl);
    const host = browserHostname();

    if (host && !LOCAL_HOSTS.has(host) && LOCAL_HOSTS.has(url.hostname)) {
      url.hostname = host;
      url.protocol = window.location.protocol;
      if (!url.port) url.port = fallbackPort;
    }

    return url.toString().replace(/\/$/, "");
  } catch {
    return configuredUrl.replace(/\/$/, "");
  }
}

export const SUPABASE_URL = resolveNetworkUrl(import.meta.env.VITE_SUPABASE_URL, "54321");

/**
 * Screenshot (and similar Storage-backed) URLs are written by the `agent-ingest`
 * edge function, which runs inside the Supabase CLI's Docker network where
 * `SUPABASE_URL` resolves to the internal Kong service address
 * (`http://kong:8000`) rather than anything a browser can reach — so rows
 * written that way have a stored `image_url` that 404s/blank-loads for every
 * viewer. Since only the browser knows which host it can actually reach
 * (localhost, a LAN IP, ...), rebuild the URL here using the already-resolved
 * `SUPABASE_URL` above, keeping only the object path. Also accepts a bare
 * bucket-relative path (e.g. if a producer stores just `device/file.jpg`).
 */
export function resolveScreenshotUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return `${SUPABASE_URL}${parsed.pathname}${parsed.search}`;
  } catch {
    const path = value.replace(/^\/+/, "");
    return `${SUPABASE_URL}/storage/v1/object/public/screenshots/${path}`;
  }
}

