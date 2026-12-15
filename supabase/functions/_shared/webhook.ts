// Webhook helpers: URL policy, private-address detection (SSRF guard) and HMAC-SHA256 signing.
// Receivers verify: HMAC-SHA256(secret, `${t}.${rawBody}`) == v1 from `X-Monisys-Signature:
// t=<unix seconds>,v1=<hex>`, and reject old timestamps (replay).

export function parseIPv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((x) => x >= 0 && x <= 255) ? p : null;
}

/** Loopback, private, link-local, CGNAT, unspecified, multicast/reserved, and IPv6 equivalents. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) {
    const [a, b] = v4;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (!v6.includes(":")) return true; // not an IP we understand: treat as unsafe
  if (v6 === "::" || v6 === "::1") return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return isPrivateAddress(mapped[1]);
  const first = parseInt(v6.split(":")[0] || "0", 16);
  return (first & 0xfe00) === 0xfc00 /* fc00::/7 */ || (first & 0xffc0) === 0xfe80 /* fe80::/10 */ || (first & 0xff00) === 0xff00;
}

export class WebhookError extends Error {}

/** Parses and checks a webhook URL. https only, unless private targets are explicitly allowed. */
export function checkWebhookUrl(raw: string, allowPrivate: boolean): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new WebhookError("Invalid webhook URL");
  }
  if (u.username || u.password) throw new WebhookError("Webhook URL must not contain credentials");
  if (u.protocol !== "https:" && !(allowPrivate && u.protocol === "http:")) {
    throw new WebhookError("Webhook URL must use https (http is allowed only with WEBHOOK_ALLOW_PRIVATE=true)");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!allowPrivate && (parseIPv4(host) || host.includes(":")) && isPrivateAddress(host)) {
    throw new WebhookError("Webhook target is a private address");
  }
  if (!allowPrivate && (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))) {
    throw new WebhookError("Webhook target is a private host name");
  }
  return u;
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function signWebhook(secret: string, timestamp: number, body: string): Promise<string> {
  if (!secret || secret.length < 32) throw new WebhookError("Webhook secret missing");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  return `t=${timestamp},v1=${hex(sig)}`;
}
