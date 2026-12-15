#!/usr/bin/env python3
"""MoniSys Monitoring Agent for Windows v4.1.0
Full monitoring: heartbeat, app usage, web activity (with browser URL extraction),
screenshots, file changes, USB device detection, session tracking, and rich idle detection.
"""
import json, time, requests, os, platform, io, base64, threading, re, ctypes, shutil
import psutil

try:
    import win32gui
    import win32process
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False

try:
    from PIL import ImageGrab
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

try:
    from watchdog.observers import Observer
    from watchdog.events import FileSystemEventHandler
    HAS_WATCHDOG = True
except ImportError:
    HAS_WATCHDOG = False

try:
    import wmi
    HAS_WMI = True
except ImportError:
    HAS_WMI = False

try:
    import sqlite3
    HAS_SQLITE = True
except ImportError:
    HAS_SQLITE = False

AGENT_VERSION = "4.1.0-win"


# =========================
# FILE WATCHER
# =========================
class FileChangeHandler(FileSystemEventHandler):
    def __init__(self, agent):
        self.agent = agent

    def _is_excluded(self, path):
        import fnmatch
        patterns = self.agent.config.get("exclude_file_patterns", [])
        return any(fnmatch.fnmatch(os.path.basename(path), p) for p in patterns)

    def on_modified(self, event):
        if not event.is_directory and not self._is_excluded(event.src_path):
            self.agent.add_event("file", {
                "action": "modified",
                "path": event.src_path,
                "message": f"Modified {os.path.basename(event.src_path)}"
            })

    def on_created(self, event):
        if not event.is_directory and not self._is_excluded(event.src_path):
            self.agent.add_event("file", {
                "action": "created",
                "path": event.src_path,
                "message": f"Created {os.path.basename(event.src_path)}"
            })

    def on_deleted(self, event):
        if not event.is_directory and not self._is_excluded(event.src_path):
            self.agent.add_event("file", {
                "action": "deleted",
                "path": event.src_path,
                "message": f"Deleted {os.path.basename(event.src_path)}"
            })


# =========================
# USB MONITOR
# =========================
class USBMonitor:
    DEVICE_TYPE_MAP = {
        "disk": "Storage", "mass storage": "Storage",
        "flash": "Storage", "thumb": "Storage",
        "keyboard": "Keyboard", "mouse": "Mouse",
        "pointing": "Mouse", "trackpad": "Mouse",
        "hub": "Hub", "root hub": "Hub",
        "audio": "Audio", "headset": "Audio",
        "speaker": "Audio", "microphone": "Audio",
        "camera": "Camera", "webcam": "Camera",
        "video": "Camera", "imaging": "Camera",
        "printer": "Printer", "print": "Printer",
        "phone": "Mobile", "iphone": "Mobile",
        "android": "Mobile", "ipad": "Mobile",
        "network": "Network", "bluetooth": "Network",
        "wireless": "Network", "wi-fi": "Network",
    }

    def __init__(self, agent):
        self.agent = agent
        self._known_devices = {}
        if HAS_WMI:
            self.wmi_obj = wmi.WMI()
            self._scan_devices(initial=True)

    def _parse_vid_pid(self, device_id_str):
        vid = pid = serial = None
        if not device_id_str:
            return vid, pid, serial
        vid_match = re.search(r'VID[_&]([0-9A-Fa-f]{4})', device_id_str)
        pid_match = re.search(r'PID[_&]([0-9A-Fa-f]{4})', device_id_str)
        if vid_match:
            vid = vid_match.group(1).upper()
        if pid_match:
            pid = pid_match.group(1).upper()
        parts = device_id_str.replace("\\\\", "\\").split("\\")
        if len(parts) >= 3 and parts[-1] not in ("", "&0"):
            serial = parts[-1]
        return vid, pid, serial

    def _classify_device(self, name, service, pnp_class):
        search_str = f"{name} {service} {pnp_class}".lower()
        for keyword, dtype in self.DEVICE_TYPE_MAP.items():
            if keyword in search_str:
                return dtype
        return "Other"

    def _scan_devices(self, initial=False):
        try:
            current = {}
            for dev in self.wmi_obj.Win32_PnPEntity():
                dev_id = dev.DeviceID or ""
                if not dev_id.upper().startswith("USB"):
                    continue
                vid, pid, serial = self._parse_vid_pid(dev_id)
                name = dev.Name or dev.Description or "Unknown USB Device"
                pnp_class = dev.PNPClass or ""
                service = dev.Service or ""
                device_type = self._classify_device(name, service, pnp_class)
                if device_type == "Hub":
                    continue
                current[dev_id] = {
                    "usb_device_name": name,
                    "usb_device_type": device_type,
                    "vendor_id": vid,
                    "product_id": pid,
                    "serial_number": serial,
                }
            if not initial:
                for key, info in current.items():
                    if key not in self._known_devices:
                        self.agent.add_event("usb", {
                            **info,
                            "action": "connected",
                            "message": f"USB connected: {info['usb_device_name']}"
                        })
                for key, info in self._known_devices.items():
                    if key not in current:
                        self.agent.add_event("usb", {
                            **info,
                            "action": "disconnected",
                            "message": f"USB disconnected: {info['usb_device_name']}"
                        })
            self._known_devices = current
        except Exception as e:
            print(f"  USB scan error: {e}")

    def check(self):
        if HAS_WMI:
            self._scan_devices(initial=False)


