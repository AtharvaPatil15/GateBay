"""
The reader service: a tiny HTTP server around the engine. The web app sends it one re-encoded image and gets
candidates back. It keeps nothing, and logs no plate text.

  POST /read   body: image bytes (JPEG)   ->  {"candidates": [{"text", "confidence"}], "engine": "..."}
  GET  /health ->  {"ok": true}

It listens on 127.0.0.1 unless READER_HOST says otherwise. On any other address it needs READER_SECRET, which the web app
sends as X-Reader-Secret, so a neighbour container or a port published by mistake cannot use it. /health is open.
"""

import hmac
import ipaddress
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))

MAX_BYTES = 3 * 1024 * 1024
MIN_SECRET = 32
BODY_SECONDS = 10  # for the whole photo, however slowly it trickles in
READ_SECONDS = 60  # a normal read takes a few seconds; past this the engine is stuck


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:  # a name, or empty, which means every address
        return False


def check_settings(host: str, secret: str) -> str | None:
    """What is wrong with the settings, or None."""
    if secret and len(secret) < MIN_SECRET:
        return f"READER_SECRET must be at least {MIN_SECRET} characters"
    if not secret and not is_loopback(host):
        return "READER_SECRET is not set. It is needed when READER_HOST is not 127.0.0.1"
    return None


def give_up():
    # A stuck engine call cannot be stopped from outside, and it holds the only place. Ending the process lets the
    # container's restart rule start a fresh one; until then the guard types the plate.
    print("reader: a read did not finish; stopping", flush=True)
    os._exit(1)


def make_server(host, port, engine, secret="", body_seconds=BODY_SECONDS, read_seconds=READ_SECONDS, on_stuck=give_up):
    name = engine.describe()
    # One read at a time. A second request while one runs is told to come back (503) instead of piling up threads
    # that each hold a decoded image and an engine run.
    busy = threading.BoundedSemaphore(1)

    class Handler(BaseHTTPRequestHandler):
        timeout = 10  # seconds of silence before a sender is cut off

        def _send(self, code: int, body: dict):
            data = json.dumps(body).encode()
            try:
                self.connection.settimeout(self.timeout)
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            except OSError:  # the caller has given up; nobody is left to tell
                pass

        def _allowed(self) -> bool:
            sent = self.headers.get("X-Reader-Secret") or ""
            return not secret or hmac.compare_digest(sent.encode("utf-8", "replace"), secret.encode())

        def _body(self, n: int) -> bytes | None:
            """The whole body, or None if the sender stopped early or took too long."""
            end = time.monotonic() + body_seconds
            parts = []
            while n > 0:
                left = end - time.monotonic()
                if left <= 0:
                    return None
                self.connection.settimeout(left)
                try:
                    part = self.rfile.read1(min(n, 65536))
                except OSError:
                    return None
                if not part:
                    return None
                parts.append(part)
                n -= len(part)
            return b"".join(parts)

        def do_GET(self):
            self._send(200, {"ok": True, "engine": name}) if self.path == "/health" else self._send(404, {"error": "not_found"})

        def do_POST(self):
            if self.path != "/read":
                return self._send(404, {"error": "not_found"})
            if not self._allowed():
                return self._send(401, {"error": "unauthorized"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = 0
            if n <= 0 or n > MAX_BYTES:
                return self._send(413, {"error": "bad_size"})
            # The photo is taken in before the one place is, so a slow sender never keeps others out.
            photo = self._body(n)
            if photo is None:
                return self._send(408, {"error": "too_slow"})
            if not busy.acquire(blocking=False):
                return self._send(503, {"error": "busy"})
            watch = threading.Timer(read_seconds, on_stuck)
            watch.daemon = True
            watch.start()
            try:
                answer = 200, {"candidates": engine.read(photo), "engine": name}
            except Exception:  # the image is bad or the engine failed; say nothing more
                answer = 422, {"error": "unreadable"}
            finally:
                watch.cancel()
                busy.release()
            self._send(*answer)

        def log_message(self, *args):  # no access log: nothing about plates in a log
            pass

    return ThreadingHTTPServer((host, port), Handler)


if __name__ == "__main__":
    port = int(os.environ.get("READER_PORT", "8090"))
    host = os.environ.get("READER_HOST", "127.0.0.1")
    secret = os.environ.get("READER_SECRET", "").strip()
    problem = check_settings(host, secret)
    if problem:
        sys.exit(f"reader: {problem}")
    from engine import Engine  # here, so the tests of this file need no packages

    engine = Engine()
    print(f"reader: {engine.describe()} on {host}:{port}", flush=True)
    make_server(host, port, engine, secret).serve_forever()
