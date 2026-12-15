// Minimal SMTP client (RFC 5321) for notifications: EHLO, STARTTLS or implicit TLS, AUTH PLAIN,
// MAIL/RCPT/DATA, QUIT. No third-party dependency. Transport is injected so the protocol logic
// runs under Vitest with a fake connection; notify-run supplies Deno TCP/TLS.
//
// Safety: credentials are never sent without TLS (fails closed); addresses and the subject are
// validated so no header or command injection is possible; the body is base64 encoded.

export interface Duplex {
  read(p: Uint8Array): Promise<number | null>;
  write(p: Uint8Array): Promise<number>;
  close(): void;
}
export interface Connector {
  connect(host: string, port: number): Promise<Duplex>;
  connectTls(host: string, port: number): Promise<Duplex>;
  startTls(conn: Duplex, host: string): Promise<Duplex>;
}
export type SmtpSecurity = "starttls" | "tls" | "none";
export interface SmtpConfig {
  host: string;
  port: number;
  security: SmtpSecurity;
  username?: string;
  password?: string;
  from: string;
  heloName?: string;
  timeoutMs?: number;
}
export interface MailAttachment {
  /** Shown to the recipient; reduced to [A-Za-z0-9._-]. */
  filename: string;
  /** "text/csv" and similar; parameters are not allowed. */
  contentType: string;
  content: string | Uint8Array;
}
export interface MailMessage {
  to: string[];
  subject: string;
  text: string;
  attachments?: MailAttachment[];
}

/** Upper bound for one message (body plus attachments, before base64). */
export const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;

export class SmtpError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

const ADDRESS = /^[^@\s<>()",;:\\[\]]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

export function isValidAddress(a: string): boolean {
  return a.length <= 254 && ADDRESS.test(a) && !/[\r\n]/.test(a);
}

/** Reads SMTP settings from environment-like values. Returns null when not configured. */
export function smtpConfigFrom(get: (name: string) => string | undefined): SmtpConfig | null {
  const host = get("SMTP_HOST")?.trim();
  const from = get("SMTP_FROM")?.trim();
  if (!host || !from) return null;
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host)) throw new SmtpError("SMTP_HOST is not a valid host name");
  if (!isValidAddress(from)) throw new SmtpError("SMTP_FROM is not a valid address");
  const security = (get("SMTP_SECURITY")?.trim().toLowerCase() || "starttls") as SmtpSecurity;
  if (!["starttls", "tls", "none"].includes(security)) throw new SmtpError("SMTP_SECURITY must be starttls, tls or none");
  const port = Number(get("SMTP_PORT") || (security === "tls" ? 465 : 587));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new SmtpError("SMTP_PORT is not a valid port");
  const username = get("SMTP_USER") || undefined;
  const password = get("SMTP_PASSWORD") || undefined;
  if ((username && !password) || (!username && password)) throw new SmtpError("Set both SMTP_USER and SMTP_PASSWORD, or neither");
  return { host, port, security, username, password, from };
}

// ---- message building ---------------------------------------------------------------------

function b64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return btoa(chunks.join(""));
}
const enc = new TextEncoder();