# =========================
# BROWSER URL EXTRACTOR
# =========================
class BrowserURLExtractor:
    """Extract real URLs from browser history databases (Chrome, Edge, Firefox)."""

    def __init__(self):
        self._last_urls = {}  # browser -> (url, title)
        self._browser_paths = self._discover_browsers()

    def _discover_browsers(self):
        paths = {}
        # Chrome
        chrome = os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\User Data\Default\History")
        if os.path.isfile(chrome):
            paths["chrome"] = chrome
        # Edge
        edge = os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data\Default\History")
        if os.path.isfile(edge):
            paths["edge"] = edge
        # Brave
        brave = os.path.expandvars(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data\Default\History")
        if os.path.isfile(brave):
            paths["brave"] = brave
        # Firefox — find profile
        ff_profiles = os.path.expandvars(r"%APPDATA%\Mozilla\Firefox\Profiles")
        if os.path.isdir(ff_profiles):
            for folder in os.listdir(ff_profiles):
                places = os.path.join(ff_profiles, folder, "places.sqlite")
                if os.path.isfile(places):
                    paths["firefox"] = places
                    break
        return paths

    def get_new_urls(self):
        """Return list of (browser, url, title) for URLs visited since last check."""
        results = []
        if not HAS_SQLITE:
            return results

        for browser, db_path in self._browser_paths.items():
            try:
                # Copy to temp to avoid database lock
                tmp = os.path.join(os.environ.get("TEMP", "/tmp"), f"_monisys_{browser}_hist")
                shutil.copy2(db_path, tmp)

                conn = sqlite3.connect(tmp)
                conn.text_factory = str
                cur = conn.cursor()

                if browser in ("chrome", "edge", "brave"):
                    cur.execute("SELECT url, title FROM urls ORDER BY last_visit_time DESC LIMIT 3")
                elif browser == "firefox":
                    cur.execute("SELECT url, title FROM moz_places ORDER BY last_visit_date DESC LIMIT 3")

                rows = cur.fetchall()
                conn.close()

                for url, title in rows:
                    if not url:
                        continue
                    last = self._last_urls.get(browser)
                    if last and last[0] == url:
                        break  # Already reported
                    self._last_urls[browser] = (url, title or "")
                    results.append((browser, url, title or ""))
                    break  # Only the most recent new URL per browser

            except Exception:
                pass

        return results


# =========================
# IDLE DETECTOR
# =========================
class IdleDetector:
    """Detect idle/active transitions using Windows GetLastInputInfo."""

    def __init__(self, threshold=300):
        self.threshold = threshold
        self.is_idle = False
        self.idle_start = None

    def _get_idle_seconds(self):
        if not HAS_WIN32:
            return 0
        try:
            class LASTINPUTINFO(ctypes.Structure):
                _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]
            lii = LASTINPUTINFO()
            lii.cbSize = ctypes.sizeof(LASTINPUTINFO)
            ctypes.windll.user32.GetLastInputInfo(ctypes.byref(lii))
            tick = ctypes.windll.kernel32.GetTickCount()
            return (tick - lii.dwTime) / 1000.0
        except:
            return 0

    def check(self):
        """Returns event dict on state change, None otherwise."""
        idle_secs = self._get_idle_seconds()

        if not self.is_idle and idle_secs >= self.threshold:
            self.is_idle = True
            self.idle_start = time.time() - idle_secs
            return {
                "action": "idle_start",
                "idle_seconds": int(idle_secs),
                "threshold": self.threshold,
                "message": f"User idle for {int(idle_secs)}s"
            }
        elif self.is_idle and idle_secs < self.threshold:
            duration = int(time.time() - self.idle_start) if self.idle_start else 0
            self.is_idle = False
            self.idle_start = None
            return {
                "action": "idle_end",
                "duration": duration,
                "message": f"User returned after {duration}s idle"
            }
        elif self.is_idle:
            duration = int(time.time() - self.idle_start) if self.idle_start else int(idle_secs)
            return {
                "action": "idle_ongoing",
                "duration": duration,
            }
        return None


# =========================
# SESSION TRACKER
# =========================
class SessionTracker:
    """Track user login/logout based on system logged-in users."""

    def __init__(self, agent):
        self.agent = agent
        self.session_active = False
        self.session_start = None

    def check(self):
        try:
            current_users = {u.name for u in psutil.users()}
            target = self.agent.config.get("username", "")

            if target in current_users and not self.session_active:
                self.session_active = True
                self.session_start = time.time()
                terminal = "console"
                for u in psutil.users():
                    if u.name == target:
                        terminal = u.terminal or "console"
                        break
                self.agent.add_event("session", {
                    "action": "login",
                    "username": target,
                    "terminal": terminal,
                    "message": f"User {target} logged in"
                })

            elif target not in current_users and self.session_active:
                duration = int(time.time() - self.session_start) if self.session_start else 0
                self.session_active = False
                self.session_start = None
                self.agent.add_event("session", {
                    "action": "logout",
                    "username": target,
                    "duration": duration,
                    "message": f"User {target} logged out after {duration}s"
                })
        except Exception:
            pass


