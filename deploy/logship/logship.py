#!/usr/bin/env python3
"""Ships warnings and errors from this MoniSys stack's containers to System Status -> Logs.

Phase 6 of tasks/system-status-logs.md. Reads the json-file logs Docker keeps for each container
(mounted read-only; no Docker socket), keeps only the containers of its own compose project, turns
warning-or-worse lines into log rows and POSTs them to the log-ingest-infra edge function with the
shared INFRA_LOG_SECRET. Python standard library only.

Rules:
  * Never ships its own logs (no loops), and never more than MAX_PER_MINUTE rows a minute; rows over
    that are counted and reported in one infra.logs_dropped row.
  * Query strings and SQL literals are removed before sending; the server redacts again.
  * Containers already running when the shipper first starts are read from their end (no history);
    containers that appear later are read from the start, so boot failures are not missed.
  * Offsets are kept in STATE_DIR so a restart neither resends nor skips lines.
  * Without a valid secret it logs one line and waits; it never crash-loops.
"""
from __future__ import annotations

import json
import os
import re
import signal
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional

CONTAINERS_DIR = os.environ.get("DOCKER_CONTAINERS_DIR", "/docker-containers")
STATE_DIR = os.environ.get("STATE_DIR", "/state")
INGEST_URL = os.environ.get("INFRA_LOG_URL", "http://functions:9000/log-ingest-infra")
SCAN_SECONDS = 30
FLUSH_SECONDS = 5
BATCH_ROWS = 100
MAX_PER_MINUTE = 600
MAX_PENDING = 2000
MAX_READ_PER_PASS = 4 * 1024 * 1024
SLOW_MS = 1000

SEV_WARN, SEV_ERROR, SEV_CRITICAL = 30, 40, 50

# --------------------------------------------------------------------------------------------
# Line classification. Each returns (severity, message, extra context) or None to drop the line.
# --------------------------------------------------------------------------------------------
Classified = Optional[tuple[int, str, dict]]

_QS_RE = re.compile(r"\?[^\s\"]*")
_SQL_STR_RE = re.compile(r"'(?:[^']|'')*'")
_SQL_NUM_RE = re.compile(r"(?<![\w$.])-?\d+(?:\.\d+)?\b")
_WS_RE = re.compile(r"\s+")


def strip_query(text: str) -> str:
    """Drops query strings from URLs and request lines (filters, IDs, tokens live there)."""
    return _QS_RE.sub("", text)


def strip_sql_literals(sql: str) -> str:
    """Replaces string and number literals with ?, so values never leave the database host."""
    return _WS_RE.sub(" ", _SQL_NUM_RE.sub("?", _SQL_STR_RE.sub("?", sql))).strip()


def _json_line(line: str) -> Optional[dict]:
    if not line.startswith("{"):
        return None
    try:
        v = json.loads(line)
    except ValueError:
        return None
    return v if isinstance(v, dict) else None


def classify_gotrue(line: str) -> Classified:
    v = _json_line(line)
    if v is None:
        return None
    level = str(v.get("level", "")).lower()
    sev = {"warning": SEV_WARN, "warn": SEV_WARN, "error": SEV_ERROR, "fatal": SEV_CRITICAL, "panic": SEV_CRITICAL}.get(level)
    if sev is None:
        return None
    msg = str(v.get("msg") or v.get("message") or "")
    err = v.get("error")
    if isinstance(err, str) and err and err not in msg:
        msg = f"{msg}: {err}" if msg else err
    ctx = {k: v[k] for k in ("component", "status", "method") if isinstance(v.get(k), (str, int))}
    if isinstance(v.get("path"), str):
        ctx["path"] = strip_query(v["path"])
    return sev, msg or "auth error", ctx


def classify_pino(line: str) -> Classified:
    """Storage API (pino): numeric levels 40 warn, 50 error, 60 fatal."""
    v = _json_line(line)
    if v is None:
        return None
    level = v.get("level")
    if not isinstance(level, int) or level < 40:
        return None
    sev = SEV_WARN if level < 50 else SEV_ERROR if level < 60 else SEV_CRITICAL
    msg = str(v.get("msg") or "")
    err = v.get("err") or v.get("error")
    if isinstance(err, dict) and isinstance(err.get("message"), str):
        msg = f"{msg}: {err['message']}" if msg else err["message"]
    ctx: dict = {}
    req = v.get("req")
    if isinstance(req, dict):
        if isinstance(req.get("method"), str):
            ctx["method"] = req["method"]
        if isinstance(req.get("url"), str):
            ctx["path"] = strip_query(req["url"])
    res = v.get("res")
    if isinstance(res, dict) and isinstance(res.get("statusCode"), int):
        ctx["status"] = res["statusCode"]
    return sev, msg or "storage error", ctx


