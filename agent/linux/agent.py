#!/usr/bin/env python3
"""Full Monitoring Agent for Linux — v4.5.0
Monitors: app usage, file changes, screenshots, USB devices, web activity,
          session tracking, lock/unlock detection, browser URL tracking, rich idle detection

Linux notes (differences from the macOS/Windows agents):
- Idle time uses `xprintidle` (X11) with a `loginctl` (systemd-logind) fallback.
- Session/lock state uses `loginctl show-session` (systemd-logind), not OS-specific APIs.
- USB device enumeration reads /sys/bus/usb/devices directly (no extra dependency).
- USB volume ejection uses `udisksctl` (falls back to `umount`).
- There is no cross-browser "active tab" API on Linux equivalent to macOS AppleScript,
  so real-time browser URL/title tracking is not available. Web activity and search
  queries are instead captured by periodically reading each browser's local history
  database (Chrome/Chromium/Brave/Edge/Firefox), same as the "Method 2" fallback the
  macOS/Windows agents also use.
- Active-window/app detection uses `xdotool` (preferred) or `xprop`, both optional
  system packages. Without them, or without a running X11 session, app-usage and
  screenshot capture degrade gracefully (same behavior as the other agents when a
  platform API is unavailable).
"""
import json, time, requests, subprocess, os, platform, io, base64, threading, re, fnmatch, socket, shutil

try:
    import psutil
    HAS_PSUTIL = True
except ImportError:
    HAS_PSUTIL = False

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

AGENT_VERSION = "4.5.0-linux"
# Paths that generate noisy filesystem events (system, caches, browser profiles, indexing)
NOISY_SYSTEM_PATHS = {
    "/proc/", "/sys/", "/.cache/", "/.local/share/trash/", "/.gvfs/",
    "/tmp/", "/.git/", "/node_modules/",
    "/.config/google-chrome/", "/.config/chromium/", "/.config/microsoft-edge/",
    "/.config/brave-software/", "/.mozilla/firefox/", "/__pycache__/",
    "/.vscode/", "/.idea/", "/.npm/", "/.cargo/registry/",
}

# File basenames that are always noise
NOISY_BASENAMES = {
    ".directory", ".xsession-errors", ".lock",
}

# Extensions that are never meaningful user modifications
NOISY_EXTENSIONS = {
    ".tmp", ".temp", ".log", ".lock", ".swp", ".swo",
    ".part", ".partial", ".crdownload",
}

# Minimum seconds between repeated 'modified' events for the same file
MODIFIED_COOLDOWN_SECONDS = 3

_active_session_cache = {"ts": 0, "id": None}


def get_active_session_id():
    """Find the active local (non-remote) systemd-logind session id, e.g. for
    idle/lock queries via `loginctl show-session`. Cached briefly since this
    shells out and doesn't change often."""
    now = time.time()
    if now - _active_session_cache["ts"] < 10:
        return _active_session_cache["id"]
    session_id = None
    try:
        result = subprocess.run(
            ["loginctl", "list-sessions", "--no-legend"],
            capture_output=True, text=True, timeout=5
        )
        for line in result.stdout.splitlines():
            parts = line.split()
            if not parts:
                continue
            sid = parts[0]
            info = subprocess.run(
                ["loginctl", "show-session", sid, "-p", "Active", "-p", "Remote", "-p", "Type"],
                capture_output=True, text=True, timeout=5
            )
            props = dict(l.split("=", 1) for l in info.stdout.splitlines() if "=" in l)
            if props.get("Active") == "yes" and props.get("Remote") == "no":
                session_id = sid
                break
    except Exception:
        pass
    _active_session_cache["ts"] = now
    _active_session_cache["id"] = session_id
    return session_id


# ═══════════════════════════
# FILE WATCHER
# ═══════════════════════════
class FileChangeHandler(FileSystemEventHandler):
    """Watches file system changes in configured paths."""
    def __init__(self, agent):
        self.agent = agent
        self._modified_debounce = {}  # path -> (mtime, size) to suppress duplicate modified events
        self._modified_times = {}    # path -> last_event_time for cooldown

    def _is_excluded(self, path):
        patterns = self.agent.config.get("exclude_file_patterns", [])
        basename = os.path.basename(path)
        return any(fnmatch.fnmatch(basename, p) for p in patterns)

    def _is_noisy_path(self, path):
        lp = path.lower()
        if any(frag in lp for frag in NOISY_SYSTEM_PATHS):
            return True
        basename = os.path.basename(lp)
        if basename in NOISY_BASENAMES:
            return True
        ext = os.path.splitext(basename)[1]
        if ext in NOISY_EXTENSIONS:
            return True
        if basename.startswith("~$") or basename.startswith(".~"):
            return True
        return False

    def _is_from_usb(self, path):
        """Check if the source of a file creation could be a USB volume."""
        # If USB volumes are mounted and this file was just created in a watched (non-USB) path,
        # it might be a copy FROM USB. We check recent USB file reads heuristically.
        return False  # Handled via separate USB volume watcher events

    def _get_file_size(self, path):
        try:
            return os.path.getsize(path)
        except Exception:
            return 0

    def on_modified(self, event):
        if event.is_directory or self._is_excluded(event.src_path) or self._is_noisy_path(event.src_path):
            return
        key = os.path.normcase(os.path.abspath(event.src_path))
        now = time.time()
        # Time-based cooldown — suppress rapid-fire events for the same file
        last_time = self._modified_times.get(key, 0)
        if now - last_time < MODIFIED_COOLDOWN_SECONDS:
            return
        # Debounce: only emit if size or mtime actually changed
        try:
            st = os.stat(event.src_path)
            prev = self._modified_debounce.get(key)
            current = (int(st.st_mtime), st.st_size)
            if prev and prev == current:
                return  # No real change — skip
            self._modified_debounce[key] = current
            if len(self._modified_debounce) > 5000:
                self._modified_debounce = dict(list(self._modified_debounce.items())[-2000:])
        except Exception:
            pass
        self._modified_times[key] = now
        self.agent.add_event("file", {
            "action": "modified",
            "path": event.src_path,
            "file_name": os.path.basename(event.src_path),
            "file_size": self._get_file_size(event.src_path),
            "kind": "file",
            "message": f"Modified {os.path.basename(event.src_path)}"
        })

    # Known browser process names for download detection
    BROWSER_PROCESSES = {
        "safari", "google chrome", "chrome", "firefox", "brave browser",
        "brave", "microsoft edge", "msedge", "arc", "opera", "vivaldi",
        "chromium", "google chrome helper", "com.apple.webkit",
        "webkit", "nightly", "librewolf", "waterfox",
    }

    def _is_browser_download(self, path):
        """Check if a browser process has an open handle on this file, via lsof."""
        try:
            result = subprocess.run(
                ["lsof", path], capture_output=True, text=True, timeout=3
            )
            if result.returncode == 0 and result.stdout.strip():
                for line in result.stdout.strip().splitlines()[1:]:
                    proc_name = line.split()[0].lower()
                    if any(b in proc_name for b in self.BROWSER_PROCESSES):
                        return proc_name
        except Exception:
            pass
        # Fallback: check with psutil if available
        if HAS_PSUTIL:
            try:
                for proc in psutil.process_iter(["name", "open_files"]):
                    try:
                        pname = (proc.info.get("name") or "").lower()
                        if any(b in pname for b in self.BROWSER_PROCESSES):
                            open_files = proc.info.get("open_files") or []
                            for f in open_files:
                                if f.path == path:
                                    return pname
                    except (psutil.AccessDenied, psutil.NoSuchProcess):
                        continue
            except Exception:
                pass
        return None

    # Temp file patterns used by apps during Save / Save As
    TEMP_FILE_PATTERNS = {".tmp", "~$", ".~"}

    def _is_temp_file(self, path):
        """Check if a file looks like an application temp/scratch file."""
        basename = os.path.basename(path).lower()
        ext = os.path.splitext(basename)[1]
        return ext in self.TEMP_FILE_PATTERNS or basename.startswith("~$") or basename.startswith(".~")

    def on_created(self, event):
        if self._is_excluded(event.src_path):
            return
        if self._is_noisy_path(event.src_path):
            return
        # Skip temp files — the real file will appear via on_moved rename
        if not event.is_directory and self._is_temp_file(event.src_path):
            return
        # Skip browser temp download files
        if not event.is_directory:
            ext = os.path.splitext(event.src_path)[1].lower()
            if ext in self.BROWSER_TEMP_EXTENSIONS:
                return

        item_name = os.path.basename(event.src_path) or event.src_path
        if event.is_directory:
            self.agent.add_event("file", {
                "action": "created",
                "path": event.src_path,
                "file_name": item_name,
                "file_size": 0,
                "kind": "folder",
                "message": f"Created folder {item_name}"
            })
            return

        # Check if any USB storage device is connected — if so, this could be a copy FROM USB
        usb_storage_name = None
        if hasattr(self.agent, '_known_usb_devices'):
            for info in self.agent._known_usb_devices.values():
                if info.get("usb_device_type") == "Storage":
                    usb_storage_name = info.get("usb_device_name", "USB Drive")
                    break

        if usb_storage_name and hasattr(self.agent, '_usb_watchers') and self.agent._usb_watchers:
            size = self._get_file_size(event.src_path)
            self.agent.add_event("file", {
                "action": "usb_copy_from",
                "path": event.src_path,
                "file_name": item_name,
                "usb_device_name": usb_storage_name,
                "file_size": size,
                "kind": "file",
                "message": f"Possible copy from USB ({usb_storage_name}): {item_name}"
            })
            return

        size = self._get_file_size(event.src_path)
        # Only check for browser download if inside a Downloads folder
        if self._is_downloads_folder(event.src_path):
            browser = self._is_browser_download(event.src_path)
            if browser:
                self.agent.add_event("file", {
                    "action": "downloaded",
                    "path": event.src_path,
                    "file_name": item_name,
                    "file_size": size,
                    "source": "browser",
                    "browser_name": browser,
                    "kind": "file",
                    "message": f"Downloaded via {browser}: {item_name}"
                })
                return

        self.agent.add_event("file", {
            "action": "created",
            "path": event.src_path,
            "file_name": item_name,
            "file_size": size,
            "kind": "file",
            "message": f"Created {item_name}"
        })

    # Temp file extensions used by browsers during downloads
    BROWSER_TEMP_EXTENSIONS = {
        ".crdownload", ".part", ".partial", ".tmp", ".download",
        ".unconfirmed", ".opdownload",
    }

    def _is_downloads_folder(self, path):
        parent = os.path.dirname(path).rstrip(os.sep).lower()
        return parent.endswith("/downloads") or parent.endswith("/download")

    def on_moved(self, event):
        """Handle file/folder renames — also detects completed browser downloads and temp->final saves."""
        src = event.src_path
        dst = event.dest_path
        if self._is_excluded(dst) or self._is_noisy_path(dst):
            return
        if event.is_directory:
            self.agent.add_event("file", {
                "action": "renamed", "path": dst, "old_path": src,
                "file_name": os.path.basename(dst), "old_name": os.path.basename(src),
                "kind": "folder",
                "message": f"Renamed folder {os.path.basename(src)} to {os.path.basename(dst)}"
            })
            return
        src_ext = os.path.splitext(src)[1].lower()
        size = self._get_file_size(dst)
        if src_ext in self.BROWSER_TEMP_EXTENSIONS:
            browser = self._is_browser_download(dst)
            if not browser:
                ext_browser_map = {".crdownload": "chrome", ".part": "firefox", ".opdownload": "opera"}
                browser = ext_browser_map.get(src_ext, "browser")
            self.agent.add_event("file", {
                "action": "downloaded", "path": dst,
                "file_name": os.path.basename(dst), "file_size": size,
                "source": "browser", "browser_name": browser,
                "kind": "file",
                "message": f"Downloaded via {browser}: {os.path.basename(dst)}"
            })
        elif self._is_temp_file(src) and not self._is_temp_file(dst):
            # App Save/Save As: temp file renamed to real file → treat as "created"
            self.agent.add_event("file", {
                "action": "created", "path": dst,
                "file_name": os.path.basename(dst), "file_size": size,
                "kind": "file",
                "message": f"Created {os.path.basename(dst)}"
            })
        elif self._is_downloads_folder(dst) and not self._is_downloads_folder(src):
            browser = self._is_browser_download(dst)
            if browser:
                self.agent.add_event("file", {
                    "action": "downloaded", "path": dst,
                    "file_name": os.path.basename(dst), "file_size": size,
                    "source": "browser", "browser_name": browser,
                    "kind": "file",
                    "message": f"Downloaded via {browser}: {os.path.basename(dst)}"
                })
            else:
                self.agent.add_event("file", {
                    "action": "renamed", "path": dst, "old_path": src,
                    "file_name": os.path.basename(dst), "old_name": os.path.basename(src),
                    "file_size": size, "kind": "file",
                    "message": f"Renamed {os.path.basename(src)} to {os.path.basename(dst)}"
                })
        else:
            self.agent.add_event("file", {
                "action": "renamed", "path": dst, "old_path": src,
                "file_name": os.path.basename(dst), "old_name": os.path.basename(src),
                "file_size": size, "kind": "file",
                "message": f"Renamed {os.path.basename(src)} to {os.path.basename(dst)}"
            })

    def on_deleted(self, event):
        if self._is_excluded(event.src_path) or self._is_noisy_path(event.src_path):
            return
        item_name = os.path.basename(event.src_path) or event.src_path
        kind = "folder" if event.is_directory else "file"
        self.agent.add_event("file", {
            "action": "deleted",
            "path": event.src_path,
            "file_name": item_name,
            "kind": kind,
            "message": f"Deleted {kind} {item_name}"
        })


