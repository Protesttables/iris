#!/usr/bin/env python3
"""Run every Iris test with one command.

    python tools/run_all.py              everything available
    python tools/run_all.py --fast       skip browser tests
    python tools/run_all.py --only clips run tests whose name contains "clips"
    python tools/run_all.py --list       show what would run, then exit
    python tools/run_all.py --strict     treat SKIP as a failure (use on the full dev machine)

What it runs (auto-discovered in tools/):
    test_*.py   Python unittest files             -> python
    test_*.js   Node logic tests (vm, no browser) -> node
    test_*.cjs  Browser tests (Playwright)        -> node, needs Playwright + a browser

Browser tests need `playwright` resolvable by Node (npm i playwright, or set NODE_PATH) and a
browser: Microsoft Edge by default, or IRIS_BROWSER_CHANNEL=chrome, or
IRIS_BROWSER_EXECUTABLE=/path/to/chromium. If either is missing they are reported as SKIP with
the reason, never as a silent pass.

Tests that mention IRIS_TEST_URL get video_versions_smoke_server.py started for them on a free port.

Nothing here touches the live library: the tests build their own temporary databases and media.
The runner double-checks by fingerprinting library_clean.db and studio.db before and after, and
prints a warning if either changed (expected only if Iris itself is open and in use).
Exit code: 0 all pass, 1 any failure (or any skip with --strict).
"""
import argparse
import hashlib
import os
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
SMOKE_SERVER = TOOLS / "video_versions_smoke_server.py"
LIVE_DBS = [ROOT / "library_clean.db", ROOT / "studio.db"]
DEFAULT_TIMEOUT = 240


def discover():
    """All test files, python first, then node logic, then browser."""
    found = []
    for path in sorted(TOOLS.glob("test_*")):
        if path.suffix == ".py":
            found.append(("py", path))
        elif path.suffix in (".js", ".cjs"):
            text = path.read_text(encoding="utf-8", errors="replace")
            kind = "browser" if "playwright" in text else "node"
            found.append((kind, path))
    order = {"py": 0, "node": 1, "browser": 2}
    return sorted(found, key=lambda item: (order[item[0]], item[1].name))


def fingerprint(path):
    if not path.exists():
        return None
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()[:12]


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def browser_env():
    env = dict(os.environ)
    env.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    return env


def probe_browser(node):
    """Return None if Playwright can launch a browser, else a short reason."""
    script = (
        "const o=require('./_browser.cjs')();"
        "require('playwright').chromium.launch(o).then(b=>b.close().then(()=>process.exit(0)))"
        ".catch(e=>{console.error(String(e.message||e).split('\\n')[0]);process.exit(3)})"
    )
    try:
        done = subprocess.run([node, "-e", script], cwd=TOOLS, env=browser_env(), capture_output=True,
                              text=True, encoding="utf-8", errors="replace", timeout=60)
    except subprocess.TimeoutExpired:
        return "browser launch timed out"
    if done.returncode == 0:
        return None
    message = (done.stderr or done.stdout).strip().splitlines()
    last = message[-1] if message else "unknown error"
    if "Cannot find module 'playwright'" in (done.stderr or ""):
        return "Playwright not installed for Node (npm i playwright, or set NODE_PATH)"
    return f"no usable browser: {last[:140]}"