# =========================
# STORAGE MONITORING SENSOR (storage-ingest)
# =========================
# Watches the storage targets an admin assigned to this device on the Storage Monitoring page and
# reports health, file events (metadata only, never contents) and connection-test results to the
# storage-ingest edge function. Contract: docs/operations/storage-monitoring.md.
#   * events are `observed`, attribution `reported` (the logged-on user of this agent, which may not
#     be who changed a file on a network share)
#   * NFS mounts -> NOTIFY_UNSUPPORTED (degraded); lost notifications -> NOTIFY_OVERFLOW
import uuid as _uuid
import fnmatch as _fnmatch
import datetime as _dt

try:
    from watchdog.observers import Observer as _StorageObserver
    from watchdog.events import FileSystemEventHandler as _StorageHandlerBase
    _HAS_STORAGE_WATCHDOG = True
except ImportError:
    _StorageObserver = None
    _StorageHandlerBase = object
    _HAS_STORAGE_WATCHDOG = False

_STORAGE_SENSORS = []          # live sensors, for the overflow hooks below
_STORAGE_HOOKS_INSTALLED = False


def _utc_iso(ts=None):
    t = _dt.datetime.fromtimestamp(ts if ts is not None else time.time(), tz=_dt.timezone.utc)
    return t.isoformat(timespec="milliseconds")


def _norm(p):
    return os.path.normcase(os.path.normpath(p))


def _install_storage_overflow_hooks():
    """Best effort: watchdog does not surface dropped notifications, so hook the platform emitters.

    macOS FSEvents: MustScanSubDirs / UserDropped / KernelDropped flags (0x1 | 0x2 | 0x4).
    Windows ReadDirectoryChangesW: an empty read while the watch is live means the kernel buffer
    overflowed (ERROR_NOTIFY_ENUM_DIR returns zero bytes).
    """
    global _STORAGE_HOOKS_INSTALLED
    if _STORAGE_HOOKS_INSTALLED:
        return
    _STORAGE_HOOKS_INSTALLED = True

    def report(path):
        for s in list(_STORAGE_SENSORS):
            try:
                s.on_overflow(path)
            except Exception as e:  # never break the emitter thread
                print(f"[storage] overflow hook error: {e}")

    try:
        from watchdog.observers import fsevents as _fse
        orig_cb = _fse.FSEventsEmitter.events_callback

        def events_callback(self, paths, inodes, flags, ids, *a, **kw):
            try:
                if any(int(f) & 0x7 for f in flags):
                    report(self.watch.path)
            except Exception:
                pass
            return orig_cb(self, paths, inodes, flags, ids, *a, **kw)

        _fse.FSEventsEmitter.events_callback = events_callback
    except Exception:
        pass  # not macOS or a watchdog without this emitter

    try:
        from watchdog.observers import read_directory_changes as _rdc
        orig_read = _rdc.read_events

        def read_events(handle, path, *a, **kw):
            evs = orig_read(handle, path, *a, **kw)
            if not evs:
                report(path)  # sensors ignore paths they are no longer watching (stop/unschedule)
            return evs

        _rdc.read_events = read_events
    except Exception:
        pass  # not Windows


def _mount_fstype(path):
    """Filesystem type of the mount holding `path` (lower case), '' if unknown."""
    try:
        import psutil as _ps
    except ImportError:
        return ""
    try:
        rp = _norm(os.path.realpath(path))
        best_mp, best_fs = "", ""
        for part in _ps.disk_partitions(all=True):
            mp = _norm(part.mountpoint)
            root = mp if mp.endswith(os.sep) else mp + os.sep
            if (rp == mp or rp.startswith(root)) and len(mp) > len(best_mp):
                best_mp, best_fs = mp, (part.fstype or "")
        return best_fs.lower()
    except Exception:
        return ""


class _TargetWatchHandler(_StorageHandlerBase):
    def __init__(self, sensor, target_id):
        self.sensor = sensor
        self.target_id = target_id

    def on_any_event(self, event):
        try:
            self.sensor.on_fs_event(self.target_id, event)
        except Exception as e:
            print(f"[storage] event handling error: {e}")


