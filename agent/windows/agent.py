#!/usr/bin/env python3
"""MoniSys Monitoring Agent for Windows v4.5.0
Full monitoring: heartbeat, app usage, web activity (with browser URL extraction),
screenshots, file changes, USB device detection, session tracking, lock/unlock detection, and rich idle detection.
"""
import json, time, requests, os, platform, io, base64, threading, re, ctypes, shutil, socket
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

AGENT_VERSION = "4.5.0-win"
# Paths that generate noisy filesystem events (AV, indexing, system metadata)
NOISY_SYSTEM_PATHS = {
    "\\appdata\\", "\\programdata\\", "\\windows\\", "\\program files",
    "\\$recycle.bin\\", "\\system volume information\\",
    "\\temp\\", "\\.git\\", "\\node_modules\\",
    "\\onedrive\\.sync\\", "\\.vscode\\", "\\.idea\\",
    "\\__pycache__\\", "\\.vs\\",
}

# File basenames that are always noise (OS/application metadata)
NOISY_BASENAMES = {
    "desktop.ini", "thumbs.db", "ntuser.dat", "ntuser.dat.log",
    "iconcache.db", ".ds_store", "pagefile.sys", "hiberfil.sys",
    "swapfile.sys", "ethumbs.db", "ntuser.dat.log1", "ntuser.dat.log2",
}

# Extensions that are never meaningful user modifications
NOISY_EXTENSIONS = {
    ".tmp", ".temp", ".lnk", ".log", ".etl", ".pf",
    ".lock", ".crdownload", ".part", ".partial",
}

# Minimum seconds between repeated 'modified' events for the same file
MODIFIED_COOLDOWN_SECONDS = 3


