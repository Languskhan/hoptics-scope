"""Hoptics Network: packets your region's observers hear, for Hoptics Scope.

Two sources, both outbound and read-only:
  - a CoreScope live feed (the public WebSocket its live map uses), e.g. SacMesh's
    wss://scope.sacmesh.org/ws, which carries what every SMF observer uploads;
  - an MQTT broker you choose, subscribed to MeshCore observer topics.

Nothing is ever published or sent on the mesh. The only bytes sent are the
connection handshakes, keep-alives and one MQTT SUBSCRIBE. Every message is
size-capped, rate-capped and validated; anything odd is dropped.

Standard library only.
"""
import base64
import collections
import hashlib
import ipaddress
import json
import os
import re
import socket
import ssl
import struct
import threading
import time
import urllib.parse
import urllib.request

MAX_MSG = 64 * 1024        # largest message kept (a MeshCore packet is < 256 bytes; JSON around it is small)
MAX_HDR = 16 * 1024        # largest HTTP response header block
MAX_RATE = 60              # messages handled per second on average...
MAX_BURST = 600            # ...with bursts up to this many (CoreScope sends in clumps); the rest are counted and skipped
MAX_DIR = 1024 * 1024      # largest observer directory accepted
DIR_EVERY = 1800           # refresh the observer directory every 30 minutes
MAX_OBS = 200
MAX_RECENT = 60
MAX_SEEN = 4000
MAX_MINE = 32
MAX_MSGS = 400             # text messages (DM and channel) tracked for "Verified" in chat...
MSG_WINDOW = 900           # ...for 15 minutes after an observer first reports them
MAX_MSG_OBS = 64           # distinct observers counted per message
LIVE_TREES = 24            # newest packets whose routes are sent to the live map...
MAX_SPREAD = 80            # packets followed at once
LIVE_S = 40                # ...while observers are still reporting them
MAX_TREE = 64              # repeaters per packet on the live map
MSG_TYPES = (2, 5)         # PAYLOAD_TYPE_TXT_MSG (DM) and PAYLOAD_TYPE_GRP_TXT (channel)
TIMEOUT = 20
HEX = re.compile(r"[0-9A-Fa-f]+")
REGION = re.compile(r"[A-Za-z0-9.?]{1,12}")
HOST = re.compile(r"[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*|[0-9a-f:]{2,39}", re.I)
CTRL = re.compile(r"[\x00-\x1f\x7f]+")
TYPES = {0: "req", 1: "resp", 2: "dm", 3: "ack", 4: "advert", 5: "grp", 6: "gdata", 7: "anon", 8: "path", 9: "trace", 10: "multi", 11: "ctrl", 15: "raw"}

NET_DEFAULTS = {
    "net_source": "off",                      # off | corescope | mqtt
    "net_url": "",                            # CoreScope live feed; none until the owner sets it
    "mqtt_host": "", "mqtt_port": 8883, "mqtt_transport": "tls",  # tls | tcp | wss
    "mqtt_path": "/mqtt", "mqtt_user": "", "mqtt_pass": "", "mqtt_topic": "meshcore/+/+/packets",
    "net_mine": [],
    "net_regions": [],                        # region codes to keep (e.g. SMF); empty = every region
}


class NetError(Exception):
    pass


def text(s, n):
    return re.sub(r"\s+", " ", CTRL.sub(" ", str(s or ""))).strip()[:n]


def is_private(host):
    """True for loopback / LAN / link-local hosts (by literal IP or .local name)."""
    if host.endswith(".local") or host == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local