# ═══════════════════════════
# USB FILE TRANSFER HANDLER
# ═══════════════════════════
class USBFileTransferHandler(FileSystemEventHandler):
    """Watches file system changes on USB volumes to detect file transfers."""
    def __init__(self, agent, mount_point, usb_device_name):
        self.agent = agent
        self.mount_point = mount_point
        self.usb_device_name = usb_device_name

    def _is_excluded(self, path):
        patterns = self.agent.config.get("exclude_file_patterns", [])
        basename = os.path.basename(path)
        return any(fnmatch.fnmatch(basename, p) for p in patterns)

    def _get_file_size(self, path):
        try:
            return os.path.getsize(path)
        except Exception:
            return 0

    def on_created(self, event):
        """File created on USB = copy TO USB."""
        if not event.is_directory and not self._is_excluded(event.src_path):
            size = self._get_file_size(event.src_path)
            self.agent.add_event("file", {
                "action": "usb_copy_to",
                "path": event.src_path,
                "file_name": os.path.basename(event.src_path),
                "usb_device_name": self.usb_device_name,
                "usb_mount_point": self.mount_point,
                "file_size": size,
                "kind": "file",
                "message": f"Copied to USB ({self.usb_device_name}): {os.path.basename(event.src_path)}"
            })

    def on_deleted(self, event):
        """File deleted from USB."""
        if not event.is_directory and not self._is_excluded(event.src_path):
            self.agent.add_event("file", {
                "action": "usb_deleted",
                "path": event.src_path,
                "file_name": os.path.basename(event.src_path),
                "usb_device_name": self.usb_device_name,
                "usb_mount_point": self.mount_point,
                "kind": "file",
                "message": f"Deleted from USB ({self.usb_device_name}): {os.path.basename(event.src_path)}"
            })

    def on_modified(self, event):
        """File modified on USB — could indicate copy/overwrite."""
        # Ignore metadata-only modifications on USB — on_created captures actual copies
        pass


# ═══════════════════════════
# IDLE DETECTOR
# ═══════════════════════════
class IdleDetector:
    """Rich idle detection using X11 (xprintidle) with a systemd-logind fallback."""

    def __init__(self, threshold=300):
        self.threshold = threshold
        self._is_idle = False
        self._idle_start = None

    def get_idle_seconds(self):
        """Get system idle time in seconds."""
        # Preferred: xprintidle (X11), reports milliseconds since last input.
        try:
            result = subprocess.run(
                ["xprintidle"],
                capture_output=True, text=True, timeout=5
            )
            out = result.stdout.strip()
            if result.returncode == 0 and out.isdigit():
                return int(out) // 1000
        except Exception:
            pass
        # Fallback: systemd-logind's IdleSinceHint on the active local session.
        try:
            session_id = get_active_session_id()
            if session_id:
                result = subprocess.run(
                    ["loginctl", "show-session", session_id, "-p", "IdleHint", "-p", "IdleSinceHint"],
                    capture_output=True, text=True, timeout=5
                )
                props = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
                if props.get("IdleHint") == "yes":
                    since_usec = int(props.get("IdleSinceHint") or 0)
                    if since_usec:
                        return max(0, int(time.time() - since_usec / 1_000_000))
        except Exception:
            pass
        return 0

    def check(self):
        """Returns (state_changed, is_idle, idle_seconds)."""
        idle_secs = self.get_idle_seconds()
        currently_idle = idle_secs >= self.threshold

        if currently_idle and not self._is_idle:
            self._is_idle = True
            self._idle_start = time.time()
            return True, True, idle_secs
        elif not currently_idle and self._is_idle:
            self._is_idle = False
            duration = int(time.time() - self._idle_start) if self._idle_start else 0
            self._idle_start = None
            return True, False, duration
        return False, self._is_idle, idle_secs


# ═══════════════════════════
# SESSION TRACKER
# ═══════════════════════════
class SessionTracker:
    """Tracks OS login/logout sessions using 'last' command and console user."""

    def __init__(self, agent):
        self.agent = agent
        self._session_active = True
        self._session_start = time.time()
        self._last_activity = time.time()

    def get_console_user(self):
        """Get the user of the active local (non-remote) graphical/tty session via loginctl."""
        try:
            session_id = get_active_session_id()
            if not session_id:
                return None
            result = subprocess.run(
                ["loginctl", "show-session", session_id, "-p", "Name"],
                capture_output=True, text=True, timeout=5
            )
            for line in result.stdout.splitlines():
                if line.startswith("Name="):
                    user = line.split("=", 1)[1].strip()
                    return user if user and user != "root" else None
        except Exception:
            pass
        return None

    def update_activity(self):
        """Call on each loop to keep last_activity fresh."""
        self._last_activity = time.time()

    def check_session(self):
        """Check if the user is still logged in at the console."""
        user = self.get_console_user()
        now = time.time()

        if user and not self._session_active:
            # Session started
            self._session_active = True
            self._session_start = now
            self._last_activity = now
            self.agent.add_event("session", {
                "action": "login",
                "username": user,
                "message": f"Session started for {user}"
            })
        elif not user and self._session_active:
            # Session ended
            self._session_active = False
            duration = int(now - self._session_start) if self._session_start else 0
            self.agent.add_event("session", {
                "action": "logout",
                "duration_seconds": duration,
                "message": f"Session ended (duration {duration}s)"
            })

    def get_session_info(self):
        """Return current session metadata for heartbeat enrichment."""
        return {
            "session_active": self._session_active,
            "session_start": int(self._session_start) if self._session_start else None,
            "last_activity": int(self._last_activity),
        }