_ELIXIR_RE = re.compile(r"^\d{2}:\d{2}:\d{2}\.\d{3} \[(\w+)\] (.*)$")


def classify_elixir(line: str) -> Classified:
    """Realtime: `HH:MM:SS.mmm [level] message`."""
    m = _ELIXIR_RE.match(line)
    if not m:
        return None
    sev = {"warning": SEV_WARN, "warn": SEV_WARN, "error": SEV_ERROR,
           "critical": SEV_CRITICAL, "alert": SEV_CRITICAL, "emergency": SEV_CRITICAL}.get(m.group(1).lower())
    return (sev, m.group(2), {}) if sev else None


_ACCESS_RE = re.compile(r'^\S+ \S+ \S+ \[[^\]]+\] "(\w+) (\S+)[^"]*" (\d{3}) ')
_NGINX_ERR_RE = re.compile(r"^\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2} \[(\w+)\] \d+#\d+: (?:\*\d+ )?(.*)$")


def classify_nginx(line: str) -> Classified:
    """Gateway and web: access lines with 5xx; error-log lines at warn or worse."""
    m = _ACCESS_RE.match(line)
    if m:
        status = int(m.group(3))
        if status < 500:
            return None
        path = strip_query(m.group(2))
        return SEV_ERROR, f"HTTP {status} for {m.group(1)} {path}", {"status": status, "method": m.group(1), "path": path}
    m = _NGINX_ERR_RE.match(line)
    if not m:
        return None
    sev = {"warn": SEV_WARN, "error": SEV_ERROR, "crit": SEV_CRITICAL, "alert": SEV_CRITICAL, "emerg": SEV_CRITICAL}.get(m.group(1))
    if sev is None:
        return None
    msg = m.group(2)
    if "(2: No such file or directory)" in msg:  # a 404, not a problem
        return None
    # Drop client addresses and request details nginx appends: ", client: x, server: y, request: ..."
    msg = re.split(r", client: ", msg, maxsplit=1)[0]
    return sev, strip_query(msg), {}


_PGRST_RE = re.compile(r"^\d{2}/\w{3}/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4}: (.*)$")
_PGRST_BAD = re.compile(r"error|failed|could not|unable|refused|timed? ?out|terminat", re.I)


def classify_postgrest(line: str) -> Classified:
    m = _PGRST_RE.match(line)
    if not m:
        return None
    msg = m.group(1)
    if not _PGRST_BAD.search(msg):
        return None
    return SEV_WARN if "retry" in msg.lower() or "reconnect" in msg.lower() else SEV_ERROR, msg, {}


_EDGE_PATTERNS: list[tuple[re.Pattern[str], int]] = [
    (re.compile(r"^wall clock duration warning", re.I), SEV_WARN),
    (re.compile(r"^early termination has been triggered", re.I), SEV_WARN),
    (re.compile(r"^(cpu time|memory) limit", re.I), SEV_WARN),
    (re.compile(r"^(worker boot error|event loop error|InvalidWorkerCreation|InvalidWorkerResponse|uncaught)", re.I), SEV_ERROR),
    (re.compile(r"^function [a-z0-9-]+ failed to start", re.I), SEV_ERROR),  # deploy/functions/main
    (re.compile(r"^(panic|thread '.*' panicked)", re.I), SEV_CRITICAL),
]


def classify_edge(line: str) -> Classified:
    """Edge runtime. Function console output is not shipped: functions log to system_logs themselves."""
    for pat, sev in _EDGE_PATTERNS:
        if pat.search(line):
            return sev, line, {}
    return None


# Postgres with log_line_prefix '%h %m [%p] %e %q%u@%d ' (deploy/docker-compose.yml), e.g.
#   "172.21.0.5 2026-12-12 13:00:00.123 UTC [40] 57014 authenticator@postgres ERROR:  msg"
#   " 2026-12-12 13:00:00.123 UTC [40] 00000 LOG:  msg"   (background processes: no host, user)
_PG_RE = re.compile(r"^\s*(?:\S+ )?\d{4}-\d{2}-\d{2} [\d:.]+ \w+ \[\d+\] (?:([0-9A-Z]{5}) )?(?:\S*@\S* )?([A-Z]+):\s+(.*)$")
_PG_DURATION_RE = re.compile(r"^duration: ([\d.]+) ms\s+(?:statement|execute [^:]*|parse [^:]*|bind [^:]*): (.*)$")
# Statement errors that point at the server, not at the request: resources, limits, timeouts,
# shutdowns, I/O, internal errors, deadlocks, lock waits.
_PG_SERVER_CLASSES = ("53", "54", "57", "58", "XX")
_PG_SERVER_CODES = ("40P01", "55P03")