def net_config(raw):
    """Validated network settings from config.json; anything odd falls back to the default."""
    c = dict(NET_DEFAULTS)
    raw = raw if isinstance(raw, dict) else {}
    src = raw.get("net_source")
    c["net_source"] = src if src in ("off", "corescope", "mqtt") else "off"
    url = text(raw.get("net_url"), 200)
    if url:
        p = urllib.parse.urlsplit(url if "://" in url else "wss://" + url)
        try:
            port_ok = p.port is None or 0 < p.port < 65536
        except ValueError:
            port_ok = False
        if (p.scheme in ("wss", "ws") and HOST.fullmatch(p.hostname or "") and port_ok and not p.username
                and not p.query and not p.fragment and re.fullmatch(r"[\w./~-]*", p.path)):
            c["net_url"] = urllib.parse.urlunsplit((p.scheme, p.netloc, p.path or "/ws", "", ""))
    host = text(raw.get("mqtt_host"), 120).lower().strip("[]")
    if HOST.fullmatch(host):
        c["mqtt_host"] = host
    try:
        port = int(raw.get("mqtt_port"))
        c["mqtt_port"] = port if 1 <= port <= 65535 else 8883
    except (TypeError, ValueError):
        pass
    if raw.get("mqtt_transport") in ("tls", "tcp", "wss"):
        c["mqtt_transport"] = raw["mqtt_transport"]
    path = text(raw.get("mqtt_path"), 80)
    if re.fullmatch(r"/[\w./~-]*", path):
        c["mqtt_path"] = path
    c["mqtt_user"] = text(raw.get("mqtt_user"), 128)
    c["mqtt_pass"] = str(raw.get("mqtt_pass") or "")[:256]
    topic = text(raw.get("mqtt_topic"), 160)
    if topic and re.fullmatch(r"[\w+#/.-]+", topic) and ("#" not in topic or topic.endswith("#")):
        c["mqtt_topic"] = topic
    regs = raw.get("net_regions")
    if isinstance(regs, list):
        c["net_regions"] = sorted({r.upper() for r in regs if isinstance(r, str) and REGION.fullmatch(r)})[:64]
    mine = raw.get("net_mine")
    if isinstance(mine, list):
        c["net_mine"] = sorted({m.upper()[:12] for m in mine if isinstance(m, str) and re.fullmatch(r"[0-9A-Fa-f]{8,64}", m)})[:MAX_MINE]
    return c


def public_view(c):
    """Settings safe to show on the page: never the password."""
    v = {k: c[k] for k in NET_DEFAULTS if k != "mqtt_pass"}
    v["mqtt_pass_set"] = bool(c["mqtt_pass"])
    return v


# ---------------------------------------------------------------- MeshCore packet decoding

def decode(raw):
    """Header fields and the packet hash (as openHop shows it) from raw bytes, or None."""
    if len(raw) < 2 or len(raw) > 255:
        return None
    hdr = raw[0]
    route, ptype, ver = hdr & 3, (hdr >> 2) & 15, hdr >> 6
    if ver > 1:
        return None
    i = 1 + (4 if route in (0, 3) else 0)
    if i >= len(raw):
        return None
    pl = raw[i]
    size, count = (pl >> 6) + 1, pl & 63
    if size > 3 or count * size > 64 or i + 1 + count * size > len(raw):
        return None
    path = raw[i + 1:i + 1 + count * size]
    payload = raw[i + 1 + count * size:]
    sha = hashlib.sha256(bytes([ptype]))
    if ptype == 9:
        sha.update(struct.pack("<H", pl))
    sha.update(payload)
    return {
        "hash": sha.digest()[:8].hex().upper(), "type": ptype, "route": route, "hops": count, "hsz": size,
        "path": [path[k:k + size].hex().upper() for k in range(0, len(path), size)], "len": len(raw),
    }


def _num(v, lo, hi, places=2):
    try:
        v = float(v)
    except (TypeError, ValueError, OverflowError):
        return None
    return round(v, places) if lo <= v <= hi else None


def observer_key(v):
    """An observer's 12-digit key prefix. Some servers add a group and region to the key ("<key>@g3909@SMF")."""
    v = v.split("@", 1)[0] if isinstance(v, str) else ""
    return v.upper()[:12] if re.fullmatch(r"[0-9A-Fa-f]{12,64}", v) else ""


