#!/usr/bin/env python3
"""Credential-isolating HTTPS relay for the offline QEMU runner."""

import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import selectors
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import time

PIN = "https://hsoj-cyril44.hardsoft-cyr-6409.chatgpt.site"
TOKEN_CONTEXT = b"hsoj/native-worker/v1"
MAX_LINE = 16 * 1024 * 1024
MAX_RESPONSE = 12 * 1024 * 1024
TIMEOUT = 45


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def read_credentials():
    fd = sys.stdin.fileno()
    old = None
    if os.isatty(fd):
        try:
            import termios

            old = termios.tcgetattr(fd)
            hidden = list(old)
            hidden[3] &= ~termios.ECHO
            termios.tcsetattr(fd, termios.TCSADRAIN, hidden)
        except Exception as exc:
            raise ValueError("cannot disable terminal echo") from exc
    print("READY: input hidden", flush=True)
    try:
        line = sys.stdin.readline(65537)
    finally:
        if old is not None:
            termios.tcsetattr(fd, termios.TCSADRAIN, old)
    if len(line) > 65536 or not line.endswith("\n"):
        raise ValueError("invalid credential input")
    value = json.loads(line)
    if not isinstance(value, dict) or value.get("url") != PIN:
        raise ValueError("invalid credential input")
    site = value.get("siteToken")
    if not isinstance(site, str) or not site:
        raise ValueError("invalid credential input")
    return site, hmac.new(site.encode(), TOKEN_CONTEXT, hashlib.sha256).hexdigest()


def request(line, mode, site, node, node_id):
    try:
        x = json.loads(line)
        path = x.get("path") if isinstance(x, dict) else None
        if path in ("/api/native/heartbeat", "/api/native/poll", "/api/native/finish"):
            if mode == "check" and path != "/api/native/heartbeat":
                raise ValueError()
            method = "POST"
        elif isinstance(path, str) and re.fullmatch(
            r"/api/native/chunks/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
            path,
        ):
            if mode == "check":
                raise ValueError()
            method = "GET"
        else:
            raise ValueError()
        headers = {
            "X-HsOJ-Node": node,
            "X-HsOJ-Node-Id": node_id,
            "OAI-Sites-Authorization": "Bearer " + site,
        }
        data = None
        if method == "GET":
            for key, header in (("job", "X-HsOJ-Job"), ("lease", "X-HsOJ-Lease-Token")):
                v = x.get(key)
                if not isinstance(v, str) or not v or len(v) > 512:
                    raise ValueError()
                headers[header] = v
        else:
            encoded = x.get("body")
            if not isinstance(encoded, str) or len(encoded) > MAX_LINE * 2:
                raise ValueError()
            data = base64.b64decode(encoded, validate=True)
            if len(data) > MAX_LINE:
                raise ValueError()
            json.loads(data)
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            PIN + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.build_opener(NoRedirect()).open(
                req, timeout=TIMEOUT
            ) as r:
                status, raw = r.status, r.read(MAX_RESPONSE + 1)
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE:
            raise ValueError()
        if status < 200 or status >= 300:
            raw = b'{"error":"upstream request failed"}'
        result = {"status": int(status), "body": base64.b64encode(raw).decode("ascii")}
        if method == "GET" and status == 200:
            digest = r.headers.get("X-HsOJ-SHA256", "") if "r" in locals() else ""
            if (
                not re.fullmatch(r"[0-9a-fA-F]{64}", digest)
                or hashlib.sha256(raw).hexdigest().lower() != digest.lower()
            ):
                return {
                    "status": 502,
                    "body": base64.b64encode(
                        b'{"error":"relay request failed"}'
                    ).decode("ascii"),
                }
            result["sha256"] = digest.lower()
        return result
    except Exception:
        return {
            "status": 502,
            "body": base64.b64encode(b'{"error":"relay request failed"}').decode(
                "ascii"
            ),
        }