class StorageSensor:
    """Per-target watches for Storage Monitoring; runs in its own thread."""

    HEARTBEAT_INTERVAL = 60
    CONFIG_INTERVAL = 60
    TEST_POLL_INTERVAL = 15
    FLUSH_INTERVAL = 5
    MAX_BUFFER = 5000
    MAX_BATCH = 500
    MAX_BATCH_BYTES = 800 * 1024
    MODIFY_DEBOUNCE = 2.0
    OP_FOR_EVENT = {"created": "create", "modified": "modify", "deleted": "delete", "moved": "rename"}

    def __init__(self, config, agent_version):
        self.config = config
        self.agent_version = agent_version
        self.url = self._ingest_url(config)
        self.device_id = config["device_id"]
        self.username = str(config.get("username") or "")[:256] or None
        self.timeout = float(config.get("request_timeout", 15))
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._targets = {}       # id -> target dict from the server
        self._watches = {}       # id -> (ObservedWatch, root path)
        self._problems = {}      # id -> {code: (health, message, at)} persistent until re-checked
        self._transient = {}     # id -> {code: (health, message, at)} reported once (overflow)
        self._prev_problems = {}  # id -> problems before the last re-check (keeps first-seen times)
        self._buffer = []
        self._recent_modify = {}
        self._backoff_until = 0.0
        self._observer = None
        self._thread = None

    # ---------- plumbing ----------
    @staticmethod
    def _ingest_url(config):
        explicit = str(config.get("storage_ingest_url") or "").strip()
        if explicit:
            return explicit if explicit.startswith(("https://", "http://")) else None
        base = str(config.get("server_url") or "")
        if base.endswith("/agent-ingest"):
            return base[: -len("agent-ingest")] + "storage-ingest"
        return None

    def enabled(self):
        return bool(self.url) and _HAS_STORAGE_WATCHDOG and self.config.get("monitor_storage", True)

    def _post(self, action, **body):
        """POST one action. Returns (status_code, json_or_None); (0, None) on network error."""
        if time.time() < self._backoff_until:
            return 0, None
        payload = {"action": action, "device_id": self.device_id, "agent_version": self.agent_version}
        payload.update(body)
        try:
            resp = requests.post(self.url, json=payload, timeout=self.timeout,
                                 headers={"x-api-key": self.config["api_key"], "Content-Type": "application/json"})
        except Exception as e:
            print(f"[storage] {action}: network error: {type(e).__name__}")
            return 0, None
        try:
            data = resp.json()
        except ValueError:
            data = None
        if resp.status_code == 429:
            try:
                wait = min(300, max(5, int(resp.headers.get("Retry-After", "30"))))
            except ValueError:
                wait = 30
            self._backoff_until = time.time() + wait
        elif resp.status_code in (401, 402, 403):
            # Not registered yet (agent-ingest registers the device), key revoked or plan lacks the
            # feature: try again later instead of hammering the server.
            self._backoff_until = time.time() + 60
        if resp.status_code != 200:
            err = data.get("error") if isinstance(data, dict) else None
            print(f"[storage] {action}: HTTP {resp.status_code} {str(err or '')[:200]}")
        return resp.status_code, data

    def start(self):
        if not self.enabled():
            return False
        _install_storage_overflow_hooks()
        self._observer = _StorageObserver()
        self._observer.start()
        _STORAGE_SENSORS.append(self)
        self._thread = threading.Thread(target=self._loop, name="storage-sensor", daemon=True)
        self._thread.start()
        return True

    def stop(self):
        self._stop.set()
        if self in _STORAGE_SENSORS:
            _STORAGE_SENSORS.remove(self)
        with self._lock:
            self._watches.clear()
        if self._observer:
            try:
                self._observer.stop()
                self._observer.join(timeout=5)
            except Exception:
                pass
        try:
            self.flush(final=True)
        except Exception as e:
            print(f"[storage] final flush failed: {e}")

    def _loop(self):
        last_cfg = last_hb = last_tests = last_flush = 0.0
        while not self._stop.is_set():
            now = time.time()
            try:
                if now - last_cfg >= self.CONFIG_INTERVAL:
                    last_cfg = now
                    self.pull_config()
                if now - last_hb >= self.HEARTBEAT_INTERVAL:
                    last_hb = now
                    self.heartbeat()
                if now - last_tests >= self.TEST_POLL_INTERVAL:
                    last_tests = now
                    self.run_tests()
                with self._lock:
                    pending = len(self._buffer)
                if pending >= self.MAX_BATCH or (pending and now - last_flush >= self.FLUSH_INTERVAL):
                    last_flush = now
                    self.flush()
            except Exception as e:
                print(f"[storage] loop error: {type(e).__name__}: {e}")
            self._stop.wait(1.0)

    # ---------- problems / health ----------
    def _set_problem(self, tid, code, health, message):
        with self._lock:
            # Keep the first-seen time of a problem that persists across re-checks.
            prev = self._prev_problems.get(tid, {}).get(code) or self._problems.get(tid, {}).get(code)
            at = prev[2] if prev else _utc_iso()
            self._problems.setdefault(tid, {})[code] = (health, message[:500], at)

    def _clear_problems(self, tid):
        with self._lock:
            self._prev_problems[tid] = self._problems.pop(tid, {})

    def on_overflow(self, path):
        np = _norm(path)
        with self._lock:
            hits = [tid for tid, (_w, root) in self._watches.items() if _norm(root) == np]
            for tid in hits:
                self._transient.setdefault(tid, {})["NOTIFY_OVERFLOW"] = (
                    "degraded", "Change notifications overflowed; some events were lost.", _utc_iso())

    # ---------- config / watches ----------
    def pull_config(self):
        status, data = self._post("config")
        if status != 200 or not isinstance(data, dict) or not isinstance(data.get("targets"), list):
            return  # keep the current watches until the server answers
        wanted = {}
        for t in data["targets"]:
            if isinstance(t, dict) and isinstance(t.get("id"), str):
                wanted[t["id"]] = t
        with self._lock:
            current = dict(self._targets)
        for tid in list(current):
            if tid not in wanted:
                self._unwatch(tid)
                with self._lock:
                    self._targets.pop(tid, None)
                    self._problems.pop(tid, None)
                    self._prev_problems.pop(tid, None)
                    self._transient.pop(tid, None)
        for tid, t in wanted.items():
            old = current.get(tid)
            if old is None or old.get("version") != t.get("version"):
                self._unwatch(tid)
                with self._lock:
                    self._targets[tid] = t
                self._watch(tid, t)
            elif tid not in self._watches:
                self._watch(tid, t)  # retry a watch that failed earlier (path came back, mount restored)

    def _unwatch(self, tid):
        with self._lock:
            entry = self._watches.pop(tid, None)
            # Targets on the same root share one watchdog watch; unscheduling drops all its handlers.
            sharing = [o for o, (w, _r) in self._watches.items() if entry and w == entry[0]]
            for o in sharing:
                self._watches.pop(o, None)
        if entry and self._observer:
            try:
                self._observer.unschedule(entry[0])
            except Exception:
                pass
        for o in sharing:
            with self._lock:
                t = self._targets.get(o)
            if t:
                self._watch(o, t)

    def _watch(self, tid, t):
        self._clear_problems(tid)
        if t.get("event_source") != "endpoint_sensor":
            self._set_problem(tid, "SOURCE_UNSUPPORTED", "error",
                              f"This endpoint agent cannot provide {t.get('event_source')}; assign a collector.")
            return
        root = t.get("path")
        if not isinstance(root, str) or not root:
            self._set_problem(tid, "PATH_NOT_FOUND", "error", "No local path or mount point is configured.")
            return
        root = os.path.expandvars(root)
        if not os.path.exists(root):
            code = "MOUNT_UNAVAILABLE" if t.get("target_type") in ("smb", "nfs") else "PATH_NOT_FOUND"
            self._set_problem(tid, code, "error", f"{root} does not exist on this device.")
            return
        if not os.path.isdir(root):
            self._set_problem(tid, "PATH_NOT_FOUND", "error", f"{root} is not a directory.")
            return
        try:
            with os.scandir(root) as it:
                next(it, None)
        except PermissionError:
            self._set_problem(tid, "ACCESS_DENIED", "error", f"No permission to list {root}.")
            return
        except OSError as e:
            self._set_problem(tid, "MOUNT_UNAVAILABLE", "error", f"Cannot read {root}: {e.strerror or type(e).__name__}.")
            return
        fstype = _mount_fstype(root)
        if t.get("target_type") == "nfs" or fstype.startswith("nfs"):
            # The client sees only changes made through this machine; others go unnoticed.
            self._set_problem(tid, "NOTIFY_UNSUPPORTED", "degraded",
                              "NFS mounts do not deliver change notifications for changes made by other clients.")
        try:
            watch = self._observer.schedule(_TargetWatchHandler(self, tid), root, recursive=bool(t.get("recursive", True)))
        except OSError as e:
            code = "WATCH_LIMIT" if getattr(e, "errno", None) in (28, 24) else "MOUNT_UNAVAILABLE"
            self._set_problem(tid, code, "error", f"Could not watch {root}: {e.strerror or type(e).__name__}.")
            return
        except Exception as e:
            self._set_problem(tid, "WATCH_FAILED", "error", f"Could not watch {root}: {type(e).__name__}.")
            return
        with self._lock:
            self._watches[tid] = (watch, root)

    # ---------- filtering ----------
    @staticmethod
    def _rel(root, path):
        try:
            rel = os.path.relpath(path, root)
        except ValueError:
            return None  # other drive
        if rel == os.curdir:
            return ""
        if rel == os.pardir or rel.startswith(os.pardir + os.sep):
            return None
        return rel.replace(os.sep, "/")

    @staticmethod
    def _matches(patterns, rel, base):
        for p in patterns:
            p = str(p).replace("\\", "/")
            if _fnmatch.fnmatch(base, p) or _fnmatch.fnmatch(rel, p) or _fnmatch.fnmatch(rel, p.rstrip("/") + "/*"):
                return True
        return False

    def _wanted(self, t, root, path, is_dir):
        rel = self._rel(root, path)
        if rel is None or rel == "":
            return False
        if not t.get("recursive", True) and "/" in rel:
            return False
        base = rel.rsplit("/", 1)[-1]
        if self._matches(t.get("exclude_patterns") or [], rel, base):
            return False
        include = t.get("include_patterns") or []
        if include and not self._matches(include, rel, base):
            return False
        exts = [str(e).lower() for e in (t.get("file_extensions") or [])]
        if exts:
            if is_dir:
                return False
            ext = os.path.splitext(base)[1].lstrip(".").lower()
            if ext not in exts:
                return False
        return True

    # ---------- events ----------
    def on_fs_event(self, tid, event):
        op = self.OP_FOR_EVENT.get(getattr(event, "event_type", ""))
        if op is None:
            return  # opened/closed and other non-change events
        with self._lock:
            t = self._targets.get(tid)
            entry = self._watches.get(tid)
        if not t or not entry:
            return
        root = entry[1]
        if op not in (t.get("event_categories") or []):
            return
        src = os.fsdecode(event.src_path)
        dest = os.fsdecode(event.dest_path) if op == "rename" and getattr(event, "dest_path", None) else None
        is_dir = bool(event.is_directory)
        if is_dir and op == "modify":
            return  # directory mtime churn from child changes; the child event carries the information
        if not (self._wanted(t, root, src, is_dir) or (dest and self._wanted(t, root, dest, is_dir))):
            return
        now = time.time()
        if op == "modify":
            key = (tid, src)
            with self._lock:
                last = self._recent_modify.get(key, 0.0)
                if now - last < self.MODIFY_DEBOUNCE:
                    return
                self._recent_modify[key] = now
                if len(self._recent_modify) > 10000:
                    cutoff = now - self.MODIFY_DEBOUNCE
                    self._recent_modify = {k: v for k, v in self._recent_modify.items() if v >= cutoff}
        evt = {
            "id": str(_uuid.uuid4()),
            "target_id": tid,
            "occurred_at": _utc_iso(now),
            "event_source": "endpoint_sensor",
            "operation": op,
            "operation_basis": "observed",
            "object_path": src,
            "object_kind": "directory" if is_dir else "file",
            "dest_path": dest,
            "actor": self.username,
            "actor_kind": "user" if self.username else "unknown",
            "attribution": "reported" if self.username else "unknown",
            "result": "success",
            "details": {},
        }
        with self._lock:
            if len(self._buffer) >= self.MAX_BUFFER:
                # Our own queue is full (server unreachable or a burst): the event is lost, say so.
                self._transient.setdefault(tid, {})["NOTIFY_OVERFLOW"] = (
                    "degraded", "Local event buffer full; events were dropped while the server was unreachable.", _utc_iso())
                return
            self._buffer.append(evt)

    def flush(self, final=False):
        with self._lock:
            if not self._buffer:
                return
            batch, size = [], 2
            for e in self._buffer:
                n = len(json.dumps(e)) + 1
                if batch and (len(batch) >= self.MAX_BATCH or size + n > self.MAX_BATCH_BYTES):
                    break
                batch.append(e)
                size += n
            del self._buffer[: len(batch)]
        status, data = self._post("events", events=batch)
        if status == 200:
            rejected = data.get("rejected") if isinstance(data, dict) else None
            if rejected:
                print(f"[storage] {len(rejected)} event(s) rejected, e.g. {str(rejected[0].get('reason'))[:120]}")
            return
        if status == 400:
            print(f"[storage] dropped a batch of {len(batch)} invalid events")
            return
        if final:
            print(f"[storage] {len(batch)} event(s) not delivered at shutdown")
            return
        # Retry later. Event ids make the retry idempotent on the server.
        with self._lock:
            self._buffer[:0] = batch
            overflow = len(self._buffer) - self.MAX_BUFFER
            if overflow > 0:
                lost = self._buffer[-overflow:]
                del self._buffer[-overflow:]
                for tid in {e["target_id"] for e in lost}:
                    self._transient.setdefault(tid, {})["NOTIFY_OVERFLOW"] = (
                        "degraded", "Local event buffer full; events were dropped while the server was unreachable.", _utc_iso())

    # ---------- heartbeat ----------
    def heartbeat(self):
        with self._lock:
            ids = list(self._targets)
        # Re-check failed and live watches: a vanished path or mount must not look healthy.
        for tid in ids:
            with self._lock:
                entry = self._watches.get(tid)
                t = self._targets.get(tid)
            if entry and not os.path.isdir(entry[1]):
                self._unwatch(tid)
                code = "MOUNT_UNAVAILABLE" if t and t.get("target_type") in ("smb", "nfs") else "PATH_NOT_FOUND"
                self._set_problem(tid, code, "error", f"{entry[1]} is no longer available.")
            elif not entry and t:
                self._watch(tid, t)
        statuses = []
        with self._lock:
            transient = self._transient
            self._transient = {}
            for tid in ids:
                probs = dict(self._problems.get(tid, {}))
                probs.update(transient.get(tid, {}))
                errors = [{"code": c, "message": m, "at": at} for c, (_h, m, at) in list(probs.items())[:20]]
                if any(h == "error" for (h, _m, _a) in probs.values()):
                    health = "error"
                elif probs:
                    health = "degraded"
                else:
                    health = "healthy" if tid in self._watches else "unknown"
                statuses.append({"target_id": tid, "health": health, "errors": errors})
        if not statuses:
            return
        status, _data = self._post("heartbeat", statuses=statuses)
        if status != 200:
            with self._lock:  # keep one-shot problems for the next heartbeat
                for tid, probs in transient.items():
                    merged = dict(probs)
                    merged.update(self._transient.get(tid, {}))
                    self._transient[tid] = merged

    # ---------- connection tests ----------
    def run_tests(self):
        status, data = self._post("claim_tests")
        if status != 200 or not isinstance(data, dict):
            return
        for test in data.get("tests") or []:
            if not isinstance(test, dict) or not isinstance(test.get("test_id"), str):
                continue
            checks = self._test_checks(test.get("config") or {})
            verdict = "passed" if all(c["ok"] for c in checks) else "failed"
            self._post("complete_test", test_id=test["test_id"], status=verdict, checks=checks)

    def _test_checks(self, cfg):
        checks = []
        source = cfg.get("event_source")
        if source not in (None, "endpoint_sensor"):
            return [{"name": "Source supported by this agent", "ok": False,
                     "detail": f"This endpoint agent cannot provide {source}; a collector must answer this test."}]
        path = cfg.get("path")
        if not isinstance(path, str) or not path:
            return [{"name": "Path configured", "ok": False, "detail": "No local path or mount point is set."}]
        path = os.path.expandvars(path)
        exists = os.path.isdir(path)
        checks.append({"name": "Path exists", "ok": exists,
                       "detail": f"{path} is a directory on {self.device_id}." if exists
                       else f"{path} does not exist or is not a directory on {self.device_id}."})
        if not exists:
            return checks
        try:
            with os.scandir(path) as it:
                next(it, None)
            checks.append({"name": "List permission", "ok": True, "detail": "The agent can list the directory."})
        except PermissionError:
            checks.append({"name": "List permission", "ok": False, "detail": "Access denied when listing the directory."})
        except OSError as e:
            checks.append({"name": "List permission", "ok": False, "detail": f"Listing failed: {e.strerror or type(e).__name__}."})
        fstype = _mount_fstype(path)
        if cfg.get("target_type") == "nfs" or fstype.startswith("nfs"):
            checks.append({"name": "Change notifications", "ok": False,
                           "detail": "NFS mounts do not report changes made by other clients (NOTIFY_UNSUPPORTED). Use a server audit integration."})
        for c in checks:
            c["detail"] = c["detail"][:500]
        return checks


