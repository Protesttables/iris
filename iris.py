"""
Launch Iris (release tracker + review desk) in a native desktop window.

Run: python iris.py   (or double-click "Launch Iris.vbs")
"""

from __future__ import annotations

# pythonw has no console, so a failed launch is otherwise silent. Record every
# launch and any startup crash in iris-launch.log next to this file.
import datetime as _dt, os as _os, sys as _sys, time as _t0mod, traceback as _tb
_T0 = _t0mod.time()
_LAUNCH_LOG = _os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'iris-launch.log')


def _launch_log(text: str) -> None:
    try:
        with open(_LAUNCH_LOG, 'a', encoding='utf-8') as handle:
            handle.write(f"[{_dt.datetime.now():%Y-%m-%d %H:%M:%S}] {text}\n")
    except OSError:
        pass


def _log_crash(exc_type, exc, tb) -> None:
    _launch_log('Iris failed to start:\n' + ''.join(_tb.format_exception(exc_type, exc, tb)))


_sys.excepthook = _log_crash


def _boot_mark(label: str) -> None:
    _launch_log(f'boot +{_t0mod.time() - _T0:.2f}s  {label}')


_launch_log(f'launch: {_sys.executable}')

import argparse
import json
import os
import sys
import subprocess
import threading
import time
from contextlib import closing
from pathlib import Path
from socket import socket
from typing import Any

from flask import jsonify, request
from werkzeug.serving import make_server

from app import DB_PATH, app
from library_scan import run_library_scan
_boot_mark('python imports done')


APP_TITLE = "Iris Studio"
WINDOW_WIDTH = 1420
WINDOW_HEIGHT = 920
WINDOW_MIN_WIDTH = 1100
WINDOW_MIN_HEIGHT = 720
WINDOW_STATE_PATH = Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Iris' / 'window-state.json'
LEGACY_WINDOW_STATE_PATH = Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Song Foundry' / 'window-state.json'


APP_ID = 'Devan.Iris.ReleaseTracker'
APP_DIR = Path(__file__).resolve().parent
ICON_PATH = APP_DIR / 'iris.ico'
LAUNCHER_PATH = APP_DIR / 'Iris.exe'


# ── In-app refresh: the toolbar button reloads the page, or restarts Iris when
# Python files changed since launch (backend edits only load on a fresh process).
_STARTED_AT = time.time()
_WINDOW_STATE_REF: dict[str, Any] = {}
app.config['TEMPLATES_AUTO_RELOAD'] = True
app.jinja_env.auto_reload = True


@app.after_request
def _revalidate_static(response):
    if request.path.startswith('/static/'):
        response.headers['Cache-Control'] = 'no-cache'
    return response


def _python_changed() -> bool:
    try:
        return max(path.stat().st_mtime for path in APP_DIR.glob('*.py')) > _STARTED_AT
    except (OSError, ValueError):
        return False


@app.route('/api/app/status')
def _app_status():
    return jsonify({'python_changed': _python_changed()})


@app.route('/api/app/boot-mark', methods=['POST'])
def _app_boot_mark():
    label = str((request.get_json(silent=True) or {}).get('label', ''))[:120]
    _boot_mark('page: ' + label)
    return jsonify({'ok': True})


@app.route('/api/app/restart', methods=['POST'])
def _app_restart():
    def restart() -> None:
        time.sleep(0.4)
        try:
            state = _WINDOW_STATE_REF.get('ref')
            if state:
                save_window_state(state)
            launch = [sys.executable] if getattr(sys, 'frozen', False) else [sys.executable, str(APP_DIR / 'iris.py')]
            launch.append('--no-sync')
            flags = 0x00000008 | 0x00000200 | 0x08000000 if os.name == 'nt' else 0
            # A short-lived helper waits for this process to release the window, then starts Iris again.
            helper = 'import subprocess,sys,time;time.sleep(1.5);subprocess.Popen(sys.argv[2:],cwd=sys.argv[1])'
            subprocess.Popen([sys.executable, '-c', helper, str(APP_DIR), *launch], cwd=str(APP_DIR), creationflags=flags, close_fds=True)
        except Exception as exc:
            _launch_log(f'restart failed: {exc!r}')
            return
        os._exit(0)
    threading.Thread(target=restart, name='iris-restart', daemon=True).start()
    return jsonify({'ok': True})


def set_taskbar_identity() -> None:
    """Give Iris its own taskbar button instead of grouping under pythonw.exe.

    Must run before any window exists."""
    if os.name != 'nt':
        return
    try:
        import ctypes
        ctypes.WinDLL('shell32').SetCurrentProcessExplicitAppUserModelID(APP_ID)
    except Exception as exc:
        _launch_log(f'taskbar id unavailable: {exc!r}')