def classify_postgres(line: str) -> Classified:
    m = _PG_RE.match(line)
    if not m:
        return None
    code, level, msg = m.group(1), m.group(2), m.group(3)
    if level == "LOG":
        d = _PG_DURATION_RE.match(msg)
        if not d:
            return None
        ms = float(d.group(1))
        if ms < SLOW_MS:
            return None
        sql = strip_sql_literals(d.group(2))[:600]
        return SEV_WARN, f"Slow statement ({round(ms)} ms): {sql}", {"duration_ms": round(ms), "_module": "infra.db.slow"}
    ctx = {"sqlstate": code} if code and code != "00000" else {}
    if level == "PANIC":
        return SEV_CRITICAL, strip_sql_literals(msg), ctx
    if level == "FATAL":
        # 57P01-57P03: shutdown / restart in progress (expected during an upgrade): a warning.
        sev = SEV_WARN if code in ("57P01", "57P02", "57P03") else SEV_ERROR
        return sev, strip_sql_literals(msg), ctx
    if level == "ERROR":
        if code and (code.startswith(_PG_SERVER_CLASSES) or code in _PG_SERVER_CODES):
            return SEV_WARN if code in ("57014", "40P01", "55P03") else SEV_ERROR, strip_sql_literals(msg), ctx
        return None  # request errors (permissions, constraints, bad input): the API reports those
    if level == "WARNING":
        return SEV_WARN, strip_sql_literals(msg), ctx
    return None


def classify_generic(line: str) -> Classified:
    v = _json_line(line)
    if v is not None:
        level = str(v.get("level", "")).lower()
        sev = {"warn": SEV_WARN, "warning": SEV_WARN, "error": SEV_ERROR, "fatal": SEV_CRITICAL, "critical": SEV_CRITICAL}.get(level)
        if sev:
            return sev, str(v.get("msg") or v.get("message") or line), {}
        return None
    m = re.match(r"^\s*\[?(WARN|WARNING|ERROR|FATAL|CRITICAL)\]?[:\s]", line)
    if m:
        return {"WARN": SEV_WARN, "WARNING": SEV_WARN, "ERROR": SEV_ERROR}.get(m.group(1), SEV_CRITICAL), line, {}
    return None


CLASSIFIERS: dict[str, Callable[[str], Classified]] = {
    "auth": classify_gotrue, "storage": classify_pino, "realtime": classify_elixir,
    "gateway": classify_nginx, "web": classify_nginx, "caddy": classify_generic,
    "rest": classify_postgrest, "functions": classify_edge, "db": classify_postgres,
}
SKIP_SERVICES = {"bootstrap"}  # one-shot migrations: its failures stop the stack and show in `docker compose`


def service_module(service: str) -> str:
    s = re.sub(r"[^a-z0-9_-]+", "-", service.lower()).strip("-")[:40]
    return f"infra.{s or 'unknown'}"


def classify(service: str, line: str) -> Optional[dict]:
    """A log row for one container line, or None."""
    line = line.rstrip("\r\n")
    if not line.strip():
        return None
    fn = CLASSIFIERS.get(service, classify_generic)
    try:
        res = fn(line)
    except Exception:  # a parser bug must not stop shipping
        return None
    if res is None:
        return None
    sev, msg, ctx = res
    module = ctx.pop("_module", None) or service_module(service)
    msg = msg.strip()[:2000]
    if not msg:
        return None
    return {"severity": sev, "module": module, "message": msg, "context": {"service": service, **ctx}}


# --------------------------------------------------------------------------------------------
# Batching: merge repeats, cap the rate.
# --------------------------------------------------------------------------------------------
_FP_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_FP_HEX = re.compile(r"\b[0-9a-f]{8,}\b", re.I)
_FP_NUM = re.compile(r"\d+")


def fingerprint(module: str, message: str) -> str:
    m = _FP_NUM.sub("#", _FP_HEX.sub("#", _FP_UUID.sub("#", message.lower())))
    return f"{module}|{_WS_RE.sub(' ', m)[:300]}"