def stable_node_id():
    value = os.environ.get("HSOJ_NODE_ID")
    path = os.path.join(os.getcwd(), ".node-id")
    if value is None:
        try:
            with open(path, "r", encoding="ascii") as f:
                value = f.read().strip()
        except FileNotFoundError:
            value = os.urandom(16).hex()
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as f:
                f.write(value + "\n")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        raise ValueError("invalid node id")
    return value


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--native", action="store_true")
    g = p.add_mutually_exclusive_group(required=True)
    for mode in ("check", "drain", "once"):
        g.add_argument("--" + mode, action="store_true")
    p.add_argument("command", nargs=argparse.REMAINDER)
    a = p.parse_args()
    mode = "check" if a.check else "once" if a.once else "drain"
    native = a.native
    command = a.command[1:] if a.command[:1] == ["--"] else a.command
    if not command:
        p.error("QEMU command is required after --")
    site, node = read_credentials()
    node_id = stable_node_id()
    with tempfile.TemporaryDirectory(prefix="relay-", dir=".") as td:
        console = os.path.join(td, "console.log")
        cmd = [v.replace("@CONSOLE@", console).replace("@MODE@", mode) for v in command]
        child = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            close_fds=True,
        )
        sentinel = False
        safe_log = re.compile(
            r"^(?:workers=\d+|HsOJ judger ready: cache=\d+/\d+ bytes objects=\d+|queue empty; completed \d+ jobs|completed \d+ jobs|runner and API check passed|HSOJ_EXIT=\d+)$"
        )
        selector = selectors.DefaultSelector()
        selector.register(child.stdout, selectors.EVENT_READ)
        # Drain stderr without ever displaying guest-provided text.
        selector.register(child.stderr, selectors.EVENT_READ)
        pending = bytearray()
        started = time.monotonic()
        last_frame = started
        empty_until = 0.0
        try:
            while child.poll() is None or selector.get_map():
                for key, _ in selector.select(timeout=1):
                    chunk = os.read(key.fd, 65536)
                    if not chunk:
                        selector.unregister(key.fileobj)
                        continue
                    if key.fileobj is child.stderr:
                        if native:
                            with open(console, "ab") as log:
                                log.write(chunk)
                        continue
                    last_frame = time.monotonic()
                    pending.extend(chunk)
                    if len(pending) > MAX_LINE and b"\n" not in pending:
                        child.terminate()
                        raise ValueError("runner request too large")
                    while b"\n" in pending:
                        line, _, rest = pending.partition(b"\n")
                        pending = bytearray(rest)
                        if len(line) > MAX_LINE:
                            response = {"status": 400, "body": ""}
                        else:
                            response = None
                            path = None
                            request_body = None
                            if native and mode == "drain":
                                try:
                                    frame = json.loads(line)
                                    path = (
                                        frame.get("path")
                                        if isinstance(frame, dict)
                                        else None
                                    )
                                    body = (
                                        base64.b64decode(
                                            frame.get("body", ""), validate=True
                                        )
                                        if path == "/api/native/poll"
                                        else b""
                                    )
                                    request_body = json.loads(body) if body else None
                                    if (
                                        path == "/api/native/poll"
                                        and time.monotonic() < empty_until
                                    ):
                                        response = {
                                            "status": 200,
                                            "body": base64.b64encode(
                                                b'{"job":null}'
                                            ).decode("ascii"),
                                        }
                                except Exception:
                                    pass
                            if response is None:
                                response = request(
                                    bytes(line), mode, site, node, node_id
                                )
                                if (
                                    native
                                    and mode == "drain"
                                    and path == "/api/native/poll"
                                    and response.get("status") == 200
                                ):
                                    try:
                                        response_body = base64.b64decode(
                                            response["body"], validate=True
                                        )
                                        if isinstance(
                                            request_body, dict
                                        ) and json.loads(response_body) == {
                                            "job": None
                                        }:
                                            empty_until = time.monotonic() + 1.0
                                    except Exception:
                                        pass
                        child.stdin.write(
                            json.dumps(response, separators=(",", ":")).encode() + b"\n"
                        )
                        child.stdin.flush()
                elapsed = time.monotonic() - last_frame
                if child.poll() is None and elapsed > (
                    120 if last_frame == started else 180
                ):
                    child.terminate()
                    try:
                        child.wait(5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
                    return 1
            if pending:
                child.terminate()
                child.wait(timeout=5)
                return 1
            child.wait()
            try:
                with open(console, "rb") as f:
                    for raw in f:
                        line = raw.decode("utf-8", "replace").strip()
                        line = re.sub(r"^\d{4}/\d\d/\d\d \d\d:\d\d:\d\d ", "", line)
                        if "error" in line.lower() or "failed" in line.lower():
                            print("failed", flush=True)
                        elif len(line) <= 256 and safe_log.fullmatch(line):
                            if line == "HSOJ_EXIT=0":
                                sentinel = True
                            print(line, flush=True)
            except FileNotFoundError:
                pass
            return 0 if child.returncode == 0 and (native or sentinel) else 1
        except KeyboardInterrupt:
            child.terminate()
            try:
                child.wait(5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
            return 130
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            selector.close()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (ValueError, OSError, json.JSONDecodeError):
        print("relay setup failed", file=sys.stderr)
        raise SystemExit(1)