def parse_item(data, topic=""):
    """One observer report (CoreScope broadcast or MQTT packets message) -> dict, or None."""
    if not isinstance(data, dict):
        return None
    if data.get("type") == "packet" and isinstance(data.get("data"), dict):
        data = data["data"]                       # CoreScope wraps its packets
    raw = data.get("raw_hex", data.get("raw"))
    if not isinstance(raw, str) or len(raw) > 512 or len(raw) % 2 or not HEX.fullmatch(raw):
        return None
    d = decode(bytes.fromhex(raw))
    if not d:
        return None
    seg = topic.split("/")                        # meshcore/{IATA}/{PUBLIC_KEY}/packets
    d["obs"] = observer_key(data.get("observer_id", data.get("origin_id"))) or (observer_key(seg[2]) if len(seg) >= 4 else "")
    d["region"] = seg[1].upper() if len(seg) >= 4 and REGION.fullmatch(seg[1]) else ""
    d["name"] = text(data.get("observer_name", data.get("origin")), 32)
    d["snr"] = _num(data.get("snr", data.get("SNR")), -40, 40)
    d["rssi"] = _num(data.get("rssi", data.get("RSSI")), -160, 10)
    return d if d["obs"] else None


# ---------------------------------------------------------------- what the page sees

class Collector:
    def __init__(self, mine=()):
        self.lock = threading.Lock()
        self.mine = set(mine)
        self.obs = {}
        self.recent = collections.OrderedDict()
        self.seen = collections.OrderedDict()
        self.spread = collections.OrderedDict() # packets still spreading, for the live map
        self.msgs = collections.OrderedDict()   # text packet hash -> {"t", "o": observer ids}, for chat's Verified mark
        self.minutes = collections.deque(maxlen=60)
        self.types = collections.Counter()
        self.reports = self.unique = self.skipped = self.filtered = 0
        self.directory = {}                      # observer key prefix -> {"region", "name"}
        self.region_info = {}                    # code -> {"name", "lat", "lon"}
        self.region_reports = collections.Counter()
        self.dir_error = ""
        self.state, self.error, self.since = "off", "", 0
        self.began = int(time.time())            # the counts below run from here, across reconnects

    def status(self, state, error=""):
        with self.lock:
            self.state, self.error = state, text(error, 160)
            if state == "live":
                self.since = int(time.time())

    def set_directory(self, directory, regions):
        with self.lock:
            self.directory, self.region_info, self.dir_error = directory, regions, ""

    def region_of(self, d):
        e = self.directory.get(d["obs"])
        return (e and e["region"]) or d.get("region") or "?"

    def add(self, d, keep=()):
        """Count one report; reports from regions not in keep (when keep is set) are only tallied."""
        now = int(time.time())
        with self.lock:
            reg = d["region"] = self.region_of(d)
            self.region_reports[reg] += 1
            near = not keep or reg in keep
            self._spread(d, now, near)               # the live map can show every region; the rest of the page keeps to yours
            if keep and reg not in keep:
                self.filtered += 1
                return
            self.reports += 1
            m = now // 60
            if self.minutes and self.minutes[-1][0] == m:
                self.minutes[-1][1] += 1
            else:
                self.minutes.append([m, 1])
            o = self.obs.get(d["obs"])
            if o is None:
                if len(self.obs) >= MAX_OBS:
                    del self.obs[min(self.obs, key=lambda k: self.obs[k]["last"])]
                o = self.obs[d["obs"]] = {"id": d["obs"], "region": reg, "name": "", "n": 0, "first": now, "last": now, "snr_sum": 0.0, "snr_n": 0, "snr": None, "rssi": None}
            o["n"] += 1
            o["last"] = now
            o["name"] = d["name"] or o["name"]
            o["region"] = reg
            if d["snr"] is not None:
                o["snr"], o["snr_sum"], o["snr_n"] = d["snr"], o["snr_sum"] + d["snr"], o["snr_n"] + 1
            if d["rssi"] is not None:
                o["rssi"] = d["rssi"]
            k = d["hash"]
            if k not in self.seen:
                self.unique += 1
                self.types[d["type"]] += 1
                self.seen[k] = 1
                if len(self.seen) > MAX_SEEN:
                    self.seen.popitem(last=False)
            r = self.recent.get(k)
            if r is None:
                r = self.recent[k] = {"hash": k, "t": now, "type": d["type"], "route": d["route"], "hops": d["hops"], "hsz": d["hsz"], "path": d["path"][:8], "len": d["len"], "heard": []}
                while len(self.recent) > MAX_RECENT:
                    self.recent.popitem(last=False)
            if len(r["heard"]) < 12 and all(h["id"] != d["obs"] for h in r["heard"]):
                r["heard"].append({"id": d["obs"], "snr": d["snr"], "hops": d["hops"]})
            if d["type"] in MSG_TYPES:
                e = self.msgs.get(k)
                if e is None:
                    e = self.msgs[k] = {"t": now, "o": set()}
                    while len(self.msgs) > MAX_MSGS or (self.msgs and next(iter(self.msgs.values()))["t"] < now - MSG_WINDOW):
                        self.msgs.popitem(last=False)
                if len(e["o"]) < MAX_MSG_OBS:
                    e["o"].add(d["obs"])

    def _per_min(self, now):
        """Reports in each of the last 60 minutes, quiet minutes included. The last one is still filling up."""
        got, end = {m: n for m, n in self.minutes}, now // 60
        return [[m * 60, got.get(m, 0)] for m in range(max(end - 59, self.began // 60), end + 1)]

    def _regions(self):
        """Every region seen in the directory or the feed: its name, centre, observer count and reports."""
        obs = collections.Counter(e["region"] for e in self.directory.values())
        out = []
        for code in sorted(set(obs) | set(self.region_reports)):
            info = self.region_info.get(code, {})
            out.append({"code": code, "name": info.get("name") or ("Unknown" if code == "?" else code),
                        "lat": info.get("lat"), "lon": info.get("lon"), "observers": obs.get(code, 0),
                        "reports": self.region_reports.get(code, 0)})
        return out[:120]

    def _spread(self, d, now, near):
        """Remember which repeaters carried a packet, in the order reported (call with the lock held)."""
        if d["route"] not in (0, 1) or d["type"] == 9 or not d["path"]:
            return                                # only a flood's path lists the repeaters that carried it
        r = self.spread.setdefault(d["hash"], {"hash": d["hash"], "at": now, "near": False, "tree": {}})
        r["near"] = r["near"] or near
        up, tree = -1, r["tree"]                  # code -> [place in the list, place of the one before it, or -1]
        for hop in d["path"]:
            if hop not in tree:
                if len(tree) >= MAX_TREE:
                    break
                tree[hop] = [len(tree), up]
                r["at"] = now
            up = tree[hop][0]
        while len(self.spread) > MAX_SPREAD:
            self.spread.popitem(last=False)

    def _live(self, now):
        """The newest packets still spreading, your regions' first, for the live map (call with the lock held)."""
        live = [r for r in reversed(self.spread.values()) if r["at"] >= now - LIVE_S]
        return sorted(live, key=lambda r: not r["near"])[:LIVE_TREES]

    def live_hops(self):
        with self.lock:
            return list(dict.fromkeys(h for r in self._live(int(time.time())) for h in r["tree"]))

    def skip(self):
        with self.lock:
            self.skipped += 1

    def set_mine(self, mine):
        with self.lock:
            self.mine = set(mine)

    def snapshot(self, cfg):
        now = int(time.time())
        with self.lock:
            obs = sorted(self.obs.values(), key=lambda o: -o["last"])
            where = lambda o: {k: self.directory.get(o["id"], {}).get(k) for k in ("lat", "lon")}
            return {
                "settings": public_view(cfg), "state": self.state, "error": self.error, "since": self.since, "began": self.began,
                "reports": self.reports, "unique": self.unique, "skipped": self.skipped, "filtered": self.filtered,
                "regions": self._regions(), "directory_error": self.dir_error,
                "types": {TYPES.get(t, str(t)): n for t, n in self.types.items()},
                "per_min": self._per_min(now),
                "observers": [{"id": o["id"], "region": o["region"], "name": o["name"], "n": o["n"], "first": o["first"], "last": o["last"],
                               "snr": o["snr"], "rssi": o["rssi"], "mine": o["id"] in self.mine, **where(o),
                               "snr_avg": round(o["snr_sum"] / o["snr_n"], 1) if o["snr_n"] else None} for o in obs],
                "recent": list(reversed([dict(r, heard=list(r["heard"])) for r in self.recent.values()])),
                # for the live map; tree = each repeater that carried it: [code, position of the one before it, or -1]
                "live": [{"hash": r["hash"], "near": r["near"], "tree": [[h, up] for h, (_, up) in r["tree"].items()]} for r in self._live(now)],
                # text packets only: hash -> [observers that heard it, not counting your own boards; first heard]
                "msgs": {k: [len(e["o"] - self.mine), e["t"]] for k, e in self.msgs.items() if e["t"] >= now - MSG_WINDOW},
            }


# ---------------------------------------------------------------- transports

def _tls(sock, host):
    ctx = ssl.create_default_context()           # verifies the certificate and the host name
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    return ctx.wrap_socket(sock, server_hostname=host)


def _connect(host, port, tls):
    s = socket.create_connection((host, port), timeout=TIMEOUT)
    try:
        return _tls(s, host) if tls else s
    except Exception:
        s.close()
        raise


def _read_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(min(65536, n - len(buf)))
        if not chunk:
            raise NetError("connection closed")
        buf += chunk
    return bytes(buf)


WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"   # RFC 6455, section 1.3


def accept_for(key):
    return base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()


class WebSocket:
    """A minimal RFC 6455 client: text/binary messages in, pings answered."""

    def __init__(self, url, subprotocol=None, ua="HopticsScope"):
        self.sock = None
        for _ in range(4):                       # follow up to 3 redirects
            p = urllib.parse.urlsplit(url)
            if p.scheme not in ("wss", "ws") or not p.hostname:
                raise NetError("not a ws:// or wss:// address")
            tls = p.scheme == "wss"
            if not tls and not is_private(p.hostname):
                raise NetError("plain ws:// is only allowed on your own network; use wss://")
            host, port = p.hostname, p.port or (443 if tls else 80)
            sock = _connect(host, port, tls)
            key = base64.b64encode(os.urandom(16)).decode()
            hosthdr = host if ":" not in host else f"[{host}]"
            if p.port:
                hosthdr += f":{p.port}"
            req = (f"GET {p.path or '/'} HTTP/1.1\r\nHost: {hosthdr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                   f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: {ua}\r\n"
                   + (f"Sec-WebSocket-Protocol: {subprotocol}\r\n" if subprotocol else "") + "\r\n")
            sock.sendall(req.encode())
            head = bytearray()
            while b"\r\n\r\n" not in head:
                if len(head) > MAX_HDR:
                    sock.close()
                    raise NetError("response header too large")
                b = sock.recv(1)
                if not b:
                    sock.close()
                    raise NetError("closed during handshake")
                head += b
            lines = head.decode("latin-1").split("\r\n")
            code = lines[0].split(" ")[1] if len(lines[0].split(" ")) > 1 else ""
            hdrs = {k.strip().lower(): v.strip() for k, _, v in (ln.partition(":") for ln in lines[1:] if ":" in ln)}
            if code in ("301", "302", "307", "308") and hdrs.get("location"):
                sock.close()
                nxt = urllib.parse.urljoin(url.replace("wss://", "https://", 1).replace("ws://", "http://", 1), hdrs["location"])
                nxt = nxt.replace("https://", "wss://", 1).replace("http://", "ws://", 1)
                if tls and not nxt.startswith("wss://"):
                    raise NetError("refused a redirect from wss:// to plain ws://")
                url = nxt
                continue
            want = accept_for(key)
            if code != "101" or hdrs.get("sec-websocket-accept") != want:
                sock.close()
                raise NetError(f"server answered HTTP {text(code, 3) or '?'}" if code != "101" else "the server's WebSocket handshake didn't check out")
            self.sock = sock
            return
        raise NetError("too many redirects")

    def send(self, op, data=b""):
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x80 | op]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack(">H", n) if n < 65536 else bytes([0x80 | 127]) + struct.pack(">Q", n))
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self):
        """The next whole message (bytes), or None when it was too big and skipped."""
        msg, too_big = bytearray(), False
        while True:
            b0, b1 = _read_exact(self.sock, 2)
            fin, op, n = b0 & 0x80, b0 & 0x0F, b1 & 0x7F
            if b1 & 0x80:
                raise NetError("server sent a masked frame")
            if n == 126:
                n = struct.unpack(">H", _read_exact(self.sock, 2))[0]
            elif n == 127:
                n = struct.unpack(">Q", _read_exact(self.sock, 8))[0]
                if n >> 62:
                    raise NetError("bad frame length")
            if op >= 8:                           # control frames: short, never fragmented
                if n > 125:
                    raise NetError("bad control frame")
                data = _read_exact(self.sock, n)
                if op == 9:
                    self.send(10, data)
                elif op == 8:
                    raise NetError("server closed the feed")
                continue
            if too_big or len(msg) + n > MAX_MSG:
                too_big = True
                while n:                          # read past it without keeping it
                    k = min(n, 65536)
                    _read_exact(self.sock, k)
                    n -= k
            else:
                msg += _read_exact(self.sock, n)
            if fin:
                return None if too_big else bytes(msg)

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


