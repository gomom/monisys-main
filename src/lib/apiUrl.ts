import { recordServerDate } from "@/lib/serverClock";

/**
 * The API base URL the console talks to.
 *
 * Deployments set it at container start (deploy/web/40-runtime-config.sh). "same-origin" (the
 * default) means the web container proxies /auth, /rest, /realtime, /storage and /functions to the
 * gateway, so the console works from localhost, any IP or a host name without CORS. Without that,
 * a server whose LAN address changes (DHCP, Wi-Fi) breaks every sign-in.
 */
export function resolveApiUrl(raw: unknown, origin: string): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (value === "" || value === "same-origin") {
    if (!/^https?:\/\/[^/]+$/.test(origin)) throw new Error("Cannot determine the console origin for the API URL");
    return origin;
  }
  if (!/^https?:\/\/[^\s]+$/.test(value)) throw new Error("The API URL must start with http:// or https://");
  return value.replace(/\/+$/, "");
}

export const API_URL = resolveApiUrl(import.meta.env.VITE_SUPABASE_URL, globalThis.location?.origin ?? "");

/** Default limit for one API request from the console; long enough for the heaviest reports. */
export const API_TIMEOUT_MS = 30_000;

/** A request that failed on the server side (5xx) or never got an answer (network, timeout). */
export interface FetchFailure {
  url: string;
  method: string;
  status: number | null;
  error: string | null;
  durationMs: number;
  correlationId: string | null;
}

/**
 * fetch with a timeout, for the Supabase client. Without it a stalled upstream (a stopped service
 * behind the gateway, a dropped connection) leaves pages spinning with no error. A signal passed by
 * the caller still aborts the request. `onFailure` hears about 5xx answers and requests that got no
 * answer (not about requests the caller aborted); it must not throw, and the response is returned
 * unchanged either way.
 */
export function fetchWithTimeout(
  timeoutMs = API_TIMEOUT_MS,
  baseFetch: typeof fetch = (...a) => fetch(...a),
  onFailure?: (f: FetchFailure) => void,
): typeof fetch {
  return (input, init) => {
    const started = Date.now();
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
    const notify = (f: Omit<FetchFailure, "url" | "method" | "durationMs">) => {
      if (!onFailure) return;
      try { onFailure({ url, method, durationMs: Date.now() - started, ...f }); } catch { /* never break the request */ }
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException(`The server did not answer within ${timeoutMs / 1000} seconds`, "TimeoutError")), timeoutMs);
    const outer = init?.signal;
    const onAbort = () => controller.abort(outer?.reason);
    if (outer) {
      if (outer.aborted) controller.abort(outer.reason);
      else outer.addEventListener("abort", onAbort, { once: true });
    }
    return baseFetch(input, { ...init, signal: controller.signal })
      .then((res) => {
        recordServerDate(res.headers.get("date"), started, Date.now());
        if (res.status >= 500) notify({ status: res.status, error: null, correlationId: res.headers.get("x-correlation-id") });
        return res;
      }, (e: unknown) => {
        if (!outer?.aborted) {
          const named = typeof e === "object" && e !== null && typeof (e as { name?: unknown }).name === "string"
            ? `${(e as { name: string }).name}: ${String((e as { message?: unknown }).message ?? "")}` : "network error";
          notify({ status: null, error: named, correlationId: null });
        }
        throw e;
      })
      .finally(() => {
        clearTimeout(timer);
        outer?.removeEventListener("abort", onAbort);
      });
  };
}
