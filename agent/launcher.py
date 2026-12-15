#!/usr/bin/env python3
"""MoniSys agent launcher.

Wraps the platform agent (src/docs/windows-agent.py / macos-agent.py, bundled as
`monisys_platform_agent`) so it can run as an installed background program:

* reads config from a fixed machine-wide path (or --config / MONISYS_CONFIG)
* validates it and fills per-machine/per-user defaults (device_id, username, watch paths)
* logs to a rotating file (the packaged app has no console)
* allows one instance per user session, restarts the agent loop after crashes

Commands:
  monisys-agent                       run (what the OS autostart does)
  monisys-agent --configure --server-url URL --api-key KEY   write config (admin rights)
  monisys-agent --check               validate config and test the server connection
  monisys-agent --version | --print-config-path
"""
from __future__ import annotations

import argparse
import getpass
import importlib
import importlib.util
import json
import logging
import logging.handlers
import os
import platform
import re
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

LAUNCHER_VERSION = "1.0.0"
INGEST_PATH = "/functions/v1/agent-ingest"
KEY_RE = re.compile(r"^msk_[A-Za-z0-9_-]{20,200}$")
IS_WINDOWS = sys.platform == "win32"
IS_MAC = sys.platform == "darwin"

log = logging.getLogger("monisys")


# ───────────────────────────── paths ─────────────────────────────

def default_config_path() -> Path:
    env = os.environ.get("MONISYS_CONFIG")
    if env:
        return Path(env)
    if IS_WINDOWS:
        return Path(os.environ.get("PROGRAMDATA", r"C:\ProgramData")) / "MoniSys" / "config.json"
    if IS_MAC:
        return Path("/Library/Application Support/MoniSys/config.json")
    return Path("/etc/monisys/config.json")


def user_state_dir() -> Path:
    if IS_WINDOWS:
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        return base / "MoniSys"
    if IS_MAC:
        return Path.home() / "Library" / "Application Support" / "MoniSys"
    return Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state") / "monisys"


def user_log_dir() -> Path:
    if IS_MAC:
        return Path.home() / "Library" / "Logs" / "MoniSys"
    return user_state_dir() / "logs"


# ───────────────────────────── logging ─────────────────────────────

class _StreamToLogger:
    """File-like object so the agent's print() calls land in the log file."""

    def __init__(self, level: int):
        self.level = level
        self._buf = ""

    def write(self, text: str) -> int:
        self._buf += text
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            if line.strip():
                log.log(self.level, line.rstrip())
        return len(text)

    def flush(self) -> None:
        if self._buf.strip():
            log.log(self.level, self._buf.rstrip())
        self._buf = ""

    def isatty(self) -> bool:
        return False


def attach_parent_console() -> None:
    """Windowed Windows builds have no stdout; reuse the calling cmd/PowerShell console."""
    if not IS_WINDOWS or sys.stdout is not None:
        return
    import ctypes  # noqa: PLC0415

    if ctypes.windll.kernel32.AttachConsole(-1):  # ATTACH_PARENT_PROCESS
        sys.stdout = open("CONOUT$", "w", encoding="utf-8", errors="replace")  # noqa: SIM115
        sys.stderr = sys.stdout