class WsStream:
    """MQTT bytes carried in WebSocket binary messages."""

    def __init__(self, ws):
        self.ws, self.buf = ws, bytearray()

    def read(self, n):
        while len(self.buf) < n:
            m = self.ws.recv()
            if m is None:
                raise NetError("message too large")
            self.buf += m
        out, self.buf = bytes(self.buf[:n]), self.buf[n:]
        return out

    def write(self, b):
        self.ws.send(2, b)

    def settimeout(self, t):
        self.ws.sock.settimeout(t)

    def close(self):
        self.ws.close()


class SockStream:
    def __init__(self, sock):
        self.sock = sock

    def read(self, n):
        return _read_exact(self.sock, n)

    def write(self, b):
        self.sock.sendall(b)

    def settimeout(self, t):
        self.sock.settimeout(t)

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def _mstr(s):
    b = s.encode()
    return struct.pack(">H", len(b)) + b


def _mpacket(kind, body):
    n, rem = len(body), bytearray()
    while True:
        byte, n = n % 128, n // 128
        rem.append(byte | (0x80 if n else 0))
        if not n:
            break
    return bytes([kind]) + bytes(rem) + body


class Mqtt:
    """A minimal MQTT 3.1.1 subscriber (QoS 0)."""

    def __init__(self, cfg, ua):
        host, port, tr = cfg["mqtt_host"], cfg["mqtt_port"], cfg["mqtt_transport"]
        if not host:
            raise NetError("set the broker address first")
        if tr == "tcp" and cfg["mqtt_pass"] and not is_private(host):
            raise NetError("a password is only sent over TLS outside your own network; pick TLS")
        if tr == "wss":
            self.io = WsStream(WebSocket(f"wss://{host}:{port}{cfg['mqtt_path']}", subprotocol="mqtt", ua=ua))
        else:
            self.io = SockStream(_connect(host, port, tr == "tls"))
        flags, payload = 0x02, _mstr("hoptics-scope-" + base64.b32encode(os.urandom(5)).decode().lower())
        if cfg["mqtt_user"]:
            flags |= 0x80
            payload += _mstr(cfg["mqtt_user"])
            if cfg["mqtt_pass"]:
                flags |= 0x40
                payload += _mstr(cfg["mqtt_pass"])
        self.io.write(_mpacket(0x10, _mstr("MQTT") + bytes([4, flags]) + struct.pack(">H", 60) + payload))
        kind, body = self.packet(self.io.read(1)[0])
        if kind != 0x20 or len(body) < 2 or body[1] != 0:
            codes = {1: "protocol refused", 2: "client id refused", 3: "broker unavailable", 4: "wrong user name or password", 5: "not allowed"}
            raise NetError("broker refused: " + codes.get(body[1] if len(body) > 1 else -1, "unexpected answer"))
        self.io.write(_mpacket(0x82, struct.pack(">H", 1) + _mstr(cfg["mqtt_topic"]) + b"\x00"))
        self.last_ping = time.time()

    def packet(self, b0):
        n, mult = 0, 1
        for _ in range(4):
            byte = self.io.read(1)[0]
            n += (byte & 127) * mult
            mult *= 128
            if not byte & 128:
                break
        else:
            raise NetError("bad MQTT length")
        if n > MAX_MSG:
            while n:                              # skip it
                k = min(n, 65536)
                self.io.read(k)
                n -= k
            return b0 & 0xF0, None
        return b0 & 0xF0, self.io.read(n)

    def messages(self, stop):
        """Yield (topic, payload) until stopped or the link fails."""
        while not stop.is_set():
            if time.time() - self.last_ping > 40:
                self.io.write(b"\xc0\x00")        # PINGREQ
                self.last_ping = time.time()
            self.io.settimeout(15)
            try:
                b0 = self.io.read(1)[0]           # only a wait for the next packet may time out
            except (socket.timeout, TimeoutError):
                continue
            self.io.settimeout(TIMEOUT)
            kind, body = self.packet(b0)
            if kind == 0x90 and body and body[-1] == 0x80:
                raise NetError("broker refused the subscription (not allowed to read this topic)")
            if kind != 0x30 or body is None or len(body) < 2:
                continue
            tn = struct.unpack(">H", body[:2])[0]
            yield body[2:2 + tn].decode("utf-8", "replace"), body[2 + tn:]

    def close(self):
        try:
            self.io.write(b"\xe0\x00")            # DISCONNECT
        except Exception:
            pass
        self.io.close()


