/**
 * Plain-language sign-in errors. Browsers report an unreachable server as "Failed to fetch"
 * (Chrome), "NetworkError when attempting to fetch resource." (Firefox) or "Load failed" (Safari);
 * supabase-js wraps them as AuthRetryableFetchError with status 0.
 */
const NETWORK = /failed to fetch|networkerror|load failed|network request failed|fetch failed/i;

export function isNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; message?: unknown; status?: unknown };
  return e.name === "AuthRetryableFetchError" || e.status === 0 || (typeof e.message === "string" && NETWORK.test(e.message));
}

export function describeAuthError(err: unknown, apiUrl: string): string {
  if (isNetworkError(err)) {
    return `Cannot reach the MoniSys server at ${apiUrl}. Check that the server is running and that you opened the console at its current address.`;
  }
  if (err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string" && (err as { message: string }).message) {
    return (err as { message: string }).message;
  }
  return "Sign-in failed. Please try again.";
}

/**
 * A short, readable message for any API error shown to people: unreachable server, gateway errors
 * (whose message is often an HTML error page), timeouts, or the API's own message.
 */
export function describeApiError(err: unknown, apiUrl: string): string {
  if (isNetworkError(err)) return describeAuthError(err, apiUrl);
  const e = (err && typeof err === "object" ? err : {}) as { name?: unknown; message?: unknown; code?: unknown };
  const message = typeof e.message === "string" ? e.message.trim() : "";
  if (e.name === "TimeoutError" || e.name === "AbortError" || /did not answer within/.test(message)) {
    return "The server did not answer in time. Try again in a minute.";
  }
  if (/^\s*</.test(message) || /\b50[234]\b.*(gateway|unavailable)/i.test(message)) {
    return "The server is temporarily unavailable (a MoniSys service is not responding). Try again in a minute.";
  }
  if (message) return message.length > 200 ? `${message.slice(0, 200)}…` : message;
  return "Something went wrong. Try again.";
}