def setup_logging(to_console: bool) -> Path:
    log_dir = user_log_dir()
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "agent.log"
    handler = logging.handlers.RotatingFileHandler(log_file, maxBytes=5 * 1024 * 1024, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    if to_console and sys.stderr is not None:
        root.addHandler(logging.StreamHandler(sys.stderr))
    else:
        # Windowed builds have no stdout/stderr (None): print() would crash the agent.
        sys.stdout = _StreamToLogger(logging.INFO)  # type: ignore[assignment]
        sys.stderr = _StreamToLogger(logging.ERROR)  # type: ignore[assignment]
    return log_file


# ───────────────────────────── config ─────────────────────────────

class ConfigError(Exception):
    pass


def normalize_server_url(raw: str) -> str:
    url = (raw or "").strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ConfigError("server_url must be an http(s) URL, e.g. https://api.example.com")
    if parsed.query or parsed.fragment:
        raise ConfigError("server_url must not contain a query string or fragment")
    path = parsed.path.rstrip("/")
    if path in ("", "/"):
        path = INGEST_PATH  # accept the bare API URL
    elif not path.endswith(INGEST_PATH):
        raise ConfigError(f"server_url must be the API URL or end with {INGEST_PATH}")
    return f"{parsed.scheme}://{parsed.netloc}{path}"


def machine_id() -> str:
    """Stable per-machine id (same scheme as the in-app docs: <os>-<12 hex>)."""
    raw = ""
    try:
        if IS_WINDOWS:
            import winreg  # noqa: PLC0415

            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Cryptography",
                                0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as k:
                raw = str(winreg.QueryValueEx(k, "MachineGuid")[0])
        elif IS_MAC:
            out = subprocess.run(["ioreg", "-d2", "-c", "IOPlatformExpertDevice"],
                                 capture_output=True, text=True, timeout=10).stdout
            m = re.search(r'"IOPlatformUUID" = "([0-9A-Fa-f-]+)"', out)
            raw = m.group(1) if m else ""
        else:
            raw = Path("/etc/machine-id").read_text().strip()
    except Exception as e:  # noqa: BLE001 - fall back below, but say why
        log.warning("machine id lookup failed (%s); using MAC-based id", e)
    hexid = re.sub(r"[^0-9a-f]", "", raw.lower()) or f"{uuid.getnode():012x}"
    prefix = "win" if IS_WINDOWS else "mac" if IS_MAC else "linux"
    return f"{prefix}-{hexid[:12]}"


def default_watch_paths() -> list[str]:
    home = Path.home()
    return [str(p) for p in (home / "Documents", home / "Desktop", home / "Downloads") if p.is_dir()]


def expand_path(p: str) -> str:
    return os.path.expandvars(os.path.expanduser(p))


def load_config(path: Path) -> dict:
    if not path.is_file():
        raise ConfigError(f"config not found at {path}. Run: monisys-agent --configure --server-url URL --api-key KEY")
    try:
        cfg = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise ConfigError(f"cannot read {path}: {e}") from e
    if not isinstance(cfg, dict):
        raise ConfigError(f"{path} must contain a JSON object")

    cfg["server_url"] = normalize_server_url(str(cfg.get("server_url", "")))
    key = str(cfg.get("api_key", "")).strip()
    if not KEY_RE.match(key):
        raise ConfigError("api_key must be an agent key starting with msk_ (create one in Admin -> API Docs)")
    cfg["api_key"] = key

    # Per-machine / per-user values are filled at runtime so one config serves every user.
    device_id = str(cfg.get("device_id") or "").strip() or machine_id()
    if not re.match(r"^[^/\\\x00-\x1f]{1,128}$", device_id):
        raise ConfigError("device_id must be 1-128 characters without slashes")
    cfg["device_id"] = device_id
    username = str(cfg.get("username") or "").strip() or getpass.getuser()
    cfg["username"] = username[:256]
    cfg.pop("company_id", None)  # the agent key decides the company

    paths = cfg.get("file_watch_paths")
    if paths is None:
        cfg["file_watch_paths"] = default_watch_paths()
    elif isinstance(paths, list):
        cfg["file_watch_paths"] = [expand_path(str(p)) for p in paths if os.path.isdir(expand_path(str(p)))]
    else:
        raise ConfigError("file_watch_paths must be a list of folders")

    for k in ("screenshot_interval", "heartbeat_interval", "batch_size", "send_interval", "idle_threshold"):
        if k in cfg and (not isinstance(cfg[k], (int, float)) or isinstance(cfg[k], bool) or cfg[k] <= 0):
            raise ConfigError(f"{k} must be a positive number")
    return cfg


def write_runtime_config(cfg: dict) -> Path:
    """The platform agent reads config from a file path: give it a private, normalized copy."""
    state = user_state_dir()
    state.mkdir(parents=True, exist_ok=True)
    if not IS_WINDOWS:
        os.chmod(state, 0o700)
    fd, tmp = tempfile.mkstemp(prefix="runtime-", suffix=".json", dir=state)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)
    target = state / "runtime-config.json"
    os.replace(tmp, target)
    return target


def configure(path: Path, server_url: str, api_key: str) -> None:
    cfg: dict = {}
    if path.is_file():
        try:
            existing = json.loads(path.read_text(encoding="utf-8-sig"))
            cfg = existing if isinstance(existing, dict) else {}
        except (OSError, ValueError):
            cfg = {}
    cfg["server_url"] = normalize_server_url(server_url)
    if not KEY_RE.match(api_key.strip()):
        raise ConfigError("api_key must start with msk_")
    cfg["api_key"] = api_key.strip()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
    if not IS_WINDOWS:
        os.chmod(tmp, 0o644)  # every user's agent must read it
    os.replace(tmp, path)


# ───────────────────────────── single instance ─────────────────────────────