# ---------------------------------------------------------------- the worker

def friendly(e):
    if isinstance(e, socket.gaierror):
        return "can't find that address (no internet, or a typo?)"
    if isinstance(e, ssl.SSLCertVerificationError):
        return "the server's certificate didn't check out"
    if isinstance(e, ssl.SSLError):
        return "secure connection failed"
    if isinstance(e, ConnectionRefusedError):
        return "connection refused"
    if isinstance(e, (socket.timeout, TimeoutError)):
        return "no answer (timed out)"
    if isinstance(e, OSError):
        return "network error"
    return type(e).__name__


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None                               # a redirect is an error here: never follow it anywhere


def fetch_json(url, ua, cap=MAX_DIR):
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    opener = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=ctx))
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
    with opener.open(req, timeout=TIMEOUT) as r:  # nosec B310: https only, see directory_base
        body = r.read(cap + 1)
    if len(body) > cap:
        raise NetError("reply was too large")
    return json.loads(body.decode("utf-8"))


def directory_base(feed_url):
    """https://host[:port] for a wss:// CoreScope feed (its observer list lives there), else None."""
    p = urllib.parse.urlsplit(feed_url)
    return f"https://{p.netloc}" if p.scheme == "wss" else None


def load_directory(base, ua):
    """Observer key prefix -> region, and each region's name and centre, from a CoreScope server."""
    raw = fetch_json(base + "/api/observers", ua)
    lst = raw.get("observers") if isinstance(raw, dict) else raw
    if not isinstance(lst, list):
        raise NetError("observer list not understood")
    directory, spots = {}, {}
    for o in lst[:5000]:
        if not isinstance(o, dict):
            continue
        oid, reg = observer_key(o.get("id")), o.get("iata")
        if oid and isinstance(reg, str) and REGION.fullmatch(reg):
            lat, lon = _num(o.get("lat"), -90, 90, 5), _num(o.get("lon"), -180, 180, 5)
            placed = lat is not None and lon is not None and bool(lat or lon)
            directory[oid] = {"region": reg.upper(), "name": text(o.get("name"), 32), "lat": lat if placed else None, "lon": lon if placed else None}
            if placed:
                spots.setdefault(reg.upper(), []).append((lat, lon))
    regions = {}
    try:
        names = fetch_json(base + "/api/config/regions", ua, 64 * 1024)
        coords = fetch_json(base + "/api/iata-coords", ua, 512 * 1024)
        coords = coords.get("coords", coords) if isinstance(coords, dict) else {}
        for code in {e["region"] for e in directory.values()}:
            c = coords.get(code) if isinstance(coords, dict) else None
            lat = _num(c.get("lat"), -90, 90) if isinstance(c, dict) else None
            lon = _num(c.get("lon"), -180, 180) if isinstance(c, dict) else None
            nm = names.get(code) if isinstance(names, dict) else None
            regions[code] = {"name": text(nm, 40) if isinstance(nm, str) else code, "lat": lat, "lon": lon}
    except (OSError, ValueError, NetError):
        pass                                       # names and centres are nice to have; regions still work without
    for code, pts in spots.items():                # no centre from the server: use the middle of its observers
        r = regions.setdefault(code, {"name": code, "lat": None, "lon": None})
        if r["lat"] is None or r["lon"] is None:
            pts = sorted(pts)
            r["lat"], r["lon"] = pts[len(pts) // 2][0], sorted(p[1] for p in pts)[len(pts) // 2]   # median: one odd spot can't drag it
    return directory, regions


class Network(threading.Thread):
    def __init__(self, cfg, ua):
        super().__init__(daemon=True, name="hoptics-network")
        self.cfg, self.ua = cfg, ua
        self.col = Collector(cfg["net_mine"])
        self.keep = frozenset(cfg["net_regions"])
        self.dir_at = 0
        self.stop = threading.Event()
        self.conn = None

    def _take(self, payload, topic, budget):
        now = time.monotonic()                    # token bucket: MAX_RATE a second on average, bursts to MAX_BURST
        budget[1] = min(MAX_BURST, budget[1] + (now - budget[0]) * MAX_RATE)
        budget[0] = now
        if budget[1] < 1:
            self.col.skip()
            return
        budget[1] -= 1
        try:
            d = parse_item(json.loads(payload), topic)
        except (ValueError, UnicodeDecodeError, RecursionError):
            return
        if d:
            self.col.add(d, self.keep)

    def _directory(self):
        base = directory_base(self.cfg["net_url"])
        if not base or time.time() - self.dir_at < DIR_EVERY:
            return
        self.dir_at = time.time()
        try:
            self.col.set_directory(*load_directory(base, self.ua))
        except Exception as e:                    # the feed still works; regions show as Unknown until the next try
            with self.col.lock:
                self.col.dir_error = text(str(e) if isinstance(e, NetError) else friendly(e), 120)

    def _run_once(self):
        budget = [time.monotonic(), float(MAX_BURST)]
        src = self.cfg["net_source"]
        if src == "corescope":
            if not self.cfg["net_url"]:
                raise NetError("no CoreScope address set: enter your region's under Network, Source")
            self._directory()
            self.conn = ws = WebSocket(self.cfg["net_url"], ua=self.ua)
            ws.sock.settimeout(180)               # a busy region is never this quiet: treat it as a dead link
            self.col.status("live")
            while not self.stop.is_set():
                m = ws.recv()
                if time.time() - self.dir_at >= DIR_EVERY:
                    self._directory()
                if m is not None:
                    self._take(m, "", budget)
        else:
            self.conn = mq = Mqtt(self.cfg, self.ua)
            self.col.status("live")
            for topic, payload in mq.messages(self.stop):
                self._take(payload, topic, budget)

    def run(self):
        if self.cfg["net_source"] == "off":
            return
        backoff = 5
        while not self.stop.is_set():
            self.col.status("connecting")
            started = time.time()
            try:
                self._run_once()
            except Exception as e:                 # network trouble of any kind: report, wait, retry
                msg = str(e) if isinstance(e, NetError) else friendly(e)
                self.col.status("failed", msg)
            finally:
                if self.conn:
                    self.conn.close()
                    self.conn = None
            if time.time() - started > 120:
                backoff = 5
            self.stop.wait(backoff)
            backoff = min(backoff * 2, 300)

    def shutdown(self):
        self.stop.set()
        if self.conn:
            self.conn.close()