@dataclass
class Batcher:
    now: Callable[[], float] = time.time
    pending: dict = field(default_factory=dict)  # fingerprint -> row (insertion ordered)
    window_start: float = 0.0
    window_count: int = 0
    dropped: int = 0

    def add(self, row: dict, occurred_at: str) -> None:
        t = self.now()
        if t - self.window_start >= 60:
            self.window_start, self.window_count = t, 0
        key = fingerprint(row["module"], row["message"])
        if key in self.pending:
            self.pending[key]["repeat"] += 1
            return
        if self.window_count >= MAX_PER_MINUTE or len(self.pending) >= MAX_PENDING:
            self.dropped += 1
            return
        self.window_count += 1
        self.pending[key] = {**row, "occurred_at": occurred_at, "repeat": 1}

    def take(self, limit: int = BATCH_ROWS) -> list[dict]:
        keys = list(self.pending)[:limit]
        rows = [self.pending.pop(k) for k in keys]
        if self.dropped and len(rows) < limit:
            rows.append({"severity": SEV_WARN, "module": "infra.logship", "event": "infra.logs_dropped",
                         "message": "Infrastructure log rows dropped: rate limit reached",
                         "occurred_at": iso_now(), "repeat": 1,
                         "context": {"dropped": self.dropped, "limit_per_minute": MAX_PER_MINUTE}})
            self.dropped = 0
        return rows

    def put_back(self, rows: Iterable[dict]) -> None:
        """Rows whose send failed go back in front (bounded)."""
        restored = {}
        for r in rows:
            if r.get("event") == "infra.logs_dropped":
                self.dropped += int(r.get("context", {}).get("dropped", 0))
                continue
            restored[fingerprint(r["module"], r["message"])] = r
        for k, v in self.pending.items():
            if k in restored:
                restored[k]["repeat"] += v["repeat"]
            else:
                restored[k] = v
        while len(restored) > MAX_PENDING:
            restored.pop(next(iter(restored)))
            self.dropped += 1
        self.pending = restored


def iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# --------------------------------------------------------------------------------------------
# Container discovery and tailing.
# --------------------------------------------------------------------------------------------
@dataclass
class Container:
    cid: str
    service: str
    log_path: str


def read_config(cdir: str) -> Optional[dict]:
    try:
        with open(os.path.join(cdir, "config.v2.json"), encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else None
    except (OSError, ValueError):
        return None


def labels_of(cfg: dict) -> dict:
    labels = (cfg.get("Config") or {}).get("Labels") or {}
    return labels if isinstance(labels, dict) else {}


def own_identity(base: str, hostname: str) -> tuple[Optional[str], Optional[str]]:
    """(project, service) of this container, found by its hostname (the container id prefix)."""
    if not re.fullmatch(r"[0-9a-f]{12,64}", hostname or ""):
        return None, None
    try:
        names = os.listdir(base)
    except OSError:
        return None, None
    for n in names:
        if n.startswith(hostname):
            cfg = read_config(os.path.join(base, n))
            if cfg:
                lb = labels_of(cfg)
                return lb.get("com.docker.compose.project"), lb.get("com.docker.compose.service")
    return None, None


def discover(base: str, project: str, own_service: Optional[str]) -> list[Container]:
    out = []
    try:
        names = os.listdir(base)
    except OSError:
        return out
    for cid in names:
        if not re.fullmatch(r"[0-9a-f]{64}", cid):
            continue
        cdir = os.path.join(base, cid)
        cfg = read_config(cdir)
        if not cfg:
            continue
        lb = labels_of(cfg)
        if lb.get("com.docker.compose.project") != project:
            continue
        service = lb.get("com.docker.compose.service") or ""
        if not service or service == own_service or service in SKIP_SERVICES:
            continue
        out.append(Container(cid, service, os.path.join(cdir, f"{cid}-json.log")))
    return out


@dataclass
class Tail:
    offsets: dict  # cid -> {"ino": int, "pos": int}

    def read(self, c: Container, from_start: bool) -> list[tuple[str, str]]:
        """New (time, line) pairs of a container's log since the last read."""
        try:
            st = os.stat(c.log_path)
        except OSError:
            return []
        rec = self.offsets.get(c.cid)
        if rec is None:
            rec = {"ino": st.st_ino, "pos": 0 if from_start else st.st_size}
            self.offsets[c.cid] = rec
        if rec["ino"] != st.st_ino or st.st_size < rec["pos"]:  # rotated or truncated
            rec["ino"], rec["pos"] = st.st_ino, 0
        if st.st_size == rec["pos"]:
            return []
        out = []
        try:
            with open(c.log_path, "rb") as f:
                f.seek(rec["pos"])
                chunk = f.read(MAX_READ_PER_PASS)
        except OSError:
            return []
        end = chunk.rfind(b"\n")
        if end < 0:
            return []  # a partial line: wait for the rest
        rec["pos"] += end + 1
        for raw in chunk[: end + 1].splitlines():
            try:
                v = json.loads(raw)
            except ValueError:
                continue
            if isinstance(v, dict) and isinstance(v.get("log"), str):
                out.append((str(v.get("time") or iso_now()), v["log"]))
        return out


def load_offsets(path: str) -> Optional[dict]:
    try:
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        return v if isinstance(v, dict) else {}
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return {}


def save_offsets(path: str, offsets: dict) -> None:
    tmp = f"{path}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(offsets, f)
        os.replace(tmp, path)
    except OSError as e:
        log(f"cannot save offsets: {e.strerror}")


# --------------------------------------------------------------------------------------------
# Sending.
# --------------------------------------------------------------------------------------------
def send(rows: list[dict], secret: str, url: str = INGEST_URL, timeout: float = 10.0) -> tuple[bool, str]:
    """(delivered, reason). Delivered also when the server refused rows as invalid (no point retrying)."""
    body = json.dumps({"rows": rows}).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST",
                                 headers={"content-type": "application/json", "x-infra-log-secret": secret})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            res.read(65536)
            return True, f"HTTP {res.status}"
    except urllib.error.HTTPError as e:
        return e.code == 400, f"HTTP {e.code}"
    except (urllib.error.URLError, OSError, TimeoutError) as e:
        return False, type(e).__name__