class SingleInstance:
    def __init__(self) -> None:
        self._handle = None
        self._fh = None

    def acquire(self) -> bool:
        if IS_WINDOWS:
            import ctypes  # noqa: PLC0415

            name = f"Local\\MoniSysAgent-{getpass.getuser()}"
            self._handle = ctypes.windll.kernel32.CreateMutexW(None, False, name)
            return ctypes.windll.kernel32.GetLastError() != 183  # ERROR_ALREADY_EXISTS
        import fcntl  # noqa: PLC0415

        lock = user_state_dir() / "agent.lock"
        lock.parent.mkdir(parents=True, exist_ok=True)
        self._fh = open(lock, "w")  # noqa: SIM115 - held for process lifetime
        try:
            fcntl.flock(self._fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except OSError:
            return False


# ───────────────────────────── agent ─────────────────────────────

def load_platform_agent():
    try:
        return importlib.import_module("monisys_platform_agent")  # bundled by the build scripts
    except ModuleNotFoundError:
        pass
    # Running from a source checkout.
    name = "windows-agent.py" if IS_WINDOWS else "macos-agent.py"
    src = Path(__file__).resolve().parent.parent / "src" / "docs" / name
    spec = importlib.util.spec_from_file_location("monisys_platform_agent", src)
    if spec is None or spec.loader is None or not src.is_file():
        raise RuntimeError(f"platform agent module not found (looked for {src})")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def check(cfg: dict) -> int:
    import requests  # noqa: PLC0415

    print(f"config ok: device_id={cfg['device_id']} username={cfg['username']}")
    print(f"server: {cfg['server_url']}")
    if cfg["server_url"].startswith("http://"):
        print("WARNING: plain HTTP - the agent key and screenshots are sent unencrypted")
    body = {"device_id": cfg["device_id"], "username": cfg["username"], "os": platform.platform(),
            "agent_version": f"launcher-{LAUNCHER_VERSION}", "events": []}
    try:
        r = requests.post(cfg["server_url"], json=body, headers={"x-api-key": cfg["api_key"]},
                          timeout=float(cfg.get("request_timeout", 15)))
    except requests.RequestException as e:
        print(f"FAILED: cannot reach server: {e}")
        return 2
    messages = {200: "OK: server accepted the agent key", 401: "FAILED: agent key rejected (401)",
                402: "FAILED: company license is not active (402)",
                403: "FAILED: key does not match company_id (403)",
                409: "FAILED: this device_id is registered to another company (409)"}
    message = messages.get(r.status_code, f"FAILED: HTTP {r.status_code}: {r.text[:200]}")
    if r.status_code == 402:
        try:
            body = r.json()
        except ValueError:
            body = None
        if isinstance(body, dict) and body.get("code") == "device_limit":
            message = f"FAILED: {str(body.get('error') or 'device limit reached')[:300]} (402)"
    print(message)
    return 0 if r.status_code == 200 else 3


def run(cfg: dict) -> int:
    runtime_cfg = write_runtime_config(cfg)
    mod = load_platform_agent()
    backoff = 5
    while True:
        started = time.monotonic()
        try:
            log.info("starting agent %s (launcher %s) device=%s user=%s server=%s",
                     getattr(mod, "AGENT_VERSION", "?"), LAUNCHER_VERSION,
                     cfg["device_id"], cfg["username"], cfg["server_url"])
            mod.MonitoringAgent(str(runtime_cfg)).run()
            log.info("agent stopped")
            return 0
        except KeyboardInterrupt:
            return 0
        except Exception:  # noqa: BLE001 - keep monitoring alive; the error is logged
            log.exception("agent crashed")
        # Reset backoff after a long healthy run; otherwise back off up to 5 minutes.
        backoff = 5 if time.monotonic() - started > 600 else min(backoff * 2, 300)
        log.info("restarting in %ss", backoff)
        time.sleep(backoff)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="monisys-agent", description="MoniSys monitoring agent")
    p.add_argument("--config", type=Path, default=None, help="config file (default: machine-wide path)")
    p.add_argument("--configure", action="store_true", help="write server_url/api_key to the config and exit")
    p.add_argument("--server-url", help="API URL, e.g. https://api.example.com")
    p.add_argument("--api-key", help="agent key (msk_...)")
    p.add_argument("--check", action="store_true", help="validate config and test the connection")
    p.add_argument("--console", action="store_true", help="also log to the console")
    p.add_argument("--print-config-path", action="store_true")
    p.add_argument("--version", action="store_true")
    args = p.parse_args(argv)
    path = args.config or default_config_path()

    if args.version or args.check or args.console or args.configure or args.print_config_path:
        attach_parent_console()

    if args.version:
        print(f"monisys-agent launcher {LAUNCHER_VERSION}")
        return 0
    if args.print_config_path:
        print(path)
        return 0
    if args.configure:
        if not args.server_url or not args.api_key:
            p.error("--configure needs --server-url and --api-key")
        try:
            configure(path, args.server_url, args.api_key)
        except (ConfigError, OSError) as e:
            print(f"error: {e}", file=sys.stderr)
            return 1
        print(f"wrote {path}")
        return 0

    log_file = setup_logging(to_console=args.check or args.console)
    try:
        cfg = load_config(path)
    except ConfigError as e:
        log.error("%s", e)  # also reaches the console in --check/--console mode
        return 1
    if args.check:
        return check(cfg)

    instance = SingleInstance()  # must stay referenced: the lock lives as long as this object
    if not instance.acquire():
        log.info("another agent instance is already running for this user; exiting")
        return 0
    log.info("log file: %s, host: %s", log_file, socket.gethostname())
    return run(cfg)


if __name__ == "__main__":
    sys.exit(main())
