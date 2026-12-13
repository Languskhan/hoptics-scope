"""A pretend Hoptics MT radio for testing Scope's Hoptics MT link. Made-up nodes and messages only.

Serves the radio's dashboard API over HTTPS the way the firmware does (patches/firmware.patch in hoptics-mt):
POST /hoptics/login (body: the 6 digits, X-Hoptics: 1, sets an hx= cookie), GET /json/hoptics (signed in),
POST /hoptics/send ("<channel>\\n<text>", X-Hoptics: 1, signed in, one every 2 s). Your own channel messages
come back in the chat list with a reach count a few seconds later.
Run: python3 tests/fake_hoptics_mt.py [port] [pin]     (makes a throwaway certificate in a temp folder)
"""
import json, os, re, secrets, ssl, subprocess, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8443
PIN = sys.argv[2] if len(sys.argv) > 2 else "123456"
ME = 0x1A2B3C4D
sessions, chat, lock = set(), [], threading.Lock()
state = {"bad": 0, "last_send": 0.0, "pkts": 100, "web_chat": True}
# Like the real firmware (HopticsView::copySnapshot): the dashboard data is built every 3 s, but only for 20 s after
# the last read, and a copy older than 10 s is refused with 503 "starting". So the first read after a quiet spell is
# always 503, and data follows ~3 s later. HOME=0 (env FAKE_HX_AWAY=1) acts like a radio left on another screen.
warm = {"wanted": 0.0, "built": 0.0}
HOME = os.environ.get("FAKE_HX_AWAY") != "1"


def builder():
    while True:
        time.sleep(3)
        now = time.monotonic()
        if HOME and warm["wanted"] and now - warm["wanted"] < 20:
            warm["built"] = now


threading.Thread(target=builder, daemon=True).start()
NODES = [{"id": f"!{0x40000000 + i * 977:08x}", "short": s, "long": l, "role": r, "last": 0, "hops": h, "snr": sn, "rssi": -90 - i, "batt": b, "pk": 3 + i,
          "lat": 38.68 + i * 0.01, "lon": -121.21 - i * 0.01, "mqtt": False, "me": False}
         for i, (s, l, r, h, sn, b) in enumerate([("FLB", "Folsom Lake Base", "Router", 0, 6.5, 101), ("RKH", "Rocklin Hill", "Client", 1, -3.0, 77), ("AUB", "Auburn W6EK MT", "Client mute", 2, -11.5, 31)])]
NODES.append({"id": f"!{ME:08x}", "short": "BLF", "long": "Bluffs V4", "role": "Client mute", "last": 0, "batt": 88, "volt": 4.01, "ch": 7.5, "air": 1.2, "mqtt": False, "me": True,
              "env": {"t": 21.5, "h": 40, "p": 1012.3, "at": 0}})
chat.append({"ch": "MediumFast", "ci": 0, "from": NODES[1]["id"], "t": int(time.time()) - 120, "hops": 1, "text": "radio check from the hill"})


def snapshot():
    now = int(time.time())
    state["pkts"] += 3
    for n in NODES:
        n["last"] = now - 30
    return {"v": 1, "ui": "Hoptics MT 0.3.11-beta", "fw": "2.8.3.65961e2", "board": "Heltec V4 Expansion Kit", "now": now, "clock": True, "me": f"!{ME:08x}",
            "radio": {"region": "US", "preset": "MediumFast", "mhz": 913.125, "hops": 3, "txdbm": 22},
            "stats": {"chutil": 7.5, "airtx": 1.2, "pkts": state["pkts"], "direct": 40, "mqtt": 0, "perMin": 4, "battery": 88, "mqttUp": False,
                      "ports": {"text": 5, "position": 20, "nodeinfo": 30, "telemetry": 40, "routing": 4, "trace": 1, "other": 0, "mqtt": 0}},
            "local": {"at": now, "up": 3600, "ch": 7.5, "air": 1.2, "tx": 50, "rx": 400, "bad": 3, "dupe": 20, "relay": 10, "online": 4, "total": 4, "noise": -112},
            "nodes": NODES, "live": [], "chat": list(chat) if state["web_chat"] else None,
            "chans": [{"i": 0, "name": "MediumFast"}, {"i": 1, "name": "SacMesh"}] if state["web_chat"] else None}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, code, obj, cookie=None):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _signed_in(self):
        m = re.search(r"(?:^|; )hx=([0-9a-f]{32})", self.headers.get("Cookie", ""))
        return bool(m and m.group(1) in sessions)

    def _body(self):
        return self.rfile.read(min(int(self.headers.get("Content-Length") or 0), 512)).decode("utf-8", "replace")

    def do_GET(self):
        if self.path != "/json/hoptics":
            return self._json(404, {"error": "not found"})
        if not self._signed_in():
            return self._json(401, {"error": "Sign in with the PIN on the radio"})
        now = time.monotonic()
        warm["wanted"] = now
        if not warm["built"] or now - warm["built"] > 10:
            return self._json(503, {"error": "starting"})
        with lock:
            return self._json(200, snapshot())

    def do_POST(self):
        if self.headers.get("X-Hoptics") != "1":
            return self._json(403, {"error": "Not from the Hoptics page"})
        body = self._body()
        if self.path == "/hoptics/login":
            if state["bad"] >= 5:
                return self._json(429, {"error": "Too many wrong PINs", "wait": 30})
            if body != PIN:
                state["bad"] += 1
                return self._json(401, {"error": "That PIN didn't work"})
            tok = secrets.token_hex(16)
            sessions.add(tok)
            return self._json(200, {"ok": 1}, f"hx={tok}; Path=/; HttpOnly; SameSite=Strict; Secure")
        if self.path == "/hoptics/send":
            if not self._signed_in():
                return self._json(401, {"error": "Sign in with the PIN on the radio"})
            if len(body) < 3 or body[1] != "\n" or body[0] not in "01234567":
                return self._json(400, {"error": "Bad channel"})
            raw = body[2:].encode("utf-8")              # firmware hxCleanText: 1-200 bytes, valid UTF-8, no control chars
            if not raw or len(raw) > 200 or any(c < 0x20 or c == 0x7f for c in raw):
                return self._json(400, {"error": "Type 1 to 200 bytes of text, no control characters"})
            if time.time() - state["last_send"] < 2:
                return self._json(429, {"error": "One message every 2 seconds"})
            state["last_send"] = time.time()
            ci, text, t = int(body[0]), body[2:], int(time.time())
            with lock:
                m = {"ch": "MediumFast" if ci == 0 else "SacMesh", "ci": ci, "from": f"!{ME:08x}", "t": t, "text": text}
                chat.append(m)
            def reach():
                time.sleep(4)
                with lock:
                    m.update(rf=2, rfh=3, gw=1)
            threading.Thread(target=reach, daemon=True).start()
            return self._json(202, {"ok": 1})
        return self._json(404, {"error": "not found"})


def main():
    d = tempfile.mkdtemp()
    crt, key = os.path.join(d, "c.pem"), os.path.join(d, "k.pem")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "1", "-subj", "/CN=meshtastic.local"],
                   check=True, capture_output=True)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(crt, key)
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    srv.handle_error = lambda *a: None             # clients close after each request (Connection: close); that is normal
    print(f"fake Hoptics MT on https://127.0.0.1:{PORT} PIN {PIN}", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
