"""
The reader service: a tiny HTTP server around the engine. The web app sends it one re-encoded image and gets
candidates back. It listens on 127.0.0.1 only, keeps nothing, and logs no plate text.

  POST /read   body: image bytes (JPEG)   ->  {"candidates": [{"text", "confidence"}], "engine": "..."}
  GET  /health ->  {"ok": true}
"""

import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))
from engine import Engine  # noqa: E402

MAX_BYTES = 3 * 1024 * 1024
ENGINE = Engine()
NAME = ENGINE.describe()


class Handler(BaseHTTPRequestHandler):
    def _send(self, code: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send(200, {"ok": True, "engine": NAME}) if self.path == "/health" else self._send(404, {"error": "not_found"})

    def do_POST(self):
        if self.path != "/read":
            return self._send(404, {"error": "not_found"})
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > MAX_BYTES:
            return self._send(413, {"error": "bad_size"})
        try:
            self._send(200, {"candidates": ENGINE.read(self.rfile.read(n)), "engine": NAME})
        except Exception:  # the image is bad or the engine failed; say nothing more
            self._send(422, {"error": "unreadable"})

    def log_message(self, *args):  # no access log: nothing about plates in a log
        pass


if __name__ == "__main__":
    port = int(os.environ.get("READER_PORT", "8090"))
    print(f"reader: {NAME} on 127.0.0.1:{port}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
