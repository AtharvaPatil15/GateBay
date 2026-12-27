import http.client
import json
import socket
import threading
import time
import unittest

from server import check_settings, make_server

SECRET = "s" * 32


class FakeEngine:
    """Stands in for the real engine, which needs packages. A read waits while `hold` is cleared."""

    def __init__(self):
        self.hold = threading.Event()
        self.hold.set()
        self.started = threading.Event()

    def describe(self):
        return "fake"

    def read(self, data):
        self.started.set()
        self.hold.wait(10)
        if data == b"bad":
            raise ValueError("not a picture")
        return [{"text": "MH12AB1234", "confidence": 0.9}]


class Server(unittest.TestCase):
    def start(self, **kw):
        engine = FakeEngine()
        server = make_server("127.0.0.1", 0, engine, **kw)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.addCleanup(engine.hold.set)
        self.port = server.server_address[1]
        return engine

    def ask(self, method="POST", path="/read", body=b"photo", headers=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            c.request(method, path, body if method == "POST" else None, headers or {})
            r = c.getresponse()
            return r.status, json.loads(r.read())
        finally:
            c.close()

    def test_the_secret_is_needed_for_a_read_and_not_for_health(self):
        self.start(secret=SECRET)
        self.assertEqual(self.ask()[0], 401)
        for wrong in ("", "x", SECRET[:-1], SECRET + "s", "\u00e9" * 32):
            self.assertEqual(self.ask(headers={"X-Reader-Secret": wrong.encode("latin-1")})[0], 401)
        status, body = self.ask(headers={"X-Reader-Secret": SECRET})
        self.assertEqual((status, body["candidates"][0]["text"]), (200, "MH12AB1234"))
        self.assertEqual(self.ask("GET", "/health"), (200, {"ok": True, "engine": "fake"}))

    def test_without_a_secret_it_answers(self):
        self.start()
        self.assertEqual(self.ask()[0], 200)
        self.assertEqual(self.ask(body=b"bad"), (422, {"error": "unreadable"}))
        self.assertEqual(self.ask()[0], 200)  # a failed read gives the place back
        self.assertEqual(self.ask(body=b"")[0], 413)
        self.assertEqual(self.ask(headers={"Content-Length": "many"})[0], 413)

    def test_one_read_at_a_time(self):
        engine = self.start()
        engine.hold.clear()
        first = []
        t = threading.Thread(target=lambda: first.append(self.ask()[0]))
        t.start()
        self.assertTrue(engine.started.wait(5))
        self.assertEqual(self.ask()[0], 503)
        engine.hold.set()
        t.join(5)
        self.assertEqual(first, [200])
        self.assertEqual(self.ask()[0], 200)

    def test_a_trickling_sender_is_cut_off_and_never_holds_the_place(self):
        self.start(body_seconds=1)
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as s:
            s.sendall(b"POST /read HTTP/1.0\r\nContent-Length: 1000\r\n\r\n")
            began = time.monotonic()
            s.sendall(b"x")
            self.assertEqual(self.ask()[0], 200)  # others are served meanwhile
            for _ in range(4):  # a byte now and then would keep a per-read timeout happy for ever
                time.sleep(0.2)
                s.sendall(b"x")
            self.assertIn(b" 408 ", s.recv(100))
            self.assertLess(time.monotonic() - began, 5)

    def test_a_stuck_engine_is_reported_and_a_normal_read_is_not(self):
        stuck = threading.Event()
        engine = self.start(read_seconds=0.3, on_stuck=stuck.set)
        self.assertEqual(self.ask()[0], 200)
        self.assertFalse(stuck.wait(0.6))
        engine.hold.clear()
        t = threading.Thread(target=self.ask)
        t.start()
        self.assertTrue(stuck.wait(5))
        engine.hold.set()
        t.join(5)


class Settings(unittest.TestCase):
    def test_the_secret_is_required_beyond_this_computer(self):
        for host in ("127.0.0.1", "127.0.0.2", "::1", "localhost"):
            self.assertIsNone(check_settings(host, ""))
        for host in ("0.0.0.0", "", "::", "10.0.0.5", "reader"):
            self.assertIn("READER_SECRET", check_settings(host, ""))
            self.assertIsNone(check_settings(host, SECRET))
        self.assertIn("32", check_settings("127.0.0.1", "short"))


if __name__ == "__main__":
    unittest.main()