/** RFC 2047 encoded-word for non-ASCII header text; CR/LF removed. */
export function encodeHeader(text: string): string {
  const clean = text.replace(/[\r\n]+/g, " ").slice(0, 300);
  // deno-lint-ignore no-control-regex
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${b64(enc.encode(clean))}?=`;
}

function wrap76(s: string): string {
  return s.replace(/.{1,76}/g, "$&\r\n");
}

export function buildMessage(from: string, msg: MailMessage, now = new Date(), id = crypto.randomUUID()): string {
  if (!isValidAddress(from)) throw new SmtpError("Invalid sender address");
  if (msg.to.length === 0 || msg.to.length > 100) throw new SmtpError("1-100 recipients required");
  for (const t of msg.to) if (!isValidAddress(t)) throw new SmtpError(`Invalid recipient address: ${t.slice(0, 60)}`);
  const domain = from.split("@")[1];
  const headers = [
    `From: ${from}`,
    // Recipients are not listed in To: (each sees only that it was addressed); Bcc-like delivery.
    `To: undisclosed-recipients:;`,
    `Subject: ${encodeHeader(msg.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${id}@${domain}>`,
    "MIME-Version: 1.0",
    "Auto-Submitted: auto-generated",
  ];
  const textBody = wrap76(b64(enc.encode(msg.text.replace(/\r?\n/g, "\r\n"))));
  const attachments = msg.attachments ?? [];
  if (attachments.length === 0) {
    headers.push("Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64");
    return `${headers.join("\r\n")}\r\n\r\n${textBody}`;
  }
  if (attachments.length > 10) throw new SmtpError("At most 10 attachments");
  // The boundary is random base64-free text, so it cannot occur inside base64 parts.
  const boundary = `=_monisys_${id.replace(/[^A-Za-z0-9]/g, "")}`;
  let total = msg.text.length;
  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${textBody}`,
  ];
  for (const a of attachments) {
    if (!/^[a-z]+\/[a-z0-9.+-]+$/i.test(a.contentType)) throw new SmtpError("Invalid attachment content type");
    const name = attachmentName(a.filename);
    const bytes = typeof a.content === "string" ? enc.encode(a.content) : a.content;
    total += bytes.length;
    if (total > MAX_MESSAGE_BYTES) throw new SmtpError("Message is too large");
    parts.push(
      `--${boundary}\r\nContent-Type: ${a.contentType}; name="${name}"\r\n` +
        `Content-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(bytes))}`,
    );
  }
  headers.push(`Content-Type: multipart/mixed; boundary="${boundary}"`);
  return `${headers.join("\r\n")}\r\n\r\n${parts.join("")}--${boundary}--\r\n`;
}

/** A safe attachment file name: [A-Za-z0-9._-], no leading dot, at most 100 characters. */
export function attachmentName(name: string): string {
  const clean = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").slice(0, 100);
  return clean || "attachment";
}

/** Dot-stuffing (RFC 5321 4.5.2) and the terminating line. */
export function dataBlock(message: string): string {
  const normalised = message.replace(/\r?\n/g, "\r\n");
  const stuffed = normalised.split("\r\n").map((l) => (l.startsWith(".") ? `.${l}` : l)).join("\r\n");
  return `${stuffed}${stuffed.endsWith("\r\n") ? "" : "\r\n"}.\r\n`;
}

// ---- protocol -------------------------------------------------------------------------------

class Session {
  private buf = "";
  private readonly dec = new TextDecoder();
  constructor(public conn: Duplex, private readonly timeoutMs: number) {}

  private async readChunk(): Promise<void> {
    const p = new Uint8Array(4096);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const n = await Promise.race([
      this.conn.read(p),
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new SmtpError("SMTP server timed out")), this.timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
    if (n === null) throw new SmtpError("SMTP server closed the connection");
    this.buf += this.dec.decode(p.subarray(0, n));
    if (this.buf.length > 64 * 1024) throw new SmtpError("SMTP reply too long");
  }

  /** One (possibly multi-line) reply: returns the code and the text lines. */
  async reply(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    for (;;) {
      let i: number;
      while ((i = this.buf.indexOf("\r\n")) < 0) await this.readChunk();
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 2);
      const m = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!m) throw new SmtpError(`Malformed SMTP reply: ${line.slice(0, 80)}`);
      lines.push(m[3]);
      if (m[2] === " ") return { code: Number(m[1]), lines };
    }
  }

  async expect(codes: number[], what: string): Promise<string[]> {
    const r = await this.reply();
    if (!codes.includes(r.code)) throw new SmtpError(`${what} failed: ${r.code} ${r.lines.join(" ").slice(0, 160)}`, r.code);
    return r.lines;
  }

  async send(line: string): Promise<void> {
    const data = enc.encode(line);
    let off = 0;
    while (off < data.length) off += await this.conn.write(data.subarray(off));
  }

  async command(line: string, codes: number[], what: string): Promise<string[]> {
    if (/[\r\n]/.test(line)) throw new SmtpError("Refusing a command with a line break");
    await this.send(`${line}\r\n`);
    return this.expect(codes, what);
  }
}

export async function sendMail(cfg: SmtpConfig, connector: Connector, msg: MailMessage, now = new Date()): Promise<void> {
  const message = buildMessage(cfg.from, msg, now);
  const timeout = cfg.timeoutMs ?? 15_000;
  const helo = cfg.heloName && /^[A-Za-z0-9.-]{1,253}$/.test(cfg.heloName) ? cfg.heloName : "monisys.localdomain";
  let conn = cfg.security === "tls" ? await connector.connectTls(cfg.host, cfg.port) : await connector.connect(cfg.host, cfg.port);
  let s = new Session(conn, timeout);
  try {
    await s.expect([220], "Greeting");
    let ext = await s.command(`EHLO ${helo}`, [250], "EHLO");
    let secure = cfg.security === "tls";
    if (cfg.security === "starttls") {
      if (!ext.some((l) => /^STARTTLS\b/i.test(l))) throw new SmtpError("Server does not offer STARTTLS");
      await s.command("STARTTLS", [220], "STARTTLS");
      conn = await connector.startTls(conn, cfg.host);
      s = new Session(conn, timeout);
      ext = await s.command(`EHLO ${helo}`, [250], "EHLO after STARTTLS");
      secure = true;
    }
    if (cfg.username) {
      if (!secure) throw new SmtpError("Refusing to send SMTP credentials without TLS");
      if (!ext.some((l) => /^AUTH\b.*\bPLAIN\b/i.test(l))) throw new SmtpError("Server does not offer AUTH PLAIN");
      const token = b64(enc.encode(`\u0000${cfg.username}\u0000${cfg.password ?? ""}`));
      await s.command(`AUTH PLAIN ${token}`, [235], "Authentication");
    }
    await s.command(`MAIL FROM:<${cfg.from}>`, [250], "MAIL FROM");
    for (const to of msg.to) await s.command(`RCPT TO:<${to}>`, [250, 251], "RCPT TO");
    await s.command("DATA", [354], "DATA");
    await s.send(dataBlock(message));
    await s.expect([250], "Message");
    try { await s.command("QUIT", [221], "QUIT"); } catch { /* the message is already accepted */ }
  } finally {
    try { conn.close(); } catch { /* already closed */ }
  }
}