# =========================
# MAIN AGENT
# =========================
class MonitoringAgent:
    def __init__(self, config_path="config.json"):
        with open(config_path) as f:
            self.config = json.load(f)
        self.events = []
        self._lock = threading.Lock()
        self._last_app = None
        self._last_url = None
        self._last_screenshot = 0
        self._priority_flush = False
        self._last_send_attempt = 0.0

        # Idle detector
        self.idle_detector = IdleDetector(
            threshold=self.config.get("idle_threshold", 300)
        )

        # Session tracker
        self.session_tracker = SessionTracker(self)

        # Browser URL extractor
        self.browser_extractor = BrowserURLExtractor() if HAS_SQLITE else None

        # File watcher
        self._observer = None
        if HAS_WATCHDOG and self.config.get("monitor_files", True):
            self._observer = Observer()
            handler = FileChangeHandler(self)
            for path in self.config.get("file_watch_paths", []):
                expanded = os.path.expandvars(path)
                if os.path.isdir(expanded):
                    self._observer.schedule(handler, expanded, recursive=True)
            self._observer.start()

        # USB monitor
        self.usb_monitor = USBMonitor(self) if self.config.get("monitor_usb", True) else None

        # Storage monitoring (targets assigned on the console's Storage Monitoring page)
        self.storage_sensor = StorageSensor(self.config, AGENT_VERSION)

    def add_event(self, event_type, data):
        with self._lock:
            max_buf = self.config.get("max_events_buffer", 500)
            if len(self.events) >= max_buf:
                self.events.pop(0)
            self.events.append({
                "type": event_type,
                "ts": int(time.time()),
                "data": data
            })
            if event_type == "usb":
                self._priority_flush = True

    def get_active_app(self):
        if not HAS_WIN32:
            return None
        try:
            hwnd = win32gui.GetForegroundWindow()
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
            return psutil.Process(pid).name().replace(".exe", "")
        except:
            return None

    def collect_heartbeat(self):
        cpu = psutil.cpu_percent(interval=0)
        mem = psutil.virtual_memory().percent
        self.add_event("heartbeat", {
            "status": "active",
            "os": platform.platform(),
            "cpu_percent": cpu,
            "memory_percent": mem,
            "boot_time": int(psutil.boot_time()),
            "message": f"Heartbeat - CPU {cpu}% MEM {mem}%"
        })

    def collect_app_usage(self):
        app = self.get_active_app()
        if not app:
            return
        exclude = self.config.get("exclude_apps", [])
        if app in exclude:
            return
        if app != self._last_app:
            self.add_event("app_usage", {
                "app_name": app,
                "message": f"Active: {app}"
            })
            self._last_app = app

    def collect_web_activity(self):
        """Collect browser URLs via history DB extraction + window title fallback."""
        # Method 1: Direct browser history extraction (accurate URLs)
        if self.browser_extractor:
            for browser, url, title in self.browser_extractor.get_new_urls():
                self.add_event("web_activity", {
                    "url": url,
                    "title": title,
                    "browser": browser,
                    "message": f"Visited: {url[:80]}"
                })

        # Method 2: Window title fallback for active browser
        if HAS_WIN32:
            try:
                hwnd = win32gui.GetForegroundWindow()
                title = win32gui.GetWindowText(hwnd)
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                proc = psutil.Process(pid)
                name = proc.name().lower()
                browsers = ["chrome", "msedge", "firefox", "brave", "opera"]
                if any(b in name for b in browsers):
                    if title and title != self._last_url and len(title) > 3:
                        self.add_event("web_activity", {
                            "title": title,
                            "message": f"Browsing: {title[:80]}"
                        })
                        self._last_url = title
            except:
                pass

    def collect_idle(self):
        """Check idle state and emit events on transitions."""
        result = self.idle_detector.check()
        if result:
            action = result.get("action", "")
            # Only emit idle_start and idle_end (skip ongoing to reduce noise)
            if action in ("idle_start", "idle_end"):
                self.add_event("idle", result)

    def collect_session(self):
        """Check for login/logout session changes."""
        self.session_tracker.check()

    def collect_screenshot(self):
        if not HAS_PIL or not self.config.get("monitor_screenshots", True):
            return
        now = time.time()
        interval = self.config.get("screenshot_interval", 300)
        if now - self._last_screenshot < interval:
            return
        try:
            img = ImageGrab.grab()
            if img.mode == "RGBA":
                img = img.convert("RGB")
            buf = io.BytesIO()
            quality = self.config.get("screenshot_quality", 60)
            img.save(buf, format="JPEG", quality=quality)
            b64 = base64.b64encode(buf.getvalue()).decode()
            self.add_event("screenshot", {
                "image_base64": b64,
                "message": "Screenshot captured"
            })
            self._last_screenshot = now
        except Exception as e:
            print(f"  Screenshot error: {e}")

    def send_events(self):
        with self._lock:
            if not self.events:
                return False
            batch = self.events[:]
            self.events = []

        payload = {
            "device_id": self.config["device_id"],
            "username": self.config["username"],
            "company_id": self.config.get("company_id"),
            "os": platform.platform(),
            "agent_version": AGENT_VERSION,
            "events": batch
        }

        attempts = self.config.get("retry_attempts", 3)
        for i in range(attempts):
            try:
                resp = requests.post(
                    self.config["server_url"],
                    json=payload,
                    headers={
                        "x-api-key": self.config["api_key"],
                        "Content-Type": "application/json"
                    },
                    timeout=self.config.get("request_timeout", 15)
                )
                if resp.status_code == 200:
                    print(f"[OK] Sent {len(batch)} events")
                    return True
                else:
                    print(f"[ERR] {resp.status_code}: {resp.text}")
            except Exception as e:
                print(f"[Retry {i+1}] {e}")
            time.sleep(self.config.get("retry_delay", 5))

        with self._lock:
            self.events = batch + self.events
        return False

    def should_send_events(self, now):
        with self._lock:
            if not self.events:
                return False
            if self._priority_flush:
                return True
            if len(self.events) >= self.config.get("batch_size", 10):
                return True
            return (now - self._last_send_attempt) >= self.config.get("send_interval", 5)

    def run(self):
        print(f"MoniSys Monitoring Agent v{AGENT_VERSION}")
        print(f"  Device:     {self.config['device_id']}")
        print(f"  User:       {self.config['username']}")
        print(f"  Server:     {self.config['server_url']}")
        print(f"  USB:        {'ON' if self.usb_monitor else 'OFF'}")
        print(f"  Files:      {'ON' if self._observer else 'OFF'}")
        print(f"  Browser:    {'ON' if self.browser_extractor else 'OFF'}")
        print(f"  Idle:       {self.config.get('idle_threshold', 300)}s threshold")
        print(f"  Sessions:   ON")

        if self.storage_sensor.start():
            print(f"  Storage:    ON ({self.storage_sensor.url})")
        else:
            print("  Storage:    OFF")
        print()

        usb_interval = max(1, int(self.config.get("usb_check_interval", 2)))
        hb_interval = max(1, int(self.config.get("heartbeat_interval", 60)))
        idle_interval = max(5, int(self.config.get("idle_check_interval", 15)))
        session_interval = max(10, int(self.config.get("session_check_interval", 30)))
        loop_sleep = min(1.0, float(self.config.get("poll_interval", 1)))

        last_hb = 0.0
        last_usb = 0.0
        last_idle = 0.0
        last_session = 0.0

        try:
            while True:
                now = time.time()

                if now - last_hb >= hb_interval:
                    self.collect_heartbeat()
                    last_hb = now

                self.collect_app_usage()
                self.collect_web_activity()
                self.collect_screenshot()

                if now - last_idle >= idle_interval:
                    self.collect_idle()
                    last_idle = now

                if now - last_session >= session_interval:
                    self.collect_session()
                    last_session = now

                if self.usb_monitor and now - last_usb >= usb_interval:
                    self.usb_monitor.check()
                    last_usb = now

                if self.should_send_events(now):
                    self._last_send_attempt = now
                    if self.send_events():
                        with self._lock:
                            self._priority_flush = False

                time.sleep(loop_sleep)
        except KeyboardInterrupt:
            print("Agent stopped.")
        finally:
            self.storage_sensor.stop()
            if self._observer:
                self._observer.stop()
                self._observer.join()


if __name__ == "__main__":
    agent = MonitoringAgent()
    agent.run()