def _iris_window_handles() -> list[int]:
    """Top-level visible windows in this process titled Iris."""
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL('user32')   # private handle: argtypes here can't leak into pywebview
    pid = os.getpid()
    found: list[int] = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _lparam):
        if not hwnd:
            return True
        handle = wintypes.HWND(hwnd)
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(handle, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(handle):
            title = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(handle, title, 256)
            if title.value == APP_TITLE:
                found.append(int(hwnd))
        return True

    user32.EnumWindows(visit, 0)
    return found


def _set_window_icon(hwnd: int) -> None:
    import ctypes
    from ctypes import c_int, c_uint, c_void_p, c_wchar_p
    user32 = ctypes.WinDLL('user32')   # private handle: argtypes here can't leak into pywebview
    user32.LoadImageW.argtypes = [c_void_p, c_wchar_p, c_uint, c_int, c_int, c_uint]
    user32.LoadImageW.restype = c_void_p
    user32.SendMessageW.argtypes = [c_void_p, c_uint, c_void_p, c_void_p]
    user32.SendMessageW.restype = c_void_p
    user32.SetClassLongPtrW.argtypes = [c_void_p, c_int, c_void_p]
    user32.SetClassLongPtrW.restype = c_void_p
    try:
        dpi = int(user32.GetDpiForWindow(c_void_p(hwnd))) or 96
    except Exception:
        dpi = 96
    big_px, small_px = round(32 * dpi / 96), round(16 * dpi / 96)
    IMAGE_ICON, LR_LOADFROMFILE = 1, 0x10
    big = user32.LoadImageW(None, str(ICON_PATH), IMAGE_ICON, big_px, big_px, LR_LOADFROMFILE)
    small = user32.LoadImageW(None, str(ICON_PATH), IMAGE_ICON, small_px, small_px, LR_LOADFROMFILE)
    WM_SETICON, ICON_SMALL, ICON_BIG = 0x0080, 0, 1
    if big:
        user32.SendMessageW(c_void_p(hwnd), WM_SETICON, c_void_p(ICON_BIG), c_void_p(big))
        user32.SetClassLongPtrW(c_void_p(hwnd), -14, c_void_p(big))     # GCLP_HICON
    if small:
        user32.SendMessageW(c_void_p(hwnd), WM_SETICON, c_void_p(ICON_SMALL), c_void_p(small))
        user32.SetClassLongPtrW(c_void_p(hwnd), -34, c_void_p(small))   # GCLP_HICONSM


def _set_relaunch_properties(hwnd: int) -> None:
    """So 'Pin to taskbar' on the running window pins Iris.exe with the Iris icon,
    not a bare pythonw.exe."""
    if not LAUNCHER_PATH.exists():
        return
    import ctypes
    import uuid
    from ctypes import POINTER, Structure, WINFUNCTYPE, byref, c_long, c_ubyte, c_ulong, c_ushort, c_void_p, c_wchar_p

    class GUID(Structure):
        _fields_ = [('Data1', c_ulong), ('Data2', c_ushort), ('Data3', c_ushort), ('Data4', c_ubyte * 8)]

    def guid(text: str) -> GUID:
        u = uuid.UUID(text)
        value = GUID(u.fields[0], u.fields[1], u.fields[2])
        value.Data4[:] = list(u.bytes[8:])
        return value

    class PROPERTYKEY(Structure):
        _fields_ = [('fmtid', GUID), ('pid', c_ulong)]

    class PROPVARIANT(Structure):   # 24 bytes on 64-bit: vt + 3 reserved + 16-byte union
        _fields_ = [('vt', c_ushort), ('r1', c_ushort), ('r2', c_ushort), ('r3', c_ushort),
                    ('value', c_wchar_p), ('pad', c_void_p)]

    fmtid = '9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3'   # System.AppUserModel.*
    VT_LPWSTR = 31
    ole32, shell32 = ctypes.WinDLL('ole32'), ctypes.WinDLL('shell32')
    ole32.CoInitialize(None)
    store = c_void_p()
    iid = guid('886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99')       # IID_IPropertyStore
    shell32.SHGetPropertyStoreForWindow.argtypes = [c_void_p, POINTER(GUID), POINTER(c_void_p)]
    if shell32.SHGetPropertyStoreForWindow(c_void_p(hwnd), byref(iid), byref(store)) != 0 or not store:
        return
    vtable = ctypes.cast(store, POINTER(POINTER(c_void_p))).contents
    set_value = WINFUNCTYPE(c_long, c_void_p, POINTER(PROPERTYKEY), POINTER(PROPVARIANT))(vtable[6])
    commit = WINFUNCTYPE(c_long, c_void_p)(vtable[7])
    release = WINFUNCTYPE(c_ulong, c_void_p)(vtable[2])
    try:
        for pid, text in (
            (2, f'"{LAUNCHER_PATH}"'),          # RelaunchCommand
            (4, APP_TITLE),                     # RelaunchDisplayNameResource
            (3, f'{LAUNCHER_PATH},0'),          # RelaunchIconResource
            (5, APP_ID),                        # ID (last)
        ):
            key = PROPERTYKEY(guid(fmtid), pid)
            var = PROPVARIANT(VT_LPWSTR, 0, 0, 0, text, None)
            set_value(store, byref(key), byref(var))
        commit(store)
    finally:
        release(store)


def brand_window() -> None:
    """Swap pywebview's inherited python icon for the Iris logo on the
    window, its taskbar button and Alt+Tab."""
    if os.name != 'nt' or not ICON_PATH.exists():
        return
    import time
    try:
        handles: list[int] = []
        for _ in range(20):
            handles = _iris_window_handles()
            if handles:
                break
            time.sleep(0.25)
        for hwnd in handles:
            _set_window_icon(hwnd)
            try:
                _set_relaunch_properties(hwnd)
            except Exception as exc:
                _launch_log(f'taskbar pin info unavailable: {exc!r}')
        if not handles:
            _launch_log('taskbar icon: Iris window not found')
    except Exception as exc:
        _launch_log(f'taskbar icon unavailable: {exc!r}')


def virtual_screen_bounds() -> tuple[int, int, int, int] | None:
    """Return the Windows virtual desktop, including negative monitor coordinates."""
    if os.name != 'nt':
        return None
    try:
        import ctypes
        user32 = ctypes.windll.user32
        return (
            int(user32.GetSystemMetrics(76)),  # SM_XVIRTUALSCREEN
            int(user32.GetSystemMetrics(77)),  # SM_YVIRTUALSCREEN
            int(user32.GetSystemMetrics(78)),  # SM_CXVIRTUALSCREEN
            int(user32.GetSystemMetrics(79)),  # SM_CYVIRTUALSCREEN
        )
    except Exception:
        return None


def normalize_window_state(
    value: object, bounds: tuple[int, int, int, int] | None = None
) -> dict[str, int | None]:
    """Keep a saved window usable after bad data or a monitor-layout change."""
    state = value if isinstance(value, dict) else {}

    def integer(name: str, default: int | None) -> int | None:
        candidate = state.get(name, default)
        return candidate if isinstance(candidate, int) and not isinstance(candidate, bool) else default

    width = max(WINDOW_MIN_WIDTH, integer('width', WINDOW_WIDTH) or WINDOW_WIDTH)
    height = max(WINDOW_MIN_HEIGHT, integer('height', WINDOW_HEIGHT) or WINDOW_HEIGHT)
    x = integer('x', None)
    y = integer('y', None)
    if bounds:
        left, top, screen_width, screen_height = bounds
        # A previous secondary-monitor position can be completely invisible
        # after displays are disconnected. Fall back to Windows' normal
        # placement in that case, while retaining a sensible saved size.
        if x is None or y is None or x + 160 < left or y + 120 < top or x > left + screen_width - 160 or y > top + screen_height - 120:
            x = None
            y = None
        width = min(width, max(WINDOW_MIN_WIDTH, screen_width))
        height = min(height, max(WINDOW_MIN_HEIGHT, screen_height))
    return {'width': width, 'height': height, 'x': x, 'y': y}


def load_window_state(path: Path = WINDOW_STATE_PATH, bounds: tuple[int, int, int, int] | None = None) -> dict[str, int | None]:
    for candidate in (path, LEGACY_WINDOW_STATE_PATH):  # fall back to the Song Foundry window size once
        try:
            with candidate.open('r', encoding='utf-8') as state_file:
                return normalize_window_state(json.load(state_file), bounds)
        except (OSError, ValueError, TypeError):
            continue
    return normalize_window_state({}, bounds)


def save_window_state(state: dict[str, int | None], path: Path = WINDOW_STATE_PATH) -> None:
    """Atomically persist the most recent usable location and size."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = path.with_suffix(path.suffix + '.tmp')
        with temp_path.open('w', encoding='utf-8') as state_file:
            json.dump(normalize_window_state(state, virtual_screen_bounds()), state_file)
        temp_path.replace(path)
    except OSError as exc:
        print(f"Window position: could not save ({exc})")


def find_free_port() -> int:
    with closing(socket()) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


class DesktopServer:
    def __init__(self) -> None:
        self.port = find_free_port()
        self.url = f"http://127.0.0.1:{self.port}"
        self.server: Any = make_server("127.0.0.1", self.port, app, threaded=True)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.server.shutdown()


def check_environment() -> int:
    print(f"Database: {DB_PATH}")
    print(f"Database exists: {os.path.exists(DB_PATH)}")
    try:
        import webview  # noqa: F401
    except ImportError:
        print("pywebview installed: False")
        return 1
    print("pywebview installed: True")
    return 0


def run_startup_maintenance(sync_enabled: bool) -> None:
    """Scan X: for new audio and lyrics/info files after the window is up.

    The result is saved as a startup report the app shows once; see library_scan.py.
    """
    try:
        from app import backfill_release_fire
        fired = backfill_release_fire()
        if fired:
            print(f"Release Tracker: marked {fired} tracked song(s) Fire.")
    except Exception as exc:  # noqa: BLE001 - best-effort, never block startup
        print(f"Release Tracker Fire backfill skipped ({exc})")
    try:
        report = run_library_scan(sync_enabled)
        print(
            f"Library scan: {report['new_audio_count']} new song(s), {report['new_info_count']} info-only, "
            f"{report['lyrics_attached']} lyrics attached, {report['details_filled']} filled, "
            f"{report['relinked']} re-linked, {report['missing']} missing."
        )
        for error in report['errors']:
            print(f"Library scan: {error}")
    except Exception as exc:  # noqa: BLE001 - best-effort, never block startup
        print(f"Library scan: skipped due to error ({exc})")
    try:
        import subprocess
        from app import find_ffmpeg
        ffmpeg = find_ffmpeg()
        if ffmpeg:
            # Measurements are cached, use one low-priority decoder, and never
            # rewrite audio. Keep this work outside the window/startup path.
            with open(Path(__file__).with_name('iris-loudness.log'), 'a', encoding='utf-8') as log:
                subprocess.Popen([sys.executable, '-u', str(Path(__file__).parent/'tools/scan_player_loudness.py'),
                    '--database', DB_PATH, '--ffmpeg', str(ffmpeg), '--active-only', '--workers', '1'],
                    stdout=log, stderr=subprocess.STDOUT, creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    except Exception as exc:
        print(f"Playback loudness scan could not start: {exc}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Open Iris in a desktop window.")
    parser.add_argument("--check", action="store_true", help="Validate desktop dependencies and exit.")
    parser.add_argument(
        "--no-sync",
        action="store_true",
        help="Skip the automatic metadata sync on launch.",
    )
    args = parser.parse_args()

    if args.check:
        return check_environment()

    if not os.path.exists(DB_PATH):
        print(f"ERROR: library_clean.db not found at {DB_PATH}")
        return 1

    try:
        import webview
    except ImportError:
        print("ERROR: pywebview is not installed.")
        print("Run: python -m pip install -r requirements.txt")
        return 1

    desktop_server = DesktopServer()
    desktop_server.start()
    print(f"Starting {APP_TITLE} desktop window at {desktop_server.url}")
    _boot_mark("server listening")

    threading.Thread(
        target=run_startup_maintenance,
        args=(not args.no_sync,),
        name="library-startup-maintenance",
        daemon=True,
    ).start()

    set_taskbar_identity()
    # Studio exports use the WebView2 download handler and its native Save As dialog.
    webview.settings['ALLOW_DOWNLOADS'] = True
    window_state = load_window_state(bounds=virtual_screen_bounds())
    _WINDOW_STATE_REF['ref'] = window_state
    from desktop_video_drag import DesktopVideoDragApi
    from app import resolve_drag_audio
    drag_api = DesktopVideoDragApi(app.blueprints['clips'].resolve_drag_video, resolve_drag_audio)
    window = webview.create_window(
        APP_TITLE,
        desktop_server.url,
        js_api=drag_api,
        width=window_state['width'],
        height=window_state['height'],
        x=window_state['x'],
        y=window_state['y'],
        min_size=(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT),
        confirm_close=False,
    )
    drag_api._window = window

    def remember_window_move(x: int, y: int) -> None:
        window_state['x'] = int(x)
        window_state['y'] = int(y)

    def remember_window_size(width: int, height: int) -> None:
        window_state['width'] = int(width)
        window_state['height'] = int(height)

    window.events.moved += remember_window_move
    window.events.resized += remember_window_size
    window.events.closing += lambda: save_window_state(window_state)
    window.events.shown += lambda: _boot_mark('window shown')
    window.events.shown += lambda: threading.Thread(target=brand_window, name='iris-taskbar-icon', daemon=True).start()
    # Keep developer tools disabled in the normal desktop launcher.
    webview.start(debug=False)
    desktop_server.stop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
