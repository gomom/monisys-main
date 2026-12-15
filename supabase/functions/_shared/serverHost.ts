// The host (name or IP, optional port) an agent sent its upload to, for the Server address page.
// Behind the gateway the original Host arrives as X-Forwarded-Host. Anything that is not a plain
// host[:port] is ignored (returns null), so nothing user-controlled beyond that reaches the database.
const HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62})?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62})?)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;

export function serverHostFrom(get: (name: string) => string | null): string | null {
  // A proxy chain may send several values; the first is what the client used.
  const raw = (get("x-forwarded-host") ?? get("host") ?? "").split(",")[0].trim();
  if (!raw || raw.length > 255 || !HOST.test(raw)) return null;
  const port = raw.match(/:(\d+)$/)?.[1];
  if (port && (Number(port) < 1 || Number(port) > 65535)) return null;
  return raw.toLowerCase();
}