def log(msg: str) -> None:
    # Our own stdout is never shipped (own service is skipped); never print secrets or rows.
    print(f"logship: {msg}", flush=True)


def main() -> int:
    secret = os.environ.get("INFRA_LOG_SECRET", "")
    stop = {"now": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.update(now=True))
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    if len(secret) < 32:
        log("INFRA_LOG_SECRET is missing or shorter than 32 characters: not shipping (set it in .env and restart)")
        while not stop["now"]:
            time.sleep(5)
        return 0

    project, own_service = own_identity(CONTAINERS_DIR, os.environ.get("HOSTNAME", ""))
    project = os.environ.get("LOG_PROJECT") or project
    if not project:
        log(f"cannot tell which compose project to read (no access to {CONTAINERS_DIR}?): not shipping")
        while not stop["now"]:
            time.sleep(5)
        return 0
    log(f"shipping warnings and errors of project {project!r} to {INGEST_URL}")

    state_path = os.path.join(STATE_DIR, "offsets.json")
    loaded = load_offsets(state_path)
    first_run = loaded is None
    tail = Tail(loaded or {})
    batcher = Batcher()
    containers: list[Container] = []
    known: set[str] = set(tail.offsets)
    last_scan = last_flush = 0.0
    backoff = 0.0
    next_send = 0.0
    failures = 0

    while not stop["now"]:
        now = time.time()
        if now - last_scan >= SCAN_SECONDS:
            containers = discover(CONTAINERS_DIR, project, own_service)
            live = {c.cid for c in containers}
            for cid in list(tail.offsets):
                if cid not in live:
                    del tail.offsets[cid]
            last_scan = now
        for c in containers:
            # Containers present at the very first start: from their end. Later ones: from the start.
            from_start = not first_run and c.cid not in known
            known.add(c.cid)
            for ts, line in tail.read(c, from_start):
                row = classify(c.service, line)
                if row:
                    batcher.add(row, ts)
        first_run = False

        if (now - last_flush >= FLUSH_SECONDS or len(batcher.pending) >= BATCH_ROWS) and now >= next_send:
            last_flush = now
            while batcher.pending or batcher.dropped:
                rows = batcher.take()
                ok, why = send(rows, secret)
                if ok:
                    if failures:
                        log(f"delivering again after {failures} failed attempts")
                    failures, backoff = 0, 0.0
                    continue
                batcher.put_back(rows)
                failures += 1
                backoff = min(max(backoff * 2, 5.0), 300.0)
                next_send = time.time() + backoff
                if failures in (1, 5) or failures % 20 == 0:
                    log(f"sending failed ({why}); {len(batcher.pending)} rows waiting, retry in {int(backoff)} s")
                break
            save_offsets(state_path, tail.offsets)
        time.sleep(1)

    save_offsets(state_path, tail.offsets)
    return 0


if __name__ == "__main__":
    sys.exit(main())