# =========================
# FILE WATCHER
# =========================
class FileChangeHandler(FileSystemEventHandler):
    def __init__(self, agent):
        self.agent = agent
        self._modified_debounce = {}  # path -> (mtime, size) to suppress duplicate modified events
        self._modified_times = {}    # path -> last_event_time for cooldown

    def _is_excluded(self, path):
        import fnmatch
        patterns = self.agent.config.get("exclude_file_patterns", [])
        return any(fnmatch.fnmatch(os.path.basename(path), p) for p in patterns)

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
        # Skip Office/application lock files
        if basename.startswith("~$") or basename.startswith(".~"):
            return True
        return False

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
            # Trim debounce cache periodically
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
        "chrome.exe", "firefox.exe", "msedge.exe", "brave.exe",
        "opera.exe", "vivaldi.exe", "chromium.exe", "iexplore.exe",
        "arc.exe", "librewolf.exe", "waterfox.exe", "nightly.exe",
    }

    def _is_browser_download(self, path):
        """Check if a browser process has an open handle on this file (Windows: psutil)."""
        try:
            for proc in psutil.process_iter(["name", "open_files"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if pname in self.BROWSER_PROCESSES:
                        open_files = proc.info.get("open_files") or []
                        for f in open_files:
                            if os.path.normcase(f.path) == os.path.normcase(path):
                                return pname.replace(".exe", "")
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
        # Skip browser temp download files — the completed download will be detected in on_moved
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

        # Check if a USB storage device is connected — could be copy FROM USB
        usb_storage_name = None
        if hasattr(self.agent, 'usb_monitor') and self.agent.usb_monitor:
            for info in self.agent.usb_monitor._known_devices.values():
                if info.get("usb_device_type") == "Storage":
                    usb_storage_name = info.get("usb_device_name", "USB Drive")
                    break

        if usb_storage_name and hasattr(self.agent, '_usb_drive_watchers') and self.agent._usb_drive_watchers:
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
        """Check if a path is inside a Downloads folder."""
        norm = os.path.normcase(os.path.dirname(path)).rstrip(os.sep)
        return norm.endswith(os.sep + "downloads") or norm.endswith(os.sep + "download")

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
                "message": f"Renamed folder {os.path.basename(src)} → {os.path.basename(dst)}"
            })
            return

        src_ext = os.path.splitext(src)[1].lower()
        size = self._get_file_size(dst)

        # Browser download completion: temp extension renamed to final file
        if src_ext in self.BROWSER_TEMP_EXTENSIONS:
            browser = self._is_browser_download(dst)
            if not browser:
                ext_browser_map = {
                    ".crdownload": "chrome", ".part": "firefox",
                    ".opdownload": "opera",
                }
                browser = ext_browser_map.get(src_ext, "browser")
            self.agent.add_event("file", {
                "action": "downloaded",
                "path": dst,
                "file_name": os.path.basename(dst),
                "file_size": size,
                "source": "browser",
                "browser_name": browser,
                "kind": "file",
                "message": f"Downloaded via {browser}: {os.path.basename(dst)}"
            })
        elif self._is_temp_file(src) and not self._is_temp_file(dst):
            # App Save/Save As: temp file renamed to real file → treat as "created"
            self.agent.add_event("file", {
                "action": "created",
                "path": dst,
                "file_name": os.path.basename(dst),
                "file_size": size,
                "kind": "file",
                "message": f"Created {os.path.basename(dst)}"
            })
        elif self._is_downloads_folder(dst) and not self._is_downloads_folder(src):
            browser = self._is_browser_download(dst)
            if browser:
                self.agent.add_event("file", {
                    "action": "downloaded",
                    "path": dst,
                    "file_name": os.path.basename(dst),
                    "file_size": size,
                    "source": "browser",
                    "browser_name": browser,
                    "kind": "file",
                    "message": f"Downloaded via {browser}: {os.path.basename(dst)}"
                })
            else:
                self.agent.add_event("file", {
                    "action": "renamed",
                    "path": dst,
                    "old_path": src,
                    "file_name": os.path.basename(dst),
                    "old_name": os.path.basename(src),
                    "file_size": size,
                    "kind": "file",
                    "message": f"Renamed {os.path.basename(src)} → {os.path.basename(dst)}"
                })
        else:
            # Regular rename/move
            self.agent.add_event("file", {
                "action": "renamed",
                "path": dst,
                "old_path": src,
                "file_name": os.path.basename(dst),
                "old_name": os.path.basename(src),
                "file_size": size,
                "kind": "file",
                "message": f"Renamed {os.path.basename(src)} → {os.path.basename(dst)}"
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
# =========================
# USB FILE TRANSFER HANDLER
# =========================
class USBFileTransferHandler(FileSystemEventHandler):
    """Watches file system changes on USB drive letters to detect file transfers."""
    def __init__(self, agent, drive_letter, usb_device_name):
        self.agent = agent
        self.drive_letter = drive_letter
        self.usb_device_name = usb_device_name

    def _is_excluded(self, path):
        import fnmatch
        patterns = self.agent.config.get("exclude_file_patterns", [])
        return any(fnmatch.fnmatch(os.path.basename(path), p) for p in patterns)

    def _get_file_size(self, path):
        try:
            return os.path.getsize(path)
        except Exception:
            return 0

    def on_created(self, event):
        """File created on USB drive = copy TO USB."""
        if not event.is_directory and not self._is_excluded(event.src_path):
            size = self._get_file_size(event.src_path)
            self.agent.add_event("file", {
                "action": "usb_copy_to",
                "path": event.src_path,
                "file_name": os.path.basename(event.src_path),
                "usb_device_name": self.usb_device_name,
                "usb_drive": self.drive_letter,
                "file_size": size,
                "kind": "file",
                "message": f"Copied to USB ({self.usb_device_name}): {os.path.basename(event.src_path)}"
            })

    def on_deleted(self, event):
        """File deleted from USB drive."""
        if not event.is_directory and not self._is_excluded(event.src_path):
            self.agent.add_event("file", {
                "action": "usb_deleted",
                "path": event.src_path,
                "file_name": os.path.basename(event.src_path),
                "usb_device_name": self.usb_device_name,
                "usb_drive": self.drive_letter,
                "kind": "file",
                "message": f"Deleted from USB ({self.usb_device_name}): {os.path.basename(event.src_path)}"
            })

    def on_modified(self, event):
        """File modified on USB — could indicate copy/overwrite."""
        # Ignore metadata-only modifications on USB — on_created already captures actual copies
        pass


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
        self.wmi_obj = None
        if HAS_WMI:
            try:
                self.wmi_obj = wmi.WMI()
                self._scan_devices(initial=True)
            except Exception as e:
                print(f"  WMI init warning: {e} — falling back to subprocess")
                self.wmi_obj = None
                self._scan_devices_fallback(initial=True)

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

    # Generic names that should lose to a more descriptive name during dedup
    _GENERIC_USB_NAMES = {
        "usb mass storage device", "usb composite device",
        "usb input device", "usb device", "unknown usb device",
    }

    def _classify_device(self, name, service, pnp_class):
        search_str = f"{name} {service} {pnp_class}".lower()
        for keyword, dtype in self.DEVICE_TYPE_MAP.items():
            if keyword in search_str:
                return dtype
        return "Other"

    def _dedup_by_physical_device(self, raw_devices):
        """Collapse multiple PnP interfaces for the same physical USB device.
        Groups by (VID, PID, serial) and keeps the entry with the most
        descriptive (non-generic) name so we emit one event per device."""
        groups = {}  # (vid, pid, serial) -> (dev_id, info)
        ungroupable = {}  # devices without VID/PID go through as-is

        for dev_id, info in raw_devices.items():
            vid, pid = info.get("vendor_id"), info.get("product_id")
            serial = info.get("serial_number")
            if not vid or not pid:
                ungroupable[dev_id] = info
                continue
            key = (vid, pid, serial or "")
            if key in groups:
                existing_name = groups[key][1]["usb_device_name"]
                new_name = info["usb_device_name"]
                # Prefer the name that is NOT generic; break ties by length
                existing_is_generic = existing_name.lower() in self._GENERIC_USB_NAMES
                new_is_generic = new_name.lower() in self._GENERIC_USB_NAMES
                if (existing_is_generic and not new_is_generic) or \
                   (existing_is_generic == new_is_generic and len(new_name) > len(existing_name)):
                    groups[key] = (dev_id, info)
            else:
                groups[key] = (dev_id, info)

        deduped = {dev_id: info for dev_id, info in groups.values()}
        deduped.update(ungroupable)
        return deduped

    def _scan_devices(self, initial=False):
        try:
            raw = {}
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
                raw[dev_id] = {
                    "usb_device_name": name,
                    "usb_device_type": device_type,
                    "vendor_id": vid,
                    "product_id": pid,
                    "serial_number": serial,
                }
            current = self._dedup_by_physical_device(raw)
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

            # Manage USB drive watchers for storage devices
            self._update_drive_watchers()
        except Exception as e:
            print(f"  USB scan error: {e}")
            # Fall back to subprocess method
            self._scan_devices_fallback(initial=initial)

    def _scan_devices_fallback(self, initial=False):
        """Fallback USB detection using subprocess + wmic when WMI COM fails."""
        try:
            import subprocess
            result = subprocess.run(
                ["wmic", "path", "Win32_PnPEntity", "where", "DeviceID like 'USB%'",
                 "get", "DeviceID,Name,PNPClass,Service", "/format:csv"],
                capture_output=True, text=True, timeout=10
            )
            raw = {}
            for line in result.stdout.strip().splitlines():
                if not line.strip() or line.startswith("Node"):
                    continue
                parts = line.split(",")
                if len(parts) < 5:
                    continue
                # CSV format: Node,DeviceID,Name,PNPClass,Service
                dev_id = parts[1].strip()
                name = parts[2].strip() or "Unknown USB Device"
                pnp_class = parts[3].strip()
                service = parts[4].strip()
                if not dev_id.upper().startswith("USB"):
                    continue
                vid, pid, serial = self._parse_vid_pid(dev_id)
                device_type = self._classify_device(name, service, pnp_class)
                if device_type == "Hub":
                    continue
                raw[dev_id] = {
                    "usb_device_name": name,
                    "usb_device_type": device_type,
                    "vendor_id": vid,
                    "product_id": pid,
                    "serial_number": serial,
                }
            current = self._dedup_by_physical_device(raw)
            if not initial:
                for key, info in current.items():
                    if key not in self._known_devices:
                        self.agent.add_event("usb", {**info, "action": "connected",
                            "message": f"USB connected: {info['usb_device_name']}"})
                for key, info in self._known_devices.items():
                    if key not in current:
                        self.agent.add_event("usb", {**info, "action": "disconnected",
                            "message": f"USB disconnected: {info['usb_device_name']}"})
            self._known_devices = current
            if initial:
                print(f"  USB baseline (fallback): {len(current)} device(s)")
            self._update_drive_watchers()
        except Exception as e:
            print(f"  USB fallback scan warning: {e}")

    def _get_usb_drive_letters(self):
        """Find drive letters for removable USB storage drives."""
        drives = []
        if self.wmi_obj:
            try:
                for disk in self.wmi_obj.Win32_LogicalDisk():
                    # DriveType 2 = Removable, 3 = Local (some USB drives report as 3)
                    if disk.DriveType in (2, 3) and disk.DeviceID:
                        # Skip common system drives (C:, usually)
                        letter = disk.DeviceID.upper()
                        if letter in ("C:", "D:") and disk.DriveType == 3:
                            # Only skip C: for DriveType 3; D: could be USB
                            if letter == "C:":
                                continue
                        drives.append(disk.DeviceID + "\\")
            except Exception:
                pass
        if not drives:
            # Fallback: use wmic subprocess
            try:
                import subprocess
                # Check both removable (2) and local (3) — USB drives can report as either
                result = subprocess.run(
                    ["wmic", "logicaldisk", "where", "DriveType=2 or DriveType=3", "get", "DeviceID,DriveType", "/format:csv"],
                    capture_output=True, text=True, timeout=10
                )
                for line in result.stdout.strip().splitlines():
                    if not line.strip() or line.startswith("Node"):
                        continue
                    parts = line.split(",")
                    if len(parts) >= 3:
                        dev_id = parts[1].strip()
                        drive_type = parts[2].strip()
                        if dev_id:
                            # Skip C: when it's a local disk
                            if dev_id.upper() == "C:" and drive_type == "3":
                                continue
                            drives.append(dev_id + "\\")
            except Exception:
                pass
        return drives

    def _update_drive_watchers(self):
        """Start/stop watchers for USB storage drive letters."""
        if not HAS_WATCHDOG:
            return
        has_storage = any(
            info.get("usb_device_type") == "Storage"
            for info in self._known_devices.values()
        )
        current_drives = set()
        if has_storage:
            for drive in self._get_usb_drive_letters():
                current_drives.add(drive)
                if drive not in self.agent._usb_drive_watchers:
                    usb_name = "USB Drive"
                    for info in self._known_devices.values():
                        if info.get("usb_device_type") == "Storage":
                            usb_name = info.get("usb_device_name", "USB Drive")
                            break
                    try:
                        obs = Observer()
                        handler = USBFileTransferHandler(self.agent, drive, usb_name)
                        obs.schedule(handler, drive, recursive=True)
                        obs.start()
                        self.agent._usb_drive_watchers[drive] = obs
                        print(f"  USB drive watcher started: {drive}")
                    except Exception as e:
                        print(f"  Failed to watch USB drive {drive}: {e}")

        # Stop watchers for drives no longer present
        for drive in list(self.agent._usb_drive_watchers.keys()):
            if drive not in current_drives:
                obs = self.agent._usb_drive_watchers.pop(drive, None)
                if obs:
                    try:
                        obs.stop()
                        obs.join(timeout=5)
                        print(f"  USB drive watcher stopped: {drive}")
                    except Exception:
                        pass

    def check(self):
        if self.wmi_obj:
            self._scan_devices(initial=False)
        else:
            self._scan_devices_fallback(initial=False)


# =========================
# BROWSER URL EXTRACTOR
# =========================
class BrowserURLExtractor:
    """Extract real URLs from browser history databases (Chrome, Edge, Firefox)."""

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

    def __init__(self):
        self._last_urls = {}  # browser_key -> (url, title)
        self._last_searches = {}  # browser -> last search query
        self._seen_visit_ids = {}  # browser_key -> set of visit_ids already reported
        self._browser_paths = self._discover_browsers()

    def _discover_browsers(self):
        paths = {}
        # Chromium-based browsers: scan all profiles (Default, Profile 1, Profile 2, …)
        chromium_browsers = {
            "chrome": os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\User Data"),
            "edge": os.path.expandvars(r"%LOCALAPPDATA%\Microsoft\Edge\User Data"),
            "brave": os.path.expandvars(r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\User Data"),
        }
        for browser, user_data in chromium_browsers.items():
            if not os.path.isdir(user_data):
                continue
            for entry in os.listdir(user_data):
                if entry == "Default" or entry.startswith("Profile "):
                    hist = os.path.join(user_data, entry, "History")
                    if os.path.isfile(hist):
                        key = f"{browser}_{entry}" if entry != "Default" else browser
                        paths[key] = (browser, hist)
        # Firefox — find all profiles
        ff_profiles = os.path.expandvars(r"%APPDATA%\Mozilla\Firefox\Profiles")
        if os.path.isdir(ff_profiles):
            for folder in os.listdir(ff_profiles):
                places = os.path.join(ff_profiles, folder, "places.sqlite")
                if os.path.isfile(places):
                    key = f"firefox_{folder}"
                    paths[key] = ("firefox", places)
        return paths

    def get_new_urls(self):
        """Return list of (browser, url, title) for URLs visited since last check.
        Uses visit IDs (Chromium) or visit timestamps (Firefox) for accurate dedup
        so revisits to the same URL are properly captured.
        """
        results = []
        if not HAS_SQLITE:
            return results

        for browser_key, (browser, db_path) in self._browser_paths.items():
            try:
                tmp = os.path.join(os.environ.get("TEMP", "/tmp"), f"_monisys_{browser_key}_hist")
                shutil.copy2(db_path, tmp)

                conn = sqlite3.connect(tmp)
                conn.text_factory = str
                cur = conn.cursor()

                if browser in ("chrome", "edge", "brave"):
                    # Use visits table joined with urls for accurate per-visit tracking
                    cur.execute(
                        "SELECT v.id, u.url, u.title FROM visits v "
                        "JOIN urls u ON v.url = u.id "
                        "ORDER BY v.visit_time DESC LIMIT 20"
                    )
                    rows = cur.fetchall()
                    conn.close()
                    try:
                        os.remove(tmp)
                    except Exception:
                        pass

                    seen = self._seen_visit_ids.get(browser_key, set())
                    for visit_id, url, title in rows:
                        if not url or visit_id in seen:
                            continue
                        seen.add(visit_id)
                        results.append((browser, url, title or ""))
                    # Keep seen set from growing unbounded
                    if len(seen) > 500:
                        seen = set(list(seen)[-200:])
                    self._seen_visit_ids[browser_key] = seen

                elif browser == "firefox":
                    cur.execute(
                        "SELECT h.id, p.url, p.title FROM moz_historyvisits h "
                        "JOIN moz_places p ON h.place_id = p.id "
                        "ORDER BY h.visit_date DESC LIMIT 20"
                    )
                    rows = cur.fetchall()
                    conn.close()
                    try:
                        os.remove(tmp)
                    except Exception:
                        pass

                    seen = self._seen_visit_ids.get(browser_key, set())
                    for visit_id, url, title in rows:
                        if not url or visit_id in seen:
                            continue
                        seen.add(visit_id)
                        results.append((browser, url, title or ""))
                    if len(seen) > 500:
                        seen = set(list(seen)[-200:])
                    self._seen_visit_ids[browser_key] = seen

            except Exception:
                pass

        return results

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

    def get_new_searches(self):
        """Return list of (browser, query, engine) for new search queries."""
        results = []
        if not HAS_SQLITE:
            return results

        for browser_key, (browser, db_path) in self._browser_paths.items():
            try:
                tmp = os.path.join(os.environ.get("TEMP", "/tmp"), f"_monisys_{browser_key}_search")
                shutil.copy2(db_path, tmp)

                conn = sqlite3.connect(tmp)
                conn.text_factory = str
                cur = conn.cursor()

                if browser in ("chrome", "edge", "brave"):
                    cur.execute("SELECT url, title FROM urls ORDER BY last_visit_time DESC LIMIT 10")
                elif browser == "firefox":
                    cur.execute("SELECT url, title FROM moz_places ORDER BY last_visit_date DESC LIMIT 10")

                rows = cur.fetchall()
                conn.close()

                try:
                    os.remove(tmp)
                except Exception:
                    pass

                for url, title in rows:
                    if not url:
                        continue
                    query, engine = self._extract_search_query(url)
                    if query:
                        last = self._last_searches.get(browser_key)
                        if last == query:
                            break
                        self._last_searches[browser_key] = query
                        results.append((browser, query, engine or "unknown"))
                        break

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
# LOCK/UNLOCK DETECTOR
# =========================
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
            # Screen just locked
            self._was_locked = True
            self._lock_start = time.time()
            self.agent.add_event("lock", {
                "action": "locked",
                "message": "Screen locked"
            })
        elif not is_locked and self._was_locked:
            # Screen just unlocked
            duration = int(time.time() - self._lock_start) if self._lock_start else 0
            self._was_locked = False
            self._lock_start = None
            self.agent.add_event("unlock", {
                "action": "unlocked",
                "lock_duration": duration,
                "message": f"Screen unlocked after {duration}s"
            })


# =========================
# MAIN AGENT
# =========================
class MonitoringAgent:
    def __init__(self, config_path="config.json"):
        # utf-8-sig transparently strips a UTF-8 BOM if present (e.g. from Windows
        # PowerShell 5.1's `Out-File -Encoding utf8`, which adds one by default) and
        # behaves identically to plain utf-8 otherwise — a bare open() here would use
        # the OS locale encoding on Windows and choke on a BOM with a confusing
        # "Expecting value: line 1 column 1" JSONDecodeError.
        with open(config_path, encoding="utf-8-sig") as f:
            self.config = json.load(f)

        # Resolve "auto" username to the current logged-in Windows user
        if self.config.get("username", "").lower() == "auto":
            try:
                self.config["username"] = os.environ.get("USERNAME") or os.getlogin()
            except Exception:
                self.config["username"] = "unknown"
            print(f"  Auto-resolved username: {self.config['username']}")

        self.events = []
        self._lock = threading.Lock()
        self._last_app = None
        self._last_url = None
        self._last_screenshot = 0
        self._priority_flush = False
        self._last_send_attempt = 0.0
        self._usb_drive_watchers = {}  # drive_letter -> Observer

        # Idle detector
        self.idle_detector = IdleDetector(
            threshold=self.config.get("idle_threshold", 300)
        )

        # Session tracker
        self.session_tracker = SessionTracker(self)

        # Lock/unlock detector
        self.lock_detector = LockDetector(self)

        # Browser URL extractor
        self.browser_extractor = BrowserURLExtractor() if HAS_SQLITE else None

        # File watcher
        self._observer = None
        self._file_handler = None
        if HAS_WATCHDOG and self.config.get("monitor_files", True):
            self._observer = Observer()
            self._file_handler = FileChangeHandler(self)
            # Collect configured paths + auto-include Downloads and Desktop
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
            # watchdog's backend walks the whole directory tree synchronously inside
            # Observer.start(), and a slow/unresponsive path (a laggy mapped network
            # drive in file_watch_paths) can block that call for a very long time —
            # which would otherwise hang __init__ before the agent ever gets to run()
            # and starts sending heartbeats/events at all.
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

        # USB monitor
        self.usb_monitor = USBMonitor(self) if self.config.get("monitor_usb", True) else None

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
            # Check per-device scope: if target_device_ids is set, only apply to those devices
            targets = rule.get("target_device_ids") or []
            if targets and device_id not in targets:
                continue
            rule_vid = (rule.get("vendor_id") or "").upper()
            rule_pid = (rule.get("product_id") or "").upper()
            rule_serial = (rule.get("serial_number") or "").upper()
            # Match: all non-empty rule fields must match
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
        if not self.usb_monitor:
            return
        for dev_id, info in list(self.usb_monitor._known_devices.items()):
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
                # Attempt to eject/disable the USB device on Windows
                self._eject_usb_device(info)

    def _eject_usb_device(self, device_info):
        """Attempt to eject a USB storage device on Windows."""
        device_type = device_info.get("usb_device_type", "")
        device_name = device_info.get("usb_device_name", "Unknown")
        if device_type == "Storage":
            # Try to eject removable drives using mountvol
            try:
                import subprocess
                for drive in self.usb_monitor._get_usb_drive_letters():
                    subprocess.run(
                        ["mountvol", drive, "/P"],
                        capture_output=True, timeout=10
                    )
                    print(f"  Ejected USB drive: {drive} ({device_name})")
            except Exception as e:
                print(f"  Eject failed: {e}")
        # For non-storage devices, attempt to disable via pnputil (requires admin)
        try:
            import subprocess
            vid = device_info.get("vendor_id", "")
            pid = device_info.get("product_id", "")
            if vid and pid:
                instance_id = f"USB\\VID_{vid}&PID_{pid}"
                subprocess.run(
                    ["pnputil", "/disable-device", instance_id],
                    capture_output=True, timeout=10
                )
                print(f"  Disabled USB device: {instance_id}")
        except Exception as e:
            print(f"  Device disable failed: {e}")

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
            # Remember recently-reported paths so the optional baseline
            # re-scan (see check_share_baselines) doesn't double-report a
            # change the real-time watcher already caught.
            if event_type == "file" and data.get("path"):
                self._recent_file_event_paths[data["path"]] = time.time()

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

    def collect_search_queries(self):
        """Collect search queries typed in browser search/URL bars."""
        if self.browser_extractor:
            for browser, query, engine in self.browser_extractor.get_new_searches():
                self.add_event("search_query", {
                    "query": query,
                    "browser": browser,
                    "engine": engine,
                    "message": f"Searched ({engine}): {query[:80]}"
                })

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
            ".exe", ".msi", ".msix", ".appx",
        }
        OPENER_PROCESSES = {
            "winword.exe", "excel.exe", "powerpnt.exe", "acrord32.exe",
            "acrobat.exe", "notepad.exe", "notepad++.exe", "code.exe",
            "wordpad.exe", "mspaint.exe", "photos.exe", "vlc.exe",
            "wmplayer.exe", "foxitreader.exe", "sumatrapdf.exe",
            "libreoffice.exe", "soffice.exe", "onenote.exe",
            # Adobe Creative Cloud apps
            "photoshop.exe", "illustrator.exe", "afterfx.exe",
            "premiere pro.exe", "premierepro.exe",
            "indesign.exe", "lightroom.exe", "lightroomclassic.exe",
            "animate.exe", "audition.exe", "mediaencoder.exe",
            "bridge.exe", "xd.exe",
            # Foundry apps
            "nuke.exe", "nukex.exe", "nukestudio.exe", "hiero.exe",
            "hieroplayer.exe", "mari.exe", "katana.exe", "modo.exe",
            "cara vr.exe",
            # Autodesk apps
            "maya.exe", "3dsmax.exe", "autocad.exe", "revit.exe",
            "inventor.exe", "fusion360.exe", "mudbox.exe",
            "motionbuilder.exe", "flame.exe", "smoke.exe",
            "recap.exe", "navisworks.exe",
        }
        # Friendly names for processes
        FRIENDLY_NAMES = {
            "photoshop.exe": "Photoshop",
            "illustrator.exe": "Illustrator",
            "afterfx.exe": "After Effects",
            "premiere pro.exe": "Premiere Pro",
            "premierepro.exe": "Premiere Pro",
            "indesign.exe": "InDesign",
            "lightroom.exe": "Lightroom",
            "lightroomclassic.exe": "Lightroom Classic",
            "animate.exe": "Animate",
            "audition.exe": "Audition",
            "mediaencoder.exe": "Media Encoder",
            "bridge.exe": "Bridge",
            "xd.exe": "Adobe XD",
            "winword.exe": "Word",
            "excel.exe": "Excel",
            "powerpnt.exe": "PowerPoint",
            "acrord32.exe": "Acrobat Reader",
            "acrobat.exe": "Acrobat",
            "onenote.exe": "OneNote",
            "code.exe": "VS Code",
            "notepad++.exe": "Notepad++",
            # Foundry
            "nuke.exe": "Nuke",
            "nukex.exe": "NukeX",
            "nukestudio.exe": "Nuke Studio",
            "hiero.exe": "Hiero",
            "hieroplayer.exe": "HieroPlayer",
            "mari.exe": "Mari",
            "katana.exe": "Katana",
            "modo.exe": "Modo",
            "cara vr.exe": "Cara VR",
            # Autodesk
            "maya.exe": "Maya",
            "3dsmax.exe": "3ds Max",
            "autocad.exe": "AutoCAD",
            "revit.exe": "Revit",
            "inventor.exe": "Inventor",
            "fusion360.exe": "Fusion 360",
            "mudbox.exe": "Mudbox",
            "motionbuilder.exe": "MotionBuilder",
            "flame.exe": "Flame",
            "smoke.exe": "Smoke",
            "recap.exe": "ReCap",
            "navisworks.exe": "Navisworks",
        }
        # Paths to skip — browser internals, system caches, etc.
        NOISY_PATH_FRAGMENTS = {
            "\\programdata\\", "\\program files",
            "\\windows\\", "\\cache\\", "\\leveldb\\",
            "\\local storage\\", "\\session storage\\", "\\code cache\\",
            "\\gpu cache\\", "\\service worker\\", "\\extensions\\",
            "\\crashpad\\", "\\blob_storage\\",
        }
        # AppData sub-paths that are always noise (temp files, diagnostics)
        APPDATA_NOISE = {
            "\\temp\\", "\\diagnostics\\", "\\cache\\",
            "\\blob_storage\\", "\\crashpad\\",
        }
        try:
            now = time.time()
            # Clean old entries (older than 5 minutes)
            self._known_open_files = {
                k: v for k, v in self._known_open_files.items()
                if now - v < 300
            }
            for proc in psutil.process_iter(["name", "open_files", "cmdline"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if pname not in OPENER_PROCESSES:
                        continue
                    friendly = FRIENDLY_NAMES.get(pname, pname.replace(".exe", ""))
                    found_paths = []

                    # Strategy 1: Check command-line arguments for document paths
                    # This catches the REAL file path (e.g. C:\Users\X\Documents\report.xlsx)
                    cmdline = proc.info.get("cmdline") or []
                    for arg in cmdline[1:]:  # skip executable itself
                        arg = arg.strip().strip('"').strip("'")
                        if not arg or arg.startswith("-") or arg.startswith("/"):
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
                        # Skip general noisy paths
                        if any(frag in fpath_lower for frag in NOISY_PATH_FRAGMENTS):
                            continue
                        # For AppData paths, only skip known noise sub-dirs
                        if "\\appdata\\" in fpath_lower:
                            if any(noise in fpath_lower for noise in APPDATA_NOISE):
                                continue
                            # Also skip random hex-named temp files (Office internals)
                            basename = os.path.basename(fpath)
                            name_no_ext = os.path.splitext(basename)[0]
                            if len(name_no_ext) == 8 and all(c in "0123456789abcdefABCDEF" for c in name_no_ext):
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
        
        Three detection layers:
        1. open_files — catches files currently held open by a browser
        2. cmdline scanning — catches file paths passed as arguments (drag-and-drop, file picker)
        3. /proc fd scanning (fallback) — catches short-lived file handles
        """
        if not hasattr(self, '_known_uploads'):
            self._known_uploads = {}  # path -> timestamp
        if not hasattr(self, '_upload_mtimes'):
            self._upload_mtimes = {}  # path -> mtime (detect re-uploads of same file)

        BROWSER_PROCS = {
            "chrome.exe", "firefox.exe", "msedge.exe", "brave.exe",
            "opera.exe", "vivaldi.exe", "chromium.exe", "arc.exe",
            "librewolf.exe", "waterfox.exe", "floorp.exe",
        }
        # Accept any file extension — don't restrict to a whitelist.
        # Instead, only skip known system/binary extensions.
        SKIP_EXTENSIONS = {
            ".dll", ".sys", ".exe", ".msi", ".dat", ".log", ".etl",
            ".pf", ".db", ".sqlite", ".journal", ".wal", ".shm",
            ".lock", ".pid", ".tmp", ".crdownload", ".part", ".partial",
            ".lnk", ".ini", ".manifest",
        }
        # Paths that indicate system/internal files, not user uploads
        SKIP_PATH_FRAGMENTS = {
            "\\appdata\\", "\\programdata\\", "\\windows\\", "\\program files",
            "\\$recycle.bin\\", "\\system volume information\\",
            "\\.git\\", "\\node_modules\\", "\\.vscode\\", "\\.idea\\",
            "\\cache\\", "\\caches\\", "\\code cache\\",
            "\\extensions\\", "\\local storage\\", "\\session storage\\",
            "\\service worker\\", "\\gpucache\\", "\\shadercache\\",
        }
        # User directories where uploads commonly originate
        USER_DIRS = set()
        try:
            home = os.path.expanduser("~")
            for d in ["Documents", "Desktop", "Downloads", "Pictures", "Videos", "Music", "OneDrive"]:
                p = os.path.join(home, d)
                if os.path.isdir(p):
                    USER_DIRS.add(os.path.normcase(p).lower())
        except Exception:
            pass

        try:
            now = time.time()
            # Expire old entries (10 min)
            self._known_uploads = {
                k: v for k, v in self._known_uploads.items()
                if now - v < 600
            }

            candidates = []  # list of (fpath, browser_name)

            for proc in psutil.process_iter(["name", "open_files", "cmdline"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if pname not in BROWSER_PROCS:
                        continue
                    browser = pname.replace(".exe", "")

                    # Layer 1: open file handles
                    open_files = proc.info.get("open_files") or []
                    for f in open_files:
                        candidates.append((f.path, browser))

                    # Layer 2: command-line arguments (file paths)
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

                    norm = os.path.normcase(fpath).lower()

                    # Skip system/internal paths
                    if any(frag in norm for frag in SKIP_PATH_FRAGMENTS):
                        continue

                    # Must be in a known user directory (prevents false positives)
                    if USER_DIRS and not any(norm.startswith(ud) for ud in USER_DIRS):
                        continue

                    # Dedup: skip if we already reported this exact file recently
                    # Unless mtime changed (re-upload of modified file)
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

    def collect_web_activity(self):
        """Collect browser URLs via history DB extraction + window title fallback.
        Tracks full URL, page title, domain, browser name, and active browsing time.
        """
        from urllib.parse import urlparse

        # Helper to extract clean domain
        def _domain(url):
            try:
                h = urlparse(url).hostname or ""
                return h.lower().removeprefix("www.")
            except Exception:
                return ""

        # ── Method 1: Direct browser history extraction (accurate URLs) ──
        if self.browser_extractor:
            for browser, url, title in self.browser_extractor.get_new_urls():
                domain = _domain(url)
                self.add_event("web_activity", {
                    "url": url,
                    "domain": domain,
                    "title": title,
                    "browser": browser,
                    "action": "page_visit",
                    "message": f"Visited: {domain or url[:60]}"
                })

                # Track active time per domain
                if not hasattr(self, '_web_time_tracker'):
                    self._web_time_tracker = {}  # domain -> {"start": ts, "total": secs, "url": str, "title": str, "browser": str}
                now = time.time()
                # Flush previous domain's time
                for prev_domain, info in list(self._web_time_tracker.items()):
                    if prev_domain != domain and info.get("start"):
                        elapsed = int(now - info["start"])
                        if elapsed > 0 and elapsed < 3600:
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
                # Start or update current domain
                if domain not in self._web_time_tracker:
                    self._web_time_tracker[domain] = {"start": now, "total": 0, "url": url, "title": title, "browser": browser}
                else:
                    entry = self._web_time_tracker[domain]
                    entry["start"] = now
                    entry["url"] = url
                    entry["title"] = title
                    entry["browser"] = browser

        # ── Method 2: Window title fallback for active browser ──
        if HAS_WIN32:
            try:
                hwnd = win32gui.GetForegroundWindow()
                title = win32gui.GetWindowText(hwnd)
                _, pid = win32process.GetWindowThreadProcessId(hwnd)
                proc = psutil.Process(pid)
                name = proc.name().lower()
                browser_map = {"chrome": "chrome", "msedge": "edge", "firefox": "firefox", "brave": "brave", "opera": "opera"}
                detected_browser = None
                for key, bname in browser_map.items():
                    if key in name:
                        detected_browser = bname
                        break
                if detected_browser and title and title != self._last_url and len(title) > 3:
                    self.add_event("web_activity", {
                        "title": title,
                        "browser": detected_browser,
                        "action": "window_title",
                        "message": f"Browsing: {title[:80]}"
                    })
                    self._last_url = title
            except:
                pass

    def collect_installer_activity(self):
        """Detect running installer/uninstaller processes and registry-based uninstalls."""
        if not hasattr(self, '_known_installers'):
            self._known_installers = {}  # pid -> info
        if not hasattr(self, '_known_installed_apps'):
            self._known_installed_apps = None  # set of (name, version) from registry

        INSTALLER_PROCESSES = {
            "msiexec.exe", "setup.exe", "install.exe", "uninstall.exe",
            "uninst.exe", "unins000.exe", "unins001.exe",
            "installer.exe", "update.exe", "updater.exe",
        }
        INSTALLER_KEYWORDS = [
            "install", "setup", "uninstall", "uninst", "msiexec",
            "deploy", "patch", "hotfix",
        ]
        UNINSTALL_KEYWORDS = ["uninstall", "uninst", "/x", "remove", "modify"]
        NOISY_INSTALLER_PATHS = {
            "\\windows\\", "\\winsxs\\", "\\servicing\\",
            "\\microsoft\\edge\\", "\\google\\update\\",
        }

        # --- Method 1: Process-based detection ---
        try:
            now = time.time()
            self._known_installers = {
                k: v for k, v in self._known_installers.items()
                if now - v["ts"] < 600
            }
            for proc in psutil.process_iter(["pid", "name", "exe", "cmdline", "status"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    pid = proc.info.get("pid")
                    exe_path = (proc.info.get("exe") or "").lower()
                    cmdline = proc.info.get("cmdline") or []
                    cmdline_str = " ".join(cmdline).lower()

                    is_installer = pname in INSTALLER_PROCESSES
                    if not is_installer:
                        is_installer = any(kw in pname for kw in INSTALLER_KEYWORDS)
                    if not is_installer:
                        is_installer = any(arg.lower().endswith(".msi") for arg in cmdline)
                    if not is_installer:
                        is_installer = any(kw in cmdline_str for kw in INSTALLER_KEYWORDS)

                    if not is_installer:
                        continue

                    if any(frag in exe_path for frag in NOISY_INSTALLER_PATHS):
                        continue

                    if pid in self._known_installers:
                        continue
                    self._known_installers[pid] = {"ts": now}

                    is_uninstall = any(kw in cmdline_str for kw in UNINSTALL_KEYWORDS)
                    action = "uninstall" if is_uninstall else "install"

                    target = pname
                    for arg in cmdline:
                        if arg.lower().endswith(".msi") or arg.lower().endswith(".exe"):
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

        # --- Method 2: Registry snapshot diff (catches Control Panel / Settings uninstalls) ---
        try:
            import winreg
            current_apps = set()
            reg_paths = [
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
                (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
                (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
            ]
            for hive, path in reg_paths:
                try:
                    key = winreg.OpenKey(hive, path)
                    i = 0
                    while True:
                        try:
                            subkey_name = winreg.EnumKey(key, i)
                            subkey = winreg.OpenKey(key, subkey_name)
                            try:
                                name = winreg.QueryValueEx(subkey, "DisplayName")[0]
                                version = ""
                                try:
                                    version = winreg.QueryValueEx(subkey, "DisplayVersion")[0]
                                except (FileNotFoundError, OSError):
                                    pass
                                if name:
                                    current_apps.add((name, version))
                            except (FileNotFoundError, OSError):
                                pass
                            winreg.CloseKey(subkey)
                            i += 1
                        except OSError:
                            break
                    winreg.CloseKey(key)
                except (FileNotFoundError, OSError):
                    continue

            if self._known_installed_apps is not None:
                # Detect newly installed apps
                new_apps = current_apps - self._known_installed_apps
                for name, version in new_apps:
                    label = f"{name} {version}".strip() if version else name
                    self.add_event("app_install", {
                        "action": "install",
                        "installer": "windows_registry",
                        "target": label,
                        "message": f"Installed: {label}",
                    })

                # Detect uninstalled apps
                removed_apps = self._known_installed_apps - current_apps
                for name, version in removed_apps:
                    label = f"{name} {version}".strip() if version else name
                    self.add_event("app_install", {
                        "action": "uninstall",
                        "installer": "windows_registry",
                        "target": label,
                        "message": f"Uninstalled: {label}",
                    })

            self._known_installed_apps = current_apps
        except Exception:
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

    def collect_lock_state(self):
        """Check for screen lock/unlock transitions."""
        self.lock_detector.check()

    def _is_screen_locked(self):
        """Check if the screen is locked, on screensaver, or at the login screen."""
        try:
            # Check if the workstation is locked
            user32 = ctypes.windll.User32
            # OpenInputDesktop returns NULL if the input desktop is the secure (login/lock) desktop
            hdesk = user32.OpenInputDesktop(0, False, 0x0100)  # DESKTOP_READOBJECTS
            if not hdesk:
                return True
            user32.CloseDesktop(hdesk)

            # Check if screensaver is running
            saver_running = ctypes.c_int(0)
            user32.SystemParametersInfoW(0x0072, 0, ctypes.byref(saver_running), 0)  # SPI_GETSCREENSAVERRUNNING
            if saver_running.value:
                return True

            # Check if LogonUI.exe is running (lock/login screen)
            for proc in psutil.process_iter(['name']):
                if proc.info['name'] and proc.info['name'].lower() == 'logonui.exe':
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
        # Skip screenshots on screensaver, lock screen, or login screen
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
        except Exception as e:
            print(f"  Screenshot error: {e}")

    def check_for_update(self):
        """Check server for agent updates and notify."""
        try:
            os_type = "windows"
            resp = requests.get(
                self.config["server_url"],
                params={"action": "check_update", "version": AGENT_VERSION, "os": os_type},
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
                return False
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
            "company_id": self.config.get("company_id"),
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
                    timeout=self.config.get("request_timeout", 60)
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

    def _heartbeat_worker(self, interval):
        """Send heartbeat and flush in a dedicated thread so device status stays alive even if other collectors stall."""
        while True:
            try:
                self.collect_heartbeat()
                now = time.time()
                if self.should_send_events(now):
                    self._last_send_attempt = now
                    if self.send_events():
                        with self._lock:
                            self._priority_flush = False
            except Exception as heartbeat_err:
                print(f"[HEARTBEAT ERR] {heartbeat_err}")
            time.sleep(interval)

    def run(self):
        print(f"MoniSys Monitoring Agent v{AGENT_VERSION}")
        print(f"  Device:     {self.config['device_id']}")
        print(f"  User:       {self.config['username']}")
        print(f"  Server:     {self.config['server_url']}")
        print(f"  USB:        {'ON' if self.usb_monitor else 'OFF'}")
        print(f"  Files:      {'ON' if self._observer else 'OFF'}")
        print(f"  Browser:    {'ON' if self.browser_extractor else 'OFF'}")
        if not HAS_PIL:
            screenshot_status = "OFF (Pillow not installed — pip install Pillow)"
        elif not self.config.get("monitor_screenshots", True):
            screenshot_status = "OFF (disabled in config)"
        else:
            screenshot_status = f"ON (every {self.config.get('screenshot_interval', 300)}s, skipped while screen is locked)"
        print(f"  Screenshots: {screenshot_status}")
        print(f"  Idle:       {self.config.get('idle_threshold', 300)}s threshold")
        print(f"  Sessions:   ON")
        print()

        usb_interval = max(1, int(self.config.get("usb_check_interval", 2)))
        hb_interval = max(1, int(self.config.get("heartbeat_interval", 60)))
        idle_interval = max(5, int(self.config.get("idle_check_interval", 15)))
        session_interval = max(10, int(self.config.get("session_check_interval", 30)))
        loop_sleep = min(1.0, float(self.config.get("poll_interval", 1)))
        update_check_interval = 3600

        last_usb = 0.0
        last_idle = 0.0
        last_session = 0.0
        last_search = 0.0
        last_update_check = 0.0
        search_interval = max(5, int(self.config.get("search_check_interval", 10)))
        file_open_interval = max(3, int(self.config.get("file_open_check_interval", 5)))
        last_file_open = 0.0
        last_baseline_check = 0
        baseline_check_interval = 15  # coordinator tick; each share's own scan_interval_seconds governs actual scan cadence

        self.check_for_update()

        heartbeat_thread = threading.Thread(target=self._heartbeat_worker, args=(hb_interval,), daemon=True)
        heartbeat_thread.start()

        try:
            while True:
                now = time.time()
                try:
                    self.collect_app_usage()
                    self.collect_web_activity()

                    if now - last_search >= search_interval:
                        self.collect_search_queries()
                        last_search = now

                    self.collect_screenshot()

                    if now - last_idle >= idle_interval:
                        self.collect_idle()
                        self.collect_lock_state()
                        last_idle = now

                    if now - last_session >= session_interval:
                        self.collect_session()
                        last_session = now

                    if now - last_file_open >= file_open_interval:
                        self.collect_file_opens()
                        self.collect_browser_uploads()
                        self.collect_installer_activity()
                        last_file_open = now

                    if self.usb_monitor and now - last_usb >= usb_interval:
                        self.usb_monitor.check()
                        self.enforce_usb_blocklist()
                        last_usb = now

                    if now - self._last_blocklist_fetch >= self._blocklist_fetch_interval:
                        self.fetch_usb_blocklist()
                        self._last_blocklist_fetch = now

                    if now - self._last_share_fetch >= self._share_fetch_interval:
                        self.fetch_monitored_shares()
                        self._last_share_fetch = now

                    if now - last_baseline_check >= baseline_check_interval:
                        self.check_share_baselines()
                        last_baseline_check = now

                    if now - last_update_check >= update_check_interval:
                        self.check_for_update()
                        last_update_check = now

                    if self.should_send_events(now):
                        self._last_send_attempt = now
                        if self.send_events():
                            with self._lock:
                                self._priority_flush = False
                except Exception as loop_err:
                    import traceback
                    print(f"[LOOP ERR] {loop_err}")
                    traceback.print_exc()

                time.sleep(loop_sleep)
        except KeyboardInterrupt:
            print("Agent stopped.")
        finally:
            if self._observer:
                self._observer.stop()
                self._observer.join()
            for drive, obs in list(self._usb_drive_watchers.items()):
                try:
                    obs.stop()
                    obs.join(timeout=5)
                except Exception:
                    pass
            self._usb_drive_watchers.clear()


if __name__ == "__main__":
    agent = MonitoringAgent()
    agent.run()