class Server:
    """video_versions_smoke_server.py on a free port; stopped on exit."""

    def __init__(self):
        self.port = free_port()
        self.proc = None
        self.lines = queue.Queue()

    def start(self, timeout=90):
        self.proc = subprocess.Popen(
            [sys.executable, "-B", str(SMOKE_SERVER), str(self.port)], cwd=ROOT, env=browser_env(),
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        threading.Thread(target=self._drain, daemon=True).start()
        end = time.time() + timeout
        seen = []
        while time.time() < end:
            try:
                line = self.lines.get(timeout=0.5)
            except queue.Empty:
                if self.proc.poll() is not None:
                    break
                continue
            seen.append(line)
            if "READY" in line:
                return True, ""
        return False, "".join(seen[-15:])

    def _drain(self):
        for line in self.proc.stdout:
            self.lines.put(line)

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()


def run_one(kind, path, node, timeout, browser_reason):
    """Return (status, seconds, detail, output)."""
    name = path.name
    if kind == "py":
        command = [sys.executable, "-B", str(path)]
    else:
        if not node:
            return "SKIP", 0.0, "node is not installed", ""
        command = [node, str(path)]
    env = browser_env()
    server = None
    text = path.read_text(encoding="utf-8", errors="replace")
    if kind == "browser":
        if browser_reason:
            return "SKIP", 0.0, browser_reason, ""
        if "IRIS_TEST_URL" in text:
            server = Server()
            ok, tail = server.start()
            if not ok:
                server.stop()
                return "FAIL", 0.0, "smoke server did not start", tail
            env["IRIS_TEST_URL"] = f"http://127.0.0.1:{server.port}"
    started = time.time()
    try:
        done = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=timeout)
        output = (done.stdout or "") + (done.stderr or "")
        seconds = time.time() - started
        if done.returncode == 0:
            ran = re.search(r"Ran (\d+) tests?", output)
            passes = len(re.findall(r"^PASS", output, re.M))
            detail = f"{ran.group(1)} tests" if ran else (f"{passes} PASS lines" if passes else "")
            return "PASS", seconds, detail, output
        return "FAIL", seconds, f"exit {done.returncode}", output
    except subprocess.TimeoutExpired as error:
        partial = (error.stdout or "") if isinstance(error.stdout, str) else ""
        return "FAIL", time.time() - started, f"timed out after {timeout}s", partial
    finally:
        if server:
            server.stop()


def main():
    parser = argparse.ArgumentParser(description="Run all Iris tests.")
    parser.add_argument("--fast", action="store_true", help="skip browser tests")
    parser.add_argument("--only", metavar="TEXT", help="only tests whose file name contains TEXT")
    parser.add_argument("--list", action="store_true", help="list tests and exit")
    parser.add_argument("--strict", action="store_true", help="a SKIP counts as a failure")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="seconds per test file")
    parser.add_argument("-v", "--verbose", action="store_true", help="print output of passing tests too")
    args = parser.parse_args()

    tests = discover()
    if args.fast:
        tests = [t for t in tests if t[0] != "browser"]
    if args.only:
        tests = [t for t in tests if args.only.lower() in t[1].name.lower()]
    if args.list:
        for kind, path in tests:
            print(f"{kind:8} {path.name}")
        return 0
    if not tests:
        print("No tests matched.")
        return 1

    node = shutil.which("node")
    needs_browser = any(kind == "browser" for kind, _ in tests)
    browser_reason = None
    if needs_browser:
        browser_reason = "node is not installed" if not node else probe_browser(node)

    before = {p.name: fingerprint(p) for p in LIVE_DBS}
    rows, failures = [], []
    print(f"Running {len(tests)} test files from {ROOT}\n")
    for kind, path in tests:
        print(f"  {path.name:<34}", end="", flush=True)
        status, seconds, detail, output = run_one(kind, path, node, args.timeout, browser_reason)
        print(f"{status:<5} {seconds:6.1f}s  {detail}", flush=True)
        rows.append((path.name, status))
        if status == "FAIL" or (args.verbose and status == "PASS"):
            for line in output.rstrip().splitlines()[-30:]:
                print("      | " + line[:220])
        if status == "FAIL":
            failures.append(path.name)

    after = {p.name: fingerprint(p) for p in LIVE_DBS}
    changed = [name for name in before if before[name] != after[name]]
    passed = sum(1 for _, s in rows if s == "PASS")
    skipped = [n for n, s in rows if s == "SKIP"]
    print()
    print(f"{passed} passed, {len(failures)} failed, {len(skipped)} skipped, {len(rows)} total")
    if skipped:
        print("Skipped (NOT verified): " + ", ".join(skipped))
        if browser_reason:
            print(f"  reason: {browser_reason}")
    if changed:
        print("WARNING: live database changed during the run: " + ", ".join(changed) +
              "  (normal if Iris was open and in use; otherwise a test touched real data)")
    else:
        print("Live databases: untouched.")
    if failures:
        print("FAILED: " + ", ".join(failures))
        return 1
    if skipped and args.strict:
        print("STRICT: skipped tests count as failures.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