# ═══════════════════════════
# LOCK/UNLOCK DETECTOR
# ═══════════════════════════
class LockDetector:
    """Detect screen lock/unlock transitions for accurate attendance tracking."""

    def __init__(self, agent):
        self.agent = agent
        self._was_locked = False
        self._lock_start = None

    def check(self):
        """Check lock state and emit events on transitions."""
        is_locked = self.agent._is_screen_locked()

        if is_locked and not self._was_locked:
            self._was_locked = True
            self._lock_start = time.time()
            self.agent.add_event("lock", {
                "action": "locked",
                "message": "Screen locked"
            })
        elif not is_locked and self._was_locked:
            duration = int(time.time() - self._lock_start) if self._lock_start else 0
            self._was_locked = False
            self._lock_start = None
            self.agent.add_event("unlock", {
                "action": "unlocked",
                "lock_duration": duration,
                "message": f"Screen unlocked after {duration}s"
            })


# ═══════════════════════════
# MAIN AGENT
# ═══════════════════════════
class MonitoringAgent:
    def __init__(self, config_path="config.json"):
        # utf-8-sig transparently strips a UTF-8 BOM if present and behaves
        # identically to plain utf-8 otherwise — cheap insurance against a
        # config.json saved by an editor/tool that adds a BOM.
        with open(config_path, encoding="utf-8-sig") as f:
            self.config = json.load(f)

        # Resolve username at runtime — don't trust shell variables in config
        self.config["username"] = self._resolve_username(self.config.get("username"))

        self.events = []
        self._lock = threading.Lock()
        self._last_app = None
        self._last_url = None
        self._last_title = None
        self._last_screenshot = 0
        self._last_search_query = {}  # browser -> last query
        self._known_usb_devices = {}
        self._usb_watchers = {}  # mount_point -> Observer

        # USB blocklist enforcement
        self._usb_blocklist = []  # fetched from server
        self._last_blocklist_fetch = 0
        self._blocklist_fetch_interval = self.config.get("blocklist_fetch_interval", 60)

        # Storage Monitoring: server-assigned shares this device should watch,
        # reconciled against the local file watcher at runtime (see
        # fetch_monitored_shares) — no config.json edit or restart needed to
        # add/remove/reassign a share from the admin UI.
        self._monitored_shares = {}  # expanded local path -> {"watch", "id", "name", "scan_interval"}
        self._share_status = {}  # share_id -> {"status": "watching"|"error", "error": str|None}
        self._last_share_fetch = 0
        self._share_fetch_interval = self.config.get("share_fetch_interval", 120)
        # Baseline re-scan fallback (opt-in per share via scan_interval_seconds):
        # a full directory diff that catches anything real-time watching missed
        # (a transient watch-limit hit, an inotify queue overflow, the agent
        # being down when the change happened). Off unless a share sets it.
        self._share_baselines = {}  # share_id -> {path: (is_dir, mtime, size)}
        self._share_scan_times = {}  # share_id -> last scan unix time
        self._recent_file_event_paths = {}  # path -> unix time last reported by add_event

        # Idle detector
        idle_threshold = self.config.get("idle_threshold", 300)
        self._idle = IdleDetector(threshold=idle_threshold)

        # Session tracker
        self._session = SessionTracker(self)
        self._lock_detector = LockDetector(self)

        # File watcher
        self._observer = None
        self._file_handler = None
        if HAS_WATCHDOG and self.config.get("monitor_files", True):
            self._observer = Observer()
            self._file_handler = FileChangeHandler(self)
            # Collect configured paths + auto-include common folders
            watch_paths = list(self.config.get("file_watch_paths", []))
            auto_paths = [
                os.path.join(os.path.expanduser("~"), "Downloads"),
                os.path.join(os.path.expanduser("~"), "Desktop"),
                os.path.join(os.path.expanduser("~"), "Documents"),
            ]
            for ap in auto_paths:
                if ap not in watch_paths and os.path.isdir(ap):
                    watch_paths.append(ap)
            # Scheduling + starting recursive watches happens on a background thread:
            # watchdog's inotify backend walks the whole directory tree synchronously
            # inside Observer.start(), and a slow/unresponsive path (a laggy network
            # mount in file_watch_paths, e.g. CIFS/NFS) can block that call for a very
            # long time — which would otherwise hang __init__ before the agent ever
            # gets to run() and starts sending heartbeats/events at all.
            def _start_file_watcher(paths):
                watched = set()
                for path in paths:
                    expanded = os.path.abspath(os.path.expanduser(os.path.expandvars(path)))
                    if expanded in watched:
                        continue
                    if os.path.isdir(expanded):
                        try:
                            self._observer.schedule(self._file_handler, expanded, recursive=True)
                            watched.add(expanded)
                            print(f"  Watching: {expanded}")
                        except Exception as e:
                            print(f"  Failed to watch {expanded}: {e}")
                try:
                    self._observer.start()
                except Exception as e:
                    print(f"  File observer failed to start: {e}")

            threading.Thread(target=_start_file_watcher, args=(watch_paths,), daemon=True).start()

        # Initialize USB baseline (never-fail)
        try:
            self._known_usb_devices = self._dedup_by_physical_device(self._scan_usb_devices())
            print(f"  USB baseline: {len(self._known_usb_devices)} device(s)")
        except Exception as e:
            print(f"  USB baseline warning: {e}")
            self._known_usb_devices = {}

    @staticmethod
    def _resolve_username(configured_value):
        """Resolve the actual logged-in session user, ignoring shell variable literals."""
        # If the config contains an unevaluated shell expression, resolve it properly
        if not configured_value or "$(" in str(configured_value) or configured_value in ("root", ""):
            try:
                # Best method: the active local session's user via systemd-logind
                # (works even when the agent itself runs as root, e.g. via a system service).
                session_id = get_active_session_id()
                if session_id:
                    result = subprocess.run(
                        ["loginctl", "show-session", session_id, "-p", "Name"],
                        capture_output=True, text=True, timeout=5
                    )
                    for line in result.stdout.splitlines():
                        if line.startswith("Name="):
                            user = line.split("=", 1)[1].strip()
                            if user and user != "root":
                                return user
            except Exception:
                pass
            # Last resort
            return os.getenv("USER") or os.getenv("LOGNAME") or "unknown"
        return configured_value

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
            # Remember recently-reported paths so the optional baseline
            # re-scan (see scan_monitored_shares) doesn't double-report a
            # change the real-time watcher already caught.
            if event_type == "file" and data.get("path"):
                self._recent_file_event_paths[data["path"]] = time.time()

    # ─── USB Volume Watcher ───

    def _get_usb_mount_points(self):
        """Get mount points for removable (USB) storage volumes, via psutil +
        the kernel's /sys/block/<dev>/removable flag."""
        mounts = []
        if not HAS_PSUTIL:
            return mounts
        try:
            for part in psutil.disk_partitions(all=False):
                dev = part.device
                if not dev.startswith("/dev/"):
                    continue
                base = os.path.basename(dev).rstrip("0123456789")
                removable_path = f"/sys/block/{base}/removable"
                try:
                    with open(removable_path) as f:
                        if f.read().strip() == "1":
                            mounts.append(part.mountpoint)
                except Exception:
                    continue
        except Exception:
            pass
        return mounts

    def _start_usb_volume_watcher(self, mount_point, usb_device_name):
        """Start a watchdog observer on a USB volume to detect file transfers."""
        if not HAS_WATCHDOG:
            return
        if mount_point in self._usb_watchers:
            return  # Already watching
        try:
            observer = Observer()
            handler = USBFileTransferHandler(self, mount_point, usb_device_name)
            observer.schedule(handler, mount_point, recursive=True)
            observer.start()
            self._usb_watchers[mount_point] = observer
            print(f"  USB volume watcher started: {mount_point}")
        except Exception as e:
            print(f"  Failed to watch USB volume {mount_point}: {e}")

    def _stop_usb_volume_watcher(self, mount_point):
        """Stop watching a USB volume."""
        observer = self._usb_watchers.pop(mount_point, None)
        if observer:
            try:
                observer.stop()
                observer.join(timeout=5)
                print(f"  USB volume watcher stopped: {mount_point}")
            except Exception:
                pass

    # ─── USB Device Detection ───

    def _scan_usb_devices(self):
        """Scan USB devices via sysfs (/sys/bus/usb/devices) — no external tool required."""
        devices = {}
        base = "/sys/bus/usb/devices"
        if not os.path.isdir(base):
            return devices
        try:
            for entry in os.listdir(base):
                path = os.path.join(base, entry)
                if not os.path.isfile(os.path.join(path, "idVendor")):
                    continue  # interfaces/endpoints, not a device root

                def read_attr(fname):
                    try:
                        with open(os.path.join(path, fname)) as f:
                            return f.read().strip()
                    except Exception:
                        return ""

                device_class = read_attr("bDeviceClass")
                if device_class == "09":
                    continue  # USB hub, not a peripheral

                vid = read_attr("idVendor")
                pid = read_attr("idProduct")
                serial = read_attr("serial")
                name = read_attr("product") or "Unknown USB Device"
                manufacturer = read_attr("manufacturer")
                device_type = self._classify_usb_device(name, manufacturer)
                key = serial if serial else f"{vid}:{pid}:{name}"
                if key:
                    devices[key] = {
                        "usb_device_name": name,
                        "usb_device_type": device_type,
                        "vendor_id": vid,
                        "product_id": pid,
                        "serial_number": serial,
                        "manufacturer": manufacturer,
                    }
        except Exception as e:
            print(f"  USB scan warning: {e}")
        return devices

    def _classify_usb_device(self, name, manufacturer):
        """Classify USB device type from name and manufacturer."""
        n = (name + " " + manufacturer).lower()
        if any(k in n for k in ["storage", "disk", "flash", "thumb", "sandisk", "kingston", "usb drive"]):
            return "Storage"
        if any(k in n for k in ["keyboard", "keychron", "logitech keyboard"]):
            return "Keyboard"
        if any(k in n for k in ["mouse", "trackpad", "pointing"]):
            return "Mouse"
        if any(k in n for k in ["iphone", "ipad", "android", "pixel", "samsung", "phone"]):
            return "Mobile"
        if any(k in n for k in ["hub"]):
            return "Hub"
        if any(k in n for k in ["audio", "headset", "microphone", "speaker", "airpods"]):
            return "Audio"
        if any(k in n for k in ["camera", "webcam", "facetime"]):
            return "Camera"
        if any(k in n for k in ["printer", "scanner"]):
            return "Printer"
        if any(k in n for k in ["ethernet", "wifi", "network", "bluetooth"]):
            return "Network"
        return "Other"

    # Generic names that should lose to a more descriptive name during dedup
    _GENERIC_USB_NAMES = {
        "usb mass storage device", "usb composite device",
        "usb input device", "usb device", "unknown usb device",
        "mass storage device", "usb mass storage class bulk-only transport",
    }

    def _dedup_by_physical_device(self, raw_devices):
        """Collapse multiple interfaces for the same physical USB device.
        Groups by (vendor_id, product_id, serial) and keeps the most descriptive name."""
        groups = {}
        ungroupable = {}

        for key, info in raw_devices.items():
            vid, pid = info.get("vendor_id"), info.get("product_id")
            serial = info.get("serial_number")
            if not vid or not pid:
                ungroupable[key] = info
                continue
            group_key = (vid, pid, serial or "")
            if group_key in groups:
                existing_name = groups[group_key][1]["usb_device_name"]
                new_name = info["usb_device_name"]
                existing_is_generic = existing_name.lower() in self._GENERIC_USB_NAMES
                new_is_generic = new_name.lower() in self._GENERIC_USB_NAMES
                if (existing_is_generic and not new_is_generic) or \
                   (existing_is_generic == new_is_generic and len(new_name) > len(existing_name)):
                    groups[group_key] = (key, info)
            else:
                groups[group_key] = (key, info)

        deduped = {k: v for k, v in groups.values()}
        deduped.update(ungroupable)
        return deduped

    def collect_usb_events(self):
        """Detect USB plug-in and unplug events by comparing snapshots."""
        current = self._dedup_by_physical_device(self._scan_usb_devices())

        for key, info in current.items():
            if key not in self._known_usb_devices:
                print(f"  USB connected: {info['usb_device_name']}")
                self.add_event("usb", {
                    "action": "connected",
                    "device": info["usb_device_name"],
                    "usb_device_name": info["usb_device_name"],
                    "usb_device_type": info["usb_device_type"],
                    "vendor_id": info["vendor_id"],
                    "product_id": info["product_id"],
                    "serial_number": info["serial_number"],
                    "message": f"USB connected: {info['usb_device_name']}",
                })

        for key, info in self._known_usb_devices.items():
            if key not in current:
                print(f"  USB disconnected: {info['usb_device_name']}")
                self.add_event("usb", {
                    "action": "disconnected",
                    "device": info["usb_device_name"],
                    "usb_device_name": info["usb_device_name"],
                    "usb_device_type": info["usb_device_type"],
                    "vendor_id": info["vendor_id"],
                    "product_id": info["product_id"],
                    "serial_number": info["serial_number"],
                    "message": f"USB disconnected: {info['usb_device_name']}",
                })

        self._known_usb_devices = current

        # Start/stop USB volume watchers for storage devices
        current_mounts = set()
        if any(info.get("usb_device_type") == "Storage" for info in current.values()):
            for mp in self._get_usb_mount_points():
                current_mounts.add(mp)
                # Find matching USB device name
                usb_name = "USB Drive"
                for info in current.values():
                    if info.get("usb_device_type") == "Storage":
                        usb_name = info.get("usb_device_name", "USB Drive")
                        break
                self._start_usb_volume_watcher(mp, usb_name)

        # Stop watchers for volumes no longer present
        for mp in list(self._usb_watchers.keys()):
            if mp not in current_mounts:
                self._stop_usb_volume_watcher(mp)

    # ─── USB Blocklist Enforcement ───

    def fetch_usb_blocklist(self):
        """Fetch the USB blocklist from the server for this device."""
        try:
            resp = requests.get(
                self.config["server_url"],
                headers={
                    "x-api-key": self.config["api_key"],
                    "Content-Type": "application/json"
                },
                params={
                    "action": "get_blocklist",
                    "company_id": self.config.get("company_id", ""),
                    "device_id": self.config["device_id"],
                },
                timeout=10
            )
            if resp.status_code == 200:
                data = resp.json()
                self._usb_blocklist = data.get("blocklist", [])
                print(f"  USB blocklist: {len(self._usb_blocklist)} rule(s)")
            else:
                print(f"  Blocklist fetch: {resp.status_code}")
        except Exception as e:
            print(f"  Blocklist fetch error: {e}")

    # ─── Storage Monitoring: dynamic share watching ───

    def fetch_monitored_shares(self):
        """Fetch this device's assigned shares and reconcile them against the
        running file watcher — add newly-assigned/enabled shares, drop ones
        that were removed/disabled/reassigned since the last fetch. Per-share
        outcome (watching/error) is tracked in self._share_status and reported
        back to the server on the next send_events() call, so a bad path
        (too large/unreachable) is visible in the UI, not just agent.log."""
        if not self._observer:
            return
        try:
            resp = requests.get(
                self.config["server_url"],
                headers={"x-api-key": self.config["api_key"], "Content-Type": "application/json"},
                params={
                    "action": "get_watch_paths",
                    "company_id": self.config.get("company_id", ""),
                    "device_id": self.config["device_id"],
                },
                timeout=10
            )
            if resp.status_code != 200:
                print(f"  Monitored shares fetch: {resp.status_code}")
                return
            shares = resp.json().get("shares", [])
        except Exception as e:
            print(f"  Monitored shares fetch error: {e}")
            return

        desired = {}
        for share in shares:
            path = share.get("path", "")
            if not path:
                continue
            expanded = os.path.abspath(os.path.expanduser(os.path.expandvars(path)))
            desired[expanded] = {
                "id": share.get("id"),
                "name": share.get("name", expanded),
                "scan_interval": share.get("scan_interval_seconds"),
            }

        # Stop watching shares that are no longer assigned/enabled
        for path in list(self._monitored_shares.keys()):
            if path not in desired:
                entry = self._monitored_shares.pop(path)
                self._share_status.pop(entry.get("id"), None)
                self._share_baselines.pop(entry.get("id"), None)
                self._share_scan_times.pop(entry.get("id"), None)
                try:
                    self._observer.unschedule(entry["watch"])
                    print(f"  Stopped watching share: {path}")
                except Exception as e:
                    print(f"  Failed to unwatch share {path}: {e}")

        # Prune status for any share id no longer desired at all — including
        # one that previously failed to schedule (so never made it into
        # self._monitored_shares) and was since removed/disabled/reassigned.
        desired_ids = {info.get("id") for info in desired.values()}
        for sid in list(self._share_status.keys()):
            if sid not in desired_ids:
                self._share_status.pop(sid, None)

        # A share whose path hasn't changed doesn't need its watch touched,
        # but name/scan_interval may have been edited — keep them in sync.
        for path, info in desired.items():
            if path in self._monitored_shares:
                self._monitored_shares[path]["name"] = info["name"]
                self._monitored_shares[path]["scan_interval"] = info.get("scan_interval")

        new_paths = {p: info for p, info in desired.items() if p not in self._monitored_shares}
        if not new_paths:
            return

        # Scheduling a path on an already-running Observer walks it
        # synchronously (same hang risk fixed for startup above) if it's
        # slow/huge — run it on a background thread so a bad share can only
        # ever delay watching itself, never block heartbeats/the main loop.
        def _add_shares():
            for path, info in new_paths.items():
                share_id = info.get("id")
                if not os.path.isdir(path):
                    print(f"  Monitored share not accessible, skipping: {path} ({info['name']})")
                    if share_id:
                        self._share_status[share_id] = {"status": "error", "error": "Path not accessible from this agent"}
                    continue
                try:
                    watch = self._observer.schedule(self._file_handler, path, recursive=True)
                    self._monitored_shares[path] = {
                        "watch": watch, "id": share_id,
                        "name": info["name"], "scan_interval": info.get("scan_interval"),
                    }
                    if share_id:
                        self._share_status[share_id] = {"status": "watching", "error": None}
                    print(f"  Watching share: {path} ({info['name']})")
                except Exception as e:
                    print(f"  Failed to watch share {path}: {e}")
                    if share_id:
                        self._share_status[share_id] = {"status": "error", "error": str(e)}

        threading.Thread(target=_add_shares, daemon=True).start()

    def _walk_snapshot(self, root):
        """Build a {path: (is_dir, mtime, size)} snapshot of a directory tree."""
        snapshot = {}
        for dirpath, dirnames, filenames in os.walk(root):
            for d in dirnames:
                p = os.path.join(dirpath, d)
                try:
                    st = os.stat(p)
                    snapshot[p] = (True, int(st.st_mtime), 0)
                except OSError:
                    continue
            for f in filenames:
                p = os.path.join(dirpath, f)
                try:
                    st = os.stat(p)
                    snapshot[p] = (False, int(st.st_mtime), st.st_size)
                except OSError:
                    continue
        return snapshot

    def _scan_share_baseline(self, share_id, path, name):
        """Periodic full-tree re-scan safety net: catches any file/folder
        change that real-time watching missed (a transient watch-limit hit,
        an inotify queue overflow, the agent being down when it happened).
        Diffs the tree against the last snapshot and emits synthetic events
        for anything different, skipping paths add_event() already reported
        very recently (avoids double-reporting the common case where
        real-time watching worked fine)."""
        try:
            current = self._walk_snapshot(path)
        except Exception as e:
            print(f"  Baseline scan failed for share {name}: {e}")
            return

        previous = self._share_baselines.get(share_id)
        if previous is None:
            # First scan establishes the baseline silently — don't emit a
            # "created" event for every pre-existing file in the tree.
            self._share_baselines[share_id] = current
            print(f"  Baseline scan: {name} — {len(current)} entries indexed")
            return

        now = time.time()
        recent_cutoff = now - max(self.config.get("share_fetch_interval", 120), 60)

        def recently_reported(p):
            return self._recent_file_event_paths.get(p, 0) >= recent_cutoff

        new_paths = set(current) - set(previous)
        removed_paths = set(previous) - set(current)
        common_paths = set(current) & set(previous)
        found = 0

        for p in sorted(new_paths):
            if recently_reported(p):
                continue
            is_dir, _, size = current[p]
            found += 1
            self.add_event("file", {
                "action": "created",
                "path": p,
                "file_name": os.path.basename(p),
                "file_size": 0 if is_dir else size,
                "kind": "folder" if is_dir else "file",
                "source": "baseline_scan",
                "message": f"{'Created folder' if is_dir else 'Created'} {os.path.basename(p)} (found by periodic scan)",
            })
        for p in sorted(removed_paths):
            if recently_reported(p):
                continue
            is_dir = previous[p][0]
            found += 1
            self.add_event("file", {
                "action": "deleted",
                "path": p,
                "file_name": os.path.basename(p),
                "kind": "folder" if is_dir else "file",
                "source": "baseline_scan",
                "message": f"Deleted {'folder' if is_dir else 'file'} {os.path.basename(p)} (found by periodic scan)",
            })
        for p in common_paths:
            is_dir, mtime, size = current[p]
            prev_is_dir, prev_mtime, prev_size = previous[p]
            if not is_dir and (mtime != prev_mtime or size != prev_size) and not recently_reported(p):
                found += 1
                self.add_event("file", {
                    "action": "modified",
                    "path": p,
                    "file_name": os.path.basename(p),
                    "file_size": size,
                    "kind": "file",
                    "source": "baseline_scan",
                    "message": f"Modified {os.path.basename(p)} (found by periodic scan)",
                })

        self._share_baselines[share_id] = current
        if found:
            print(f"  Baseline scan: {name} — {found} change(s) found that real-time watching missed")

    def check_share_baselines(self):
        """Run any due periodic baseline scans — each on its own thread so a
        slow scan of one large share can't delay anything else. Opt-in per
        share via scan_interval_seconds; shares without it set are skipped."""
        now = time.time()
        for path, info in list(self._monitored_shares.items()):
            interval = info.get("scan_interval")
            if not interval:
                continue
            share_id = info.get("id")
            if now - self._share_scan_times.get(share_id, 0) < interval:
                continue
            self._share_scan_times[share_id] = now
            threading.Thread(
                target=self._scan_share_baseline,
                args=(share_id, path, info.get("name", path)),
                daemon=True,
            ).start()

    def is_usb_blocked(self, device_info):
        """Check if a USB device matches any blocklist rule."""
        vid = (device_info.get("vendor_id") or "").upper()
        pid = (device_info.get("product_id") or "").upper()
        serial = (device_info.get("serial_number") or "").upper()
        device_id = self.config["device_id"]

        for rule in self._usb_blocklist:
            if rule.get("status") != "blocked":
                continue
            targets = rule.get("target_device_ids") or []
            if targets and device_id not in targets:
                continue
            rule_vid = (rule.get("vendor_id") or "").upper()
            rule_pid = (rule.get("product_id") or "").upper()
            rule_serial = (rule.get("serial_number") or "").upper()
            match = True
            if rule_vid and rule_vid != vid:
                match = False
            if rule_pid and rule_pid != pid:
                match = False
            if rule_serial and rule_serial != serial:
                match = False
            if match and (rule_vid or rule_pid or rule_serial):
                return True, rule.get("reason", "Blocked by policy")
        return False, None

    def enforce_usb_blocklist(self):
        """Check currently connected USB devices against blocklist and eject blocked ones."""
        for key, info in list(self._known_usb_devices.items()):
            blocked, reason = self.is_usb_blocked(info)
            if blocked:
                device_name = info.get("usb_device_name", "Unknown USB")
                print(f"  ⛔ BLOCKED USB: {device_name} — {reason}")
                self.add_event("usb", {
                    **info,
                    "action": "blocked",
                    "reason": reason,
                    "message": f"BLOCKED USB device: {device_name} — {reason}"
                })
                self._eject_usb_device(info)

    def _eject_usb_device(self, device_info):
        """Attempt to eject a USB device via udisksctl (falls back to umount)."""
        device_name = device_info.get("usb_device_name", "Unknown")
        if device_info.get("usb_device_type") != "Storage":
            return
        for mp in list(self._usb_watchers.keys()):
            dev = None
            if HAS_PSUTIL:
                try:
                    for part in psutil.disk_partitions(all=False):
                        if part.mountpoint == mp:
                            dev = part.device
                            break
                except Exception:
                    pass
            try:
                if dev and shutil.which("udisksctl"):
                    subprocess.run(["udisksctl", "unmount", "-b", dev], capture_output=True, timeout=10)
                    subprocess.run(["udisksctl", "power-off", "-b", dev], capture_output=True, timeout=10)
                else:
                    subprocess.run(["umount", mp], capture_output=True, timeout=10)
                print(f"  Ejected USB volume: {mp} ({device_name})")
                self._stop_usb_volume_watcher(mp)
            except Exception as e:
                print(f"  Eject failed for {mp}: {e}")

    # ─── App & Web Collectors ───

    def _get_active_window_pid(self):
        """Get the PID that owns the focused X11 window, via xdotool (preferred) or xprop."""
        try:
            result = subprocess.run(
                ["xdotool", "getactivewindow", "getwindowpid"],
                capture_output=True, text=True, timeout=5
            )
            out = result.stdout.strip()
            if result.returncode == 0 and out.isdigit():
                return int(out)
        except Exception:
            pass
        try:
            root = subprocess.run(
                ["xprop", "-root", "_NET_ACTIVE_WINDOW"],
                capture_output=True, text=True, timeout=5
            ).stdout.strip()
            win_id = root.split()[-1] if root else None
            if win_id:
                pid_out = subprocess.run(
                    ["xprop", "-id", win_id, "_NET_WM_PID"],
                    capture_output=True, text=True, timeout=5
                ).stdout.strip()
                if "=" in pid_out:
                    return int(pid_out.split("=")[-1].strip())
        except Exception:
            pass
        return None

    def get_active_app(self):
        """Get the currently focused application's process name (requires xdotool or xprop)."""
        pid = self._get_active_window_pid()
        if pid and HAS_PSUTIL:
            try:
                return psutil.Process(pid).name()
            except Exception:
                return None
        return None

    def get_browser_url(self):
        """No cross-browser 'active tab' API exists on Linux like macOS AppleScript.
        Real-time URL/title tracking is intentionally unavailable here — web activity
        and search queries are instead captured from browser history in
        _collect_web_from_history()."""
        return None, None

    def get_browser_title(self):
        return None

    def collect_app_usage(self):
        app = self.get_active_app()
        if not app:
            return
        if app in self.config.get("exclude_apps", []):
            return
        if app != self._last_app:
            self.add_event("app_usage", {
                "app_name": app,
                "message": f"Active: {app}"
            })
            self._last_app = app

    def collect_web_activity(self):
        """Track browser URL changes with full URL, title, domain, and active time.
        Uses AppleScript for active browser tab + browser history DB for missed visits.
        """
        from urllib.parse import urlparse

        # ── Method 1: AppleScript for active browser tab (real-time) ──
        url, browser = self.get_browser_url()
        if url and url != self._last_url:
            try:
                domain = urlparse(url).hostname or ""
                domain = domain.lower().removeprefix("www.")
            except Exception:
                domain = url
            title = self.get_browser_title() or ""
            self._emit_web_visit(url, domain, title, browser or "")
            self._last_url = url

        # ── Method 2: Browser history DB extraction (catch missed visits) ──
        self._collect_web_from_history()

    def _emit_web_visit(self, url, domain, title, browser):
        """Emit a web visit event and update active time tracking."""
        if not hasattr(self, '_web_time_tracker'):
            self._web_time_tracker = {}
        now = time.time()
        # Flush active time for previous domain
        for prev_domain, info in list(self._web_time_tracker.items()):
            if prev_domain != domain and info.get("start"):
                elapsed = int(now - info["start"])
                if 0 < elapsed < 3600:
                    self.add_event("web_activity", {
                        "url": info.get("url", ""),
                        "domain": prev_domain,
                        "title": info.get("title", ""),
                        "browser": info.get("browser", ""),
                        "action": "active_time",
                        "duration_seconds": elapsed,
                        "message": f"Active {elapsed}s on {prev_domain}"
                    })
                info["start"] = None

        self._web_time_tracker[domain] = {
            "start": now, "url": url, "title": title, "browser": browser
        }

        self.add_event("web_activity", {
            "url": url,
            "domain": domain,
            "title": title,
            "browser": browser,
            "action": "page_visit",
            "message": f"Visited: {domain or url[:60]}"
        })

    def _collect_web_from_history(self):
        """Extract recently visited URLs from browser history databases (Chrome, Chromium,
        Firefox, Edge, Brave). This is the *only* source of web_activity/search_query events
        on Linux since there's no AppleScript-style real-time active-tab API to poll."""
        import sqlite3, shutil
        from urllib.parse import urlparse

        if not hasattr(self, '_history_seen_ids'):
            self._history_seen_ids = {}

        home = os.path.expanduser("~")
        config = os.path.join(home, ".config")
        browser_dbs = {}

        # Chrome / Chromium profiles
        for chrome_dir, key_prefix, label in [
            ("google-chrome", "chrome", "chrome"),
            ("chromium", "chromium", "chromium"),
        ]:
            base = os.path.join(config, chrome_dir)
            if os.path.isdir(base):
                for entry in os.listdir(base):
                    if entry == "Default" or entry.startswith("Profile "):
                        hist = os.path.join(base, entry, "History")
                        if os.path.isfile(hist):
                            browser_dbs[f"{key_prefix}_{entry}"] = (label, hist, "chromium")

        # Edge profiles
        edge_base = os.path.join(config, "microsoft-edge")
        if os.path.isdir(edge_base):
            for entry in os.listdir(edge_base):
                if entry == "Default" or entry.startswith("Profile "):
                    hist = os.path.join(edge_base, entry, "History")
                    if os.path.isfile(hist):
                        browser_dbs[f"edge_{entry}"] = ("edge", hist, "chromium")

        # Brave profiles
        brave_base = os.path.join(config, "BraveSoftware", "Brave-Browser")
        if os.path.isdir(brave_base):
            for entry in os.listdir(brave_base):
                if entry == "Default" or entry.startswith("Profile "):
                    hist = os.path.join(brave_base, entry, "History")
                    if os.path.isfile(hist):
                        browser_dbs[f"brave_{entry}"] = ("brave", hist, "chromium")

        # Firefox profiles
        ff_base = os.path.join(home, ".mozilla", "firefox")
        if os.path.isdir(ff_base):
            for folder in os.listdir(ff_base):
                places = os.path.join(ff_base, folder, "places.sqlite")
                if os.path.isfile(places):
                    browser_dbs[f"firefox_{folder}"] = ("firefox", places, "firefox")

        for browser_key, (browser, db_path, db_type) in browser_dbs.items():
            try:
                tmp = os.path.join("/tmp", f"_monisys_{browser_key}_hist")
                shutil.copy2(db_path, tmp)
                conn = sqlite3.connect(tmp)
                conn.text_factory = str
                cur = conn.cursor()

                if db_type == "chromium":
                    cur.execute(
                        "SELECT v.id, u.url, u.title FROM visits v "
                        "JOIN urls u ON v.url = u.id "
                        "ORDER BY v.visit_time DESC LIMIT 15"
                    )
                elif db_type == "firefox":
                    cur.execute(
                        "SELECT h.id, p.url, p.title FROM moz_historyvisits h "
                        "JOIN moz_places p ON h.place_id = p.id "
                        "ORDER BY h.visit_date DESC LIMIT 15"
                    )
                rows = cur.fetchall()
                conn.close()
                try:
                    os.remove(tmp)
                except Exception:
                    pass

                seen = self._history_seen_ids.get(browser_key, set())
                for visit_id, url, title in rows:
                    if not url or visit_id in seen:
                        continue
                    if url.startswith("chrome://") or url.startswith("about:") or url.startswith("chrome-extension://"):
                        continue
                    seen.add(visit_id)
                    try:
                        domain = urlparse(url).hostname or ""
                        domain = domain.lower().removeprefix("www.")
                    except Exception:
                        domain = ""
                    self.add_event("web_activity", {
                        "url": url, "domain": domain,
                        "title": title or "", "browser": browser,
                        "action": "page_visit",
                        "message": f"Visited: {domain or url[:60]}"
                    })
                    # No real-time browser-URL polling on Linux (see get_browser_url),
                    # so search queries are also detected here from history.
                    query, engine = self._extract_search_query(url)
                    if query:
                        browser_key2 = browser or "unknown"
                        if self._last_search_query.get(browser_key2) != query:
                            self._last_search_query[browser_key2] = query
                            self.add_event("search_query", {
                                "query": query,
                                "browser": browser or "",
                                "engine": engine or "unknown",
                                "message": f"Searched ({engine}): {query[:80]}"
                            })
                if len(seen) > 500:
                    seen = set(list(seen)[-200:])
                self._history_seen_ids[browser_key] = seen

            except Exception:
                pass

    # Known search engine URL patterns -> query parameter
    SEARCH_ENGINES = {
        "google.com/search": "q",
        "bing.com/search": "q",
        "duckduckgo.com/": "q",
        "yahoo.com/search": "p",
        "search.yahoo.com": "p",
        "ecosia.org/search": "q",
        "startpage.com/search": "query",
        "yandex.com/search": "text",
        "baidu.com/s": "wd",
        "ask.com/web": "q",
        "brave.com/search": "q",
        "search.brave.com": "q",
    }

    def _extract_search_query(self, url):
        """Extract search query from a URL if it matches a known search engine."""
        try:
            from urllib.parse import urlparse, parse_qs
            parsed = urlparse(url)
            host_path = parsed.netloc.lower().replace("www.", "") + parsed.path
            for pattern, param in self.SEARCH_ENGINES.items():
                if pattern in host_path:
                    qs = parse_qs(parsed.query)
                    queries = qs.get(param, [])
                    if queries:
                        return queries[0], pattern.split(".")[0].split("/")[0]
        except Exception:
            pass
        return None, None

    def collect_search_queries(self):
        """No-op on Linux — there's no real-time active-tab URL to poll. Search
        queries are detected from browser history instead, in _collect_web_from_history()."""
        pass

    def collect_file_opens(self):
        """Detect recently opened files via process command-line args AND file handles."""
        if not hasattr(self, '_known_open_files'):
            self._known_open_files = {}
        DOCUMENT_EXTS = {
            ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
            ".txt", ".csv", ".rtf", ".odt", ".ods", ".odp", ".html",
            ".htm", ".xml", ".json", ".md", ".jpg", ".jpeg",
            ".png", ".gif", ".bmp", ".svg", ".mp3", ".mp4", ".avi",
            ".mov", ".mkv", ".wav", ".zip", ".rar", ".7z",
            # Adobe native formats
            ".psd", ".psb", ".ai", ".eps", ".indd", ".idml",
            ".prproj", ".aep", ".aet", ".mogrt", ".sesx",
            ".fla", ".xd", ".lrcat", ".dng", ".cr2", ".nef",
            ".tif", ".tiff", ".exr", ".hdr",
            # Foundry / Autodesk / 3D formats
            ".nk", ".nknc", ".hrox", ".katana", ".mari",
            ".ma", ".mb", ".max", ".fbx", ".obj", ".3ds",
            ".dwg", ".dxf", ".rvt", ".rfa", ".ipt", ".iam",
            ".blend", ".c4d", ".hip", ".hipnc", ".usd", ".usda", ".usdc",
            ".abc", ".vdb", ".zpr", ".ztl",
            # Installer formats
            ".pkg", ".dmg", ".app",
        }
        OPENER_PROCESSES = {
            "evince", "okular", "xpdf", "eog", "feh", "gimp", "gwenview",
            "totem", "vlc", "mpv", "libreoffice", "soffice",
            # Adobe Creative Cloud apps
            "adobe photoshop", "photoshop", "adobe illustrator", "illustrator",
            "adobe after effects", "after effects", "afterfx",
            "adobe premiere pro", "premiere pro",
            "adobe indesign", "indesign",
            "adobe lightroom", "lightroom", "adobe lightroom classic",
            "adobe animate", "animate",
            "adobe audition", "audition",
            "adobe media encoder", "media encoder",
            "adobe bridge", "bridge",
            "adobe xd",
            # Foundry apps
            "nuke", "nukex", "nuke studio", "hiero", "hieroplayer",
            "mari", "katana", "modo", "cara vr",
            # Autodesk apps
            "maya", "mudbox", "motionbuilder", "flame", "smoke",
            "fusion 360", "autocad", "revit",
        }
        # Friendly names for display
        FRIENDLY_NAMES = {
            "adobe photoshop": "Photoshop", "photoshop": "Photoshop",
            "adobe illustrator": "Illustrator", "illustrator": "Illustrator",
            "adobe after effects": "After Effects", "after effects": "After Effects", "afterfx": "After Effects",
            "adobe premiere pro": "Premiere Pro", "premiere pro": "Premiere Pro",
            "adobe indesign": "InDesign", "indesign": "InDesign",
            "adobe lightroom": "Lightroom", "lightroom": "Lightroom",
            "adobe lightroom classic": "Lightroom Classic",
            "adobe animate": "Animate", "animate": "Animate",
            "adobe audition": "Audition", "audition": "Audition",
            "adobe media encoder": "Media Encoder", "media encoder": "Media Encoder",
            "adobe bridge": "Bridge", "bridge": "Bridge",
            "adobe xd": "Adobe XD",
            "microsoft word": "Word", "microsoft excel": "Excel",
            "microsoft powerpoint": "PowerPoint",
            "adobe acrobat": "Acrobat", "acrobat reader": "Acrobat Reader",
            # Foundry
            "nuke": "Nuke", "nukex": "NukeX", "nuke studio": "Nuke Studio",
            "hiero": "Hiero", "hieroplayer": "HieroPlayer",
            "mari": "Mari", "katana": "Katana", "modo": "Modo",
            "cara vr": "Cara VR",
            # Autodesk
            "maya": "Maya", "mudbox": "Mudbox", "motionbuilder": "MotionBuilder",
            "flame": "Flame", "smoke": "Smoke", "fusion 360": "Fusion 360",
            "autocad": "AutoCAD", "revit": "Revit",
        }
        NOISY_PATH_FRAGMENTS = {
            "/caches/", "/.cache/", "/.config/google-chrome/",
            "/.mozilla/firefox/", "/.config/microsoft-edge/",
            "/.local/share/trash/", "/extensions/", "/leveldb/",
            "/local storage/", "/session storage/",
        }
        if not HAS_PSUTIL:
            return
        try:
            now = time.time()
            self._known_open_files = {
                k: v for k, v in self._known_open_files.items()
                if now - v < 300
            }
            for proc in psutil.process_iter(["name", "open_files", "cmdline"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if not any(o in pname for o in OPENER_PROCESSES):
                        continue
                    friendly = FRIENDLY_NAMES.get(pname, pname)
                    found_paths = []

                    # Strategy 1: Check command-line arguments for document paths
                    cmdline = proc.info.get("cmdline") or []
                    for arg in cmdline[1:]:
                        arg = arg.strip().strip('"').strip("'")
                        if not arg or arg.startswith("-"):
                            continue
                        ext = os.path.splitext(arg)[1].lower()
                        if ext in DOCUMENT_EXTS and os.path.isfile(arg):
                            found_paths.append(arg)

                    # Strategy 2: Fall back to open file handles
                    open_files = proc.info.get("open_files") or []
                    for f in open_files:
                        fpath = f.path
                        ext = os.path.splitext(fpath)[1].lower()
                        if ext not in DOCUMENT_EXTS:
                            continue
                        fpath_lower = fpath.lower()
                        if any(frag in fpath_lower for frag in NOISY_PATH_FRAGMENTS):
                            continue
                        if "/tmp/" in fpath_lower:
                            continue
                        found_paths.append(fpath)

                    # Deduplicate and emit events
                    seen = set()
                    for fpath in found_paths:
                        norm = os.path.normcase(os.path.abspath(fpath))
                        if norm in seen or fpath in self._known_open_files:
                            continue
                        seen.add(norm)
                        self._known_open_files[fpath] = now
                        self.add_event("file", {
                            "action": "opened",
                            "path": fpath,
                            "file_name": os.path.basename(fpath),
                            "file_size": self._file_handler._get_file_size(fpath) if self._file_handler else 0,
                            "kind": "file",
                            "opened_by": friendly,
                            "message": f"Opened {os.path.basename(fpath)} ({friendly})"
                        })
                except (psutil.AccessDenied, psutil.NoSuchProcess):
                    continue
        except Exception:
            pass

    def collect_browser_uploads(self):
        """Aggressively detect files being accessed by browser processes (likely uploads).
        
        Detection layers:
        1. open_files — catches files currently held open by a browser
        2. cmdline scanning — catches file paths passed as arguments
        """
        if not hasattr(self, '_known_uploads'):
            self._known_uploads = {}
        if not hasattr(self, '_upload_mtimes'):
            self._upload_mtimes = {}

        BROWSER_PROCS = {
            "safari", "google chrome", "chrome", "firefox",
            "brave browser", "brave", "microsoft edge", "msedge",
            "arc", "opera", "vivaldi", "chromium",
            "librewolf", "waterfox", "floorp", "orion",
        }
        SKIP_EXTENSIONS = {
            ".dylib", ".so", ".dat", ".log", ".db", ".sqlite",
            ".journal", ".wal", ".shm", ".lock", ".pid", ".tmp",
            ".crdownload", ".part", ".partial", ".plist",
        }
        SKIP_PATH_FRAGMENTS = {
            "/caches/", "/.git/", "/node_modules/",
            "/.vscode/", "/.idea/", "/cache/", "/code cache/",
            "/extensions/", "/local storage/", "/session storage/",
            "/service worker/", "/gpucache/", "/shadercache/",
            "/.config/google-chrome/", "/.mozilla/firefox/",
            "/.config/microsoft-edge/", "/.config/bravesoftware/",
        }
        USER_DIRS = set()
        try:
            home = os.path.expanduser("~")
            for d in ["Documents", "Desktop", "Downloads", "Pictures", "Videos", "Music"]:
                p = os.path.join(home, d)
                if os.path.isdir(p):
                    USER_DIRS.add(p.lower())
        except Exception:
            pass

        if not HAS_PSUTIL:
            return
        try:
            now = time.time()
            self._known_uploads = {
                k: v for k, v in self._known_uploads.items()
                if now - v < 600
            }

            candidates = []

            for proc in psutil.process_iter(["name", "open_files", "cmdline"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if not any(b in pname for b in BROWSER_PROCS):
                        continue
                    browser = pname

                    open_files = proc.info.get("open_files") or []
                    for f in open_files:
                        candidates.append((f.path, browser))

                    cmdline = proc.info.get("cmdline") or []
                    for arg in cmdline:
                        if os.path.isabs(arg) and os.path.isfile(arg):
                            candidates.append((arg, browser))
                except (psutil.AccessDenied, psutil.NoSuchProcess):
                    continue

            for fpath, browser in candidates:
                try:
                    ext = os.path.splitext(fpath)[1].lower()
                    if ext in SKIP_EXTENSIONS:
                        continue

                    norm = fpath.lower()
                    if any(frag in norm for frag in SKIP_PATH_FRAGMENTS):
                        continue

                    if USER_DIRS and not any(norm.startswith(ud) for ud in USER_DIRS):
                        continue

                    try:
                        mtime = os.path.getmtime(fpath)
                    except OSError:
                        continue
                    prev_mtime = self._upload_mtimes.get(fpath)
                    if fpath in self._known_uploads and prev_mtime == mtime:
                        continue

                    self._known_uploads[fpath] = now
                    self._upload_mtimes[fpath] = mtime

                    self.add_event("file", {
                        "action": "uploaded",
                        "path": fpath,
                        "file_name": os.path.basename(fpath),
                        "file_size": self._file_handler._get_file_size(fpath) if self._file_handler else 0,
                        "kind": "file",
                        "source": "browser",
                        "browser_name": browser,
                        "message": f"Uploaded via {browser}: {os.path.basename(fpath)}"
                    })
                except Exception:
                    continue
        except Exception:
            pass

    # ─── Heartbeat, Screenshot, Idle, Session ───

    def collect_heartbeat(self):
        data = {"status": "active", "os": platform.platform()}
        if HAS_PSUTIL:
            data["cpu_percent"] = psutil.cpu_percent(interval=0)
            data["memory_percent"] = psutil.virtual_memory().percent
            data["message"] = f"Heartbeat — CPU {data['cpu_percent']}% MEM {data['memory_percent']}%"
        else:
            data["message"] = "Heartbeat — active"

        # Enrich with session info
        session_info = self._session.get_session_info()
        data.update(session_info)

        self.add_event("heartbeat", data)

    def _is_screen_locked(self):
        """Check if the screen is locked, via systemd-logind's LockedHint on the
        active session (set by GNOME/KDE/most modern DEs when the screen locks)."""
        try:
            session_id = get_active_session_id()
            if not session_id:
                return False
            result = subprocess.run(
                ["loginctl", "show-session", session_id, "-p", "LockedHint"],
                capture_output=True, text=True, timeout=5
            )
            if "LockedHint=yes" in result.stdout:
                return True
        except Exception:
            pass
        return False

    def collect_screenshot(self):
        if not HAS_PIL or not self.config.get("monitor_screenshots", True):
            return
        now = time.time()
        interval = self.config.get("screenshot_interval", 300)
        if now - self._last_screenshot < interval:
            return
        # Skip screenshots on screensaver, lock screen, or login window
        if self._is_screen_locked():
            print("  Screenshot skipped (screen locked/screensaver/login)")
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
            print("  Screenshot captured")
        except Exception as e:
            self.config["monitor_screenshots"] = False
            print(f"  Screenshot error: {e}. Screenshots disabled for this run. Requires an active X11 session (DISPLAY set) and, on Wayland, an XWayland/X11 session — restart the agent from a desktop session to re-enable screenshots.")

    def collect_installer_activity(self):
        """Detect running package-manager processes and .desktop entry changes."""
        if not hasattr(self, '_known_installers'):
            self._known_installers = {}  # pid -> info
        if not hasattr(self, '_known_installed_apps'):
            self._known_installed_apps = None  # set of .desktop entries

        # Matched by exact process name only (not substring) — broad keyword matching
        # (e.g. "setup" or "update") produces false positives from unrelated system
        # daemons whose names happen to contain those substrings (observed in testing:
        # an unrelated Erlang runtime helper named "*_setup" tripped a substring match).
        INSTALLER_PROCESSES = {
            "apt", "apt-get", "aptitude", "dpkg", "dpkg-deb", "unattended-upgrade",
            "snap", "snapd", "flatpak", "yum", "dnf", "rpm", "pacman", "packagekitd",
            "gnome-software", "plasma-discover", "zypper", "eopkg",
        }
        NOISY_PATHS = {"/usr/lib/", "/usr/libexec/", "/snap/", "/var/lib/dpkg/", "/proc/"}

        # --- Method 1: Process-based detection ---
        if HAS_PSUTIL:
            try:
                now = time.time()
                self._known_installers = {
                    k: v for k, v in self._known_installers.items()
                    if now - v["ts"] < 600
                }
                for proc in psutil.process_iter(["pid", "name", "exe", "cmdline"]):
                    try:
                        pname = (proc.info.get("name") or "").lower()
                        pid = proc.info.get("pid")
                        exe_path = (proc.info.get("exe") or "").lower()
                        cmdline = proc.info.get("cmdline") or []
                        cmdline_str = " ".join(cmdline).lower()

                        is_installer = pname in INSTALLER_PROCESSES
                        if not is_installer:
                            is_installer = any(arg.lower().endswith((".deb", ".rpm", ".appimage")) for arg in cmdline)

                        if not is_installer:
                            continue

                        if any(frag in exe_path for frag in NOISY_PATHS):
                            continue

                        if pid in self._known_installers:
                            continue
                        self._known_installers[pid] = {"ts": now}

                        is_uninstall = any(kw in cmdline_str for kw in ["remove", "uninstall", "purge", "autoremove"])
                        action = "uninstall" if is_uninstall else "install"

                        target = pname
                        for arg in cmdline:
                            if arg.lower().endswith((".deb", ".rpm", ".appimage")):
                                target = os.path.basename(arg)
                                break

                        self.add_event("app_install", {
                            "action": action,
                            "installer": pname,
                            "target": target,
                            "exe_path": proc.info.get("exe") or "",
                            "cmdline": " ".join(cmdline[:5]),
                            "message": f"{'Uninstalling' if is_uninstall else 'Installing'}: {target}",
                        })
                    except (psutil.AccessDenied, psutil.NoSuchProcess):
                        continue
            except Exception:
                pass

        # --- Method 2: .desktop entry snapshot diff (catches installs that don't
        # leave the package manager running long enough for Method 1 to catch, e.g.
        # Flatpak/AppImage installs done via a GUI store) ---
        try:
            home = os.path.expanduser("~")
            apps_dirs = ["/usr/share/applications", os.path.join(home, ".local/share/applications")]
            current_apps = set()
            for apps_dir in apps_dirs:
                if os.path.isdir(apps_dir):
                    for entry in os.listdir(apps_dir):
                        if entry.endswith(".desktop"):
                            current_apps.add(entry)

            if self._known_installed_apps is not None:
                # Detect newly installed apps
                new_apps = current_apps - self._known_installed_apps
                for app in new_apps:
                    app_name = app.replace(".desktop", "")
                    self.add_event("app_install", {
                        "action": "install",
                        "installer": "applications_folder",
                        "target": app_name,
                        "message": f"Installed: {app_name}",
                    })

                # Detect uninstalled apps (removed .desktop entry)
                removed_apps = self._known_installed_apps - current_apps
                for app in removed_apps:
                    app_name = app.replace(".desktop", "")
                    self.add_event("app_install", {
                        "action": "uninstall",
                        "installer": "applications_folder",
                        "target": app_name,
                        "message": f"Uninstalled: {app_name}",
                    })

            self._known_installed_apps = current_apps
        except Exception:
            pass

    def collect_idle(self):
        """Check idle state and emit events on transitions."""
        changed, is_idle, secs = self._idle.check()
        if changed:
            if is_idle:
                self.add_event("idle", {
                    "state": "idle",
                    "idle_seconds": secs,
                    "message": f"User went idle after {secs}s"
                })
            else:
                self.add_event("idle", {
                    "state": "active",
                    "idle_duration": secs,
                    "message": f"User returned after {secs}s idle"
                })

    def collect_session(self):
        """Check for session login/logout transitions."""
        self._session.check_session()
        self._session.update_activity()

    def collect_lock_state(self):
        """Check for screen lock/unlock transitions."""
        self._lock_detector.check()

    # ─── Send Events ───

    def check_for_update(self):
        """Check server for agent updates and notify."""
        try:
            resp = requests.get(
                self.config["server_url"],
                params={"action": "check_update", "version": AGENT_VERSION, "os": "linux"},
                headers={"x-api-key": self.config["api_key"]},
                timeout=10
            )
            if resp.status_code == 200:
                data = resp.json()
                if data.get("update_available"):
                    print(f"[UPDATE] New version available: {data['latest_version']} (current: {AGENT_VERSION})")
                    print(f"[UPDATE] Changelog: {data.get('changelog', 'N/A')}")
                    print(f"[UPDATE] Download: {data.get('download_url', 'N/A')}")
        except Exception as e:
            print(f"[UPDATE CHECK] {e}")

    def send_events(self):
        with self._lock:
            if not self.events:
                return
            batch = self.events[:]
            self.events = []

        # Resolve local IP address
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            local_ip = s.getsockname()[0]
            s.close()
        except Exception:
            local_ip = None

        payload = {
            "device_id": self.config["device_id"],
            "username": self.config["username"],
            "company_id": self.config.get("company_id", ""),
            "os": platform.platform(),
            "agent_version": AGENT_VERSION,
            "ip_address": local_ip,
            "events": batch
        }
        if self._share_status:
            payload["share_status"] = [
                {"id": sid, "status": info["status"], **({"error": info["error"]} if info.get("error") else {})}
                for sid, info in self._share_status.items()
            ]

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
                    timeout=self.config.get("request_timeout", 30)
                )
                if resp.status_code == 200:
                    print(f"[OK] Sent {len(batch)} events")
                    return
                else:
                    print(f"[ERR] {resp.status_code}: {resp.text}")
            except Exception as e:
                print(f"[Retry {i+1}/{attempts}] {e}")
            time.sleep(self.config.get("retry_delay", 10))

        # Restore failed batch
        with self._lock:
            self.events = batch + self.events

    # ─── Heartbeat Thread ───

    def _heartbeat_worker(self, interval):
        """Send heartbeat + flush queued events on a dedicated thread, decoupled
        from app/web/USB/screenshot collection. This lets the server check-in
        cadence be tuned independently (e.g. every 15 minutes to reduce chatter)
        without slowing down USB blocklist enforcement, activity sampling, or
        how quickly file/idle/lock/session events reach the server."""
        while True:
            try:
                self.collect_heartbeat()
                self.send_events()
            except Exception as e:
                print(f"[HEARTBEAT ERR] {e}")
            time.sleep(max(1, interval))

    # ─── Main Loop ───

    def run(self):
        print(f"Linux Monitoring Agent v{AGENT_VERSION} started")
        print(f"  Device:  {self.config['device_id']}")
        print(f"  User:    {self.config['username']}")
        print(f"  Server:  {self.config['server_url']}")
        if not HAS_PIL:
            screenshot_status = "OFF (Pillow not installed — pip install Pillow)"
        elif not self.config.get("monitor_screenshots", True):
            screenshot_status = "OFF (disabled in config)"
        else:
            screenshot_status = f"ON (every {self.config.get('screenshot_interval', 300)}s, requires an X11/XWayland session)"
        print(f"  Screenshots: {screenshot_status}")
        print(f"  Idle:    {self._idle.threshold}s threshold")
        print(f"  Heartbeat every {self.config.get('heartbeat_interval', 60)}s "
              f"(activity checked every {self.config.get('activity_check_interval', 60)}s, "
              f"queued events flushed every {self.config.get('send_interval', 15)}s)")

        heartbeat_interval = self.config.get("heartbeat_interval", 60)
        activity_check_interval = self.config.get("activity_check_interval", 60)
        send_interval = self.config.get("send_interval", 15)
        idle_check_interval = self.config.get("idle_check_interval", 15)
        session_check_interval = self.config.get("session_check_interval", 30)

        last_activity_check = 0
        last_send = 0
        last_idle_check = 0
        last_session_check = 0
        last_search_check = 0
        search_check_interval = self.config.get("search_check_interval", 10)
        file_open_interval = max(3, int(self.config.get("file_open_check_interval", 5)))
        last_file_open = 0
        last_baseline_check = 0
        baseline_check_interval = 15  # coordinator tick; each share's own scan_interval_seconds governs actual scan cadence

        update_check_interval = 3600
        last_update_check = 0

        # Check for updates on startup
        self.check_for_update()

        # Heartbeat/flush runs on its own thread so a long heartbeat_interval
        # (e.g. 900s) never delays app/web/USB/screenshot collection below.
        heartbeat_thread = threading.Thread(
            target=self._heartbeat_worker, args=(heartbeat_interval,), daemon=True
        )
        heartbeat_thread.start()

        try:
            while True:
                now = time.time()
                try:
                    # App usage + web activity + USB + screenshot on their own interval
                    if now - last_activity_check >= activity_check_interval:
                        self.collect_app_usage()
                        self.collect_web_activity()
                        self.collect_usb_events()
                        self.enforce_usb_blocklist()
                        self.collect_screenshot()
                        last_activity_check = now

                    # Fetch blocklist periodically
                    if now - self._last_blocklist_fetch >= self._blocklist_fetch_interval:
                        self.fetch_usb_blocklist()
                        self._last_blocklist_fetch = now

                    # Fetch monitored shares periodically
                    if now - self._last_share_fetch >= self._share_fetch_interval:
                        self.fetch_monitored_shares()
                        self._last_share_fetch = now

                    # Baseline re-scan safety net (opt-in per share)
                    if now - last_baseline_check >= baseline_check_interval:
                        self.check_share_baselines()
                        last_baseline_check = now

                    # Periodic update check
                    if now - last_update_check >= update_check_interval:
                        self.check_for_update()
                        last_update_check = now

                    # Search query check on its own interval
                    if now - last_search_check >= search_check_interval:
                        self.collect_search_queries()
                        last_search_check = now

                    # File opens and browser uploads check
                    if now - last_file_open >= file_open_interval:
                        self.collect_file_opens()
                        self.collect_browser_uploads()
                        self.collect_installer_activity()
                        last_file_open = now

                    # Idle check on its own faster interval — this is what catches
                    # sleep/wake: on wake, get_idle_seconds() reports the full time
                    # the machine was asleep, so an "idle" transition (and, once the
                    # user returns, an "active" transition) is emitted within one
                    # idle_check_interval of waking, independent of heartbeat_interval.
                    if now - last_idle_check >= idle_check_interval:
                        self.collect_idle()
                        self.collect_lock_state()
                        last_idle_check = now

                    # Session check
                    if now - last_session_check >= session_check_interval:
                        self.collect_session()
                        last_session_check = now

                    # Flush on a short timer so meaningful events (file/USB/idle/
                    # lock/session) don't sit queued waiting for batch_size to fill,
                    # in addition to the heartbeat thread's own flush.
                    if self.events and (
                        now - last_send >= send_interval
                        or len(self.events) >= self.config.get("batch_size", 10)
                    ):
                        self.send_events()
                        last_send = now

                except Exception as loop_err:
                    import traceback
                    print(f"[LOOP ERR] {loop_err}")
                    traceback.print_exc()

                time.sleep(min(idle_check_interval, 5))

        except KeyboardInterrupt:
            print("Agent stopped.")
        finally:
            if self._observer:
                self._observer.stop()
                self._observer.join()
            # Stop all USB volume watchers
            for mp in list(self._usb_watchers.keys()):
                self._stop_usb_volume_watcher(mp)
            # Send remaining events
            self.send_events()


if __name__ == "__main__":
    agent = MonitoringAgent()
    agent.run()