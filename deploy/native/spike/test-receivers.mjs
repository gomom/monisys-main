// SPIKE/TEST ONLY: a local SMTP sink and webhook receiver for the K4 delivery tests.
//   SMTP  127.0.0.1:$SMTP_SINK_PORT (default 2525): EHLO/HELO, MAIL, RCPT, DATA, RSET, NOOP, QUIT.
//         Plain text only (no STARTTLS, no AUTH): the client must be configured with SMTP_SECURITY=none
//         and no credentials. Each message is written to $OUT_DIR/mail-<n>.json {from, to, data}.
//   HTTP  127.0.0.1:$HOOK_PORT (default 2526): POST /ok -> 200, POST /fail -> 500. Each request is
//         written to $OUT_DIR/hook-<n>.json {path, signature, body}.
// No external packages. Binds to $BIND (default 127.0.0.1; the docker0 address for the Docker test stack).
import net from "node:net";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const out = process.env.OUT_DIR;
if (!out) { console.error("set OUT_DIR"); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
let n = 0;
const save = (prefix, obj) => fs.writeFileSync(path.join(out, `${prefix}-${String(++n).padStart(4, "0")}.json`), JSON.stringify(obj));

net.createServer((sock) => {
  let buf = "", from = "", to = [], inData = false, data = "";
  const say = (s) => sock.write(s + "\r\n");
  say("220 sink ESMTP");
  sock.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    if (buf.length > 5_000_000) { sock.destroy(); return; }
    for (;;) {
      if (inData) {
        const end = buf.indexOf("\r\n.\r\n");
        if (end < 0) return;
        data += buf.slice(0, end + 2); buf = buf.slice(end + 5); inData = false;
        save("mail", { from, to, data }); from = ""; to = []; data = "";
        say("250 queued"); continue;
      }
      const i = buf.indexOf("\r\n");
      if (i < 0) return;
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === "EHLO") { sock.write("250-sink\r\n250 8BITMIME\r\n"); }
      else if (verb === "HELO" || verb === "NOOP" || verb === "RSET") say("250 ok");
      else if (verb === "MAIL") { from = line.replace(/^MAIL FROM:<(.*)>.*$/i, "$1"); say("250 ok"); }
      else if (verb === "RCPT") { to.push(line.replace(/^RCPT TO:<(.*)>.*$/i, "$1")); say("250 ok"); }
      else if (verb === "DATA") { inData = true; say("354 end with <CRLF>.<CRLF>"); }
      else if (verb === "QUIT") { say("221 bye"); sock.end(); return; }
      else say("502 not implemented");
    }
  });
  sock.on("error", () => {});
}).listen(Number(process.env.SMTP_SINK_PORT ?? 2525), process.env.BIND ?? "127.0.0.1");

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1_000_000) req.destroy(); });
  req.on("end", () => {
    save("hook", { path: req.url, signature: req.headers["x-monisys-signature"] ?? null, body });
    res.writeHead(req.url === "/fail" ? 500 : 200, { "content-type": "text/plain" }).end(req.url === "/fail" ? "nope" : "ok");
  });
}).listen(Number(process.env.HOOK_PORT ?? 2526), process.env.BIND ?? "127.0.0.1");
console.log("receivers up");
