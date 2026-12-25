"""Meshtastic for Hoptics Scope: a Meshtastic node on the repeater's Pi, over Wi-Fi (TCP), USB, or a Hoptics MT
node's own signed-in HTTPS dashboard (PIN from the radio's screen; colour Hoptics MT boards have no TCP API).

The service holds the node's client link (the same link the Meshtastic apps use over
Wi-Fi or USB), keeps its node list, telemetry and messages, and sends text messages
that the Scope page asks for. The page never talks to the node directly: it puts a
message in the plugin settings (saved without a restart) and reads the result from
runtime.json, so the service still opens no network port.

Safety:
  - Every frame and every protobuf field is length-checked; anything odd is dropped.
  - Only text messages are ever sent. No admin messages, no settings changes, no
    position or node-info broadcasts.
  - Wi-Fi nodes must be on the local network (checked after name lookup).
  - Hoptics MT: HTTPS only, and the radio's certificate is pinned the first time after each Save (a different
    certificate afterwards is refused, so nothing on the network can pose as the radio and take the PIN). A damaged
    certificate record is never replaced on its own: the link waits for the next Save.
    A wrong PIN stops Scope trying again until you save a new one, so it never locks you out of your radio.
  - Messages older than 15 minutes are never handed to a radio, also after waiting in the queue, a busy
    answer, or signing in again.
  - A USB port is only opened if no other program has it open (so openHop's own radio
    can never be taken), and it is locked for exclusive use while Scope holds it.

Standard library only.
"""
import collections
import fcntl
import glob
import hashlib
import http.client
import ipaddress
import json
import math
import os
import re
import secrets
import select
import socket
import ssl
import struct
import tempfile
import termios
import threading
import time

MT_DEFAULTS = {"mt_mode": "off", "mt_via": "node", "mt_host": "", "mt_port": 4403, "mt_serial": "", "mt_outbox": [], "mt_pin": "", "mt_trust": ""}

BROADCAST = 0xFFFFFFFF
START = b"\x94\xc3"
MAX_FRAME = 512             # firmware limit for one framed protobuf
MAX_BUF = 8192
MAX_NODES = 400
MAX_MSGS = 200              # kept in memory and in mt_messages.json
MAX_TEXT_BYTES = 200        # firmware payload limit is 233; leave room
MAX_OUTBOX = 20
MAX_FIELDS = 512
MAX_FPS = 200               # frames handled per second once connected; the rest are counted and dropped
BURST_GRACE = 30            # seconds after setup with no cap: newer firmware sends part of its node list after setup
HEARTBEAT = 300
HANDSHAKE_WAIT = 40
DM_WAIT = 120               # seconds to wait for a delivery receipt
CH_WAIT = 75                # seconds to wait for a rebroadcast to be heard
SEND_GAP = 3                # seconds between messages Scope transmits
STOPPED = "Scope stopped (settings saved or restarting) before it was sent"
MSG_MAX_AGE = 900           # a page message older than 15 minutes is never handed to a radio, even if it waited in the queue
HIST_EVERY = 300
HIST_MAX = 288              # 24 hours of 5-minute samples
CTRL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]+")
HOST = re.compile(r"[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*|[0-9a-f:.]{2,39}", re.I)
SERIAL_OK = re.compile(r"/dev/tty(USB|ACM)\d{1,3}")
SERIAL_NAME = re.compile(r"/dev/(tty(USB|ACM)\d{1,3}|serial/by-id/[\w.:+@-]{1,160})")
MSG_ID = re.compile(r"[0-9a-f]{8,16}")
REPLY_ID = re.compile(r"[0-9a-f]{8}")
PIN_OK = re.compile(r"[0-9]{6}")
TRUST_OK = re.compile(r"[0-9a-f]{8,32}")
FP_OK = re.compile(r"[0-9a-f]{64}")
HX_POLL = 8                 # seconds between reads of a Hoptics MT radio (it refreshes its data every 3 s)
HX_WARMUP, HX_WARMUP_STEP = 30, 3.5   # a radio answering 503 "starting": keep asking this long, this often
HX_MAX_BODY = 512 * 1024
HX_PORTS = {"text": 1, "position": 3, "nodeinfo": 4, "routing": 5, "telemetry": 67, "trace": 70}

PRESETS = ["LongFast", "LongSlow", "VeryLongSlow", "MediumSlow", "MediumFast", "ShortSlow", "ShortFast", "LongModerate", "ShortTurbo", "LongTurbo", "LiteFast", "LiteSlow", "NarrowFast", "NarrowSlow"]
REGIONS = ["UNSET", "US", "EU_433", "EU_868", "CN", "JP", "ANZ", "KR", "TW", "RU", "IN", "NZ_865", "TH", "LORA_24", "UA_433", "UA_868", "MY_433", "MY_919", "SG_923", "PH_433", "PH_868", "PH_915", "ANZ_433", "KZ_433", "KZ_863", "NP_865", "BR_902", "ITU1_2M", "ITU2_2M", "EU_866", "EU_874", "EU_917", "EU_N_868", "ITU3_2M"]
ROLES = ["Client", "Client mute", "Router", "Router client", "Repeater", "Tracker", "Sensor", "TAK", "Client hidden", "Lost and found", "TAK tracker", "Router late", "Client base"]
ROUTING_ERR = {0: "", 1: "no route", 2: "refused (NAK)", 3: "timed out", 4: "no radio interface", 5: "no one heard it (gave up after retries)", 6: "no such channel", 7: "message too large", 8: "no response", 9: "duty-cycle limit reached", 32: "bad request", 33: "not authorised", 34: "encryption failed", 35: "unknown public key (exchange node info first)", 38: "rate limited", 39: "public key send failed"}


def clean(s, n=200):
    s = CTRL.sub(" ", str(s or "")).replace("\r", "")
    return s.strip()[:n]


# ---------------------------------------------------------------- protobuf (just what we need)

class Bad(ValueError):
    pass


def _uv(b, i):
    r = s = 0
    while True:
        if i >= len(b) or s > 63:
            raise Bad("varint")
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        if c < 0x80:
            return r, i
        s += 7


def fields(b):
    """Parse one protobuf message into {field: [(wire, value), ...]}. Strict and bounded."""
    if not isinstance(b, (bytes, bytearray, memoryview)):
        raise Bad("type")
    b = bytes(b)
    out, i, n, cnt = {}, 0, len(b), 0
    while i < n:
        key, i = _uv(b, i)
        f, w = key >> 3, key & 7
        if f == 0 or f > 536870911:
            raise Bad("field")
        if w == 0:
            v, i = _uv(b, i)
        elif w == 1:
            if i + 8 > n:
                raise Bad("short")
            v, i = b[i:i + 8], i + 8
        elif w == 2:
            ln, i = _uv(b, i)
            if ln > n - i:
                raise Bad("length")
            v, i = b[i:i + ln], i + ln
        elif w == 5:
            if i + 4 > n:
                raise Bad("short")
            v, i = b[i:i + 4], i + 4
        else:
            raise Bad("wire")
        cnt += 1
        if cnt > MAX_FIELDS:
            raise Bad("too many fields")
        out.setdefault(f, []).append((w, v))
    return out


def _last(fs, f, w):
    for ww, v in reversed(fs.get(f, ())):
        if ww == w:
            return v
    return None


def pu(fs, f, d=None):
    v = _last(fs, f, 0)
    return d if v is None else v & 0xFFFFFFFF


def pi32(fs, f, d=None):
    v = _last(fs, f, 0)
    if v is None:
        return d
    v &= 0xFFFFFFFF
    return v - (1 << 32) if v >= (1 << 31) else v


def pb(fs, f):
    return _last(fs, f, 0) not in (None, 0)


def pfx(fs, f, d=None):
    v = _last(fs, f, 5)
    return d if v is None else int.from_bytes(v, "little")


def psfx(fs, f, d=None):
    v = _last(fs, f, 5)
    return d if v is None else struct.unpack("<i", v)[0]


def pfl(fs, f, d=None):
    v = _last(fs, f, 5)
    if v is None:
        return d
    x = struct.unpack("<f", v)[0]
    return round(x, 2) if math.isfinite(x) else d


def pbytes(fs, f):
    return _last(fs, f, 2)


def psub(fs, f):
    v = _last(fs, f, 2)
    if v is None:
        return None
    try:
        return fields(v)
    except Bad:
        return None


def ptxt(fs, f, n=64):
    v = _last(fs, f, 2)
    return None if v is None else clean(v.decode("utf-8", "replace"), n)


def _ev(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def ev(f, v):
    return _ev(f << 3) + _ev(v)


def eb(f, b):
    return _ev((f << 3) | 2) + _ev(len(b)) + b


def ef32(f, v):
    return _ev((f << 3) | 5) + int(v & 0xFFFFFFFF).to_bytes(4, "little")


def frame(payload):
    if len(payload) > MAX_FRAME:
        raise Bad("frame too large")
    return START + len(payload).to_bytes(2, "big") + payload


def to_radio_want_config(nonce):
    return frame(ev(3, nonce))


def to_radio_heartbeat():
    return frame(eb(7, b""))


def to_radio_text(pid, to, channel, text, hop_limit, reply=0):
    data = ev(1, 1) + eb(2, text) + (ef32(7, reply) if reply else b"")  # portnum TEXT_MESSAGE_APP, payload, reply_id
    pkt = ef32(2, to) + (ev(3, channel) if channel else b"") + eb(4, data) + ef32(6, pid) + ev(9, hop_limit) + ev(10, 1)
    return frame(eb(1, pkt))


class Deframer:
    """Pulls framed protobufs out of a byte stream; device log text between frames is skipped."""

    def __init__(self):
        self.buf = bytearray()
        self.skipped = 0

    def feed(self, data):
        self.buf += data
        out = []
        while True:
            i = self.buf.find(START)
            if i < 0:
                self.skipped += len(self.buf) - 1 if self.buf else 0
                del self.buf[:-1]                     # keep a possible first half of the marker
                break
            if i:
                self.skipped += i
                del self.buf[:i]
            if len(self.buf) < 4:
                break
            ln = (self.buf[2] << 8) | self.buf[3]
            if ln == 0 or ln > MAX_FRAME:
                del self.buf[:1]                      # not a real frame: resync on the next marker
                continue
            if len(self.buf) < 4 + ln:
                break
            out.append(bytes(self.buf[4:4 + ln]))
            del self.buf[:4 + ln]
        if len(self.buf) > MAX_BUF:
            self.buf.clear()
        return out


# ---------------------------------------------------------------- settings

def is_local(host):
    if host.endswith(".local") or host == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local


def mt_config(raw):
    c = dict(MT_DEFAULTS)
    c["mt_outbox"] = []
    raw = raw if isinstance(raw, dict) else {}
    if raw.get("mt_mode") in ("off", "tcp", "serial", "hoptics"):
        c["mt_mode"] = raw["mt_mode"]
    if raw.get("mt_via") in ("node", "pc"):          # pc: the node is on a computer running Hoptics Link
        c["mt_via"] = raw["mt_via"]
    host = clean(raw.get("mt_host"), 120).lower().strip("[]")
    if host and HOST.fullmatch(host):
        c["mt_host"] = host
    try:
        p = int(raw.get("mt_port"))
        c["mt_port"] = p if 1 <= p <= 65535 else 4403
    except (TypeError, ValueError):
        pass
    dev = clean(raw.get("mt_serial"), 200)
    if SERIAL_NAME.fullmatch(dev) and ".." not in dev:
        c["mt_serial"] = dev
    pin = str(raw.get("mt_pin") or "")
    c["mt_pin"] = pin if PIN_OK.fullmatch(pin) else ""
    trust = str(raw.get("mt_trust") or "")
    c["mt_trust"] = trust if TRUST_OK.fullmatch(trust) else ""
    c["mt_outbox"] = outbox(raw.get("mt_outbox"))
    return c


def outbox(items):
    """Messages the page wants sent: [{id, to, ch, text, ts, reply?}], checked hard."""
    out = []
    if not isinstance(items, list):
        return out
    for it in items[-MAX_OUTBOX:]:
        if not isinstance(it, dict):
            continue
        mid = str(it.get("id", ""))
        text = it.get("text")
        if not MSG_ID.fullmatch(mid) or not isinstance(text, str):
            continue
        text = clean(text, 400)
        tb = text.encode("utf-8")
        if not tb:
            continue
        if len(tb) > MAX_TEXT_BYTES:
            tb = tb[:MAX_TEXT_BYTES]
            text = tb.decode("utf-8", "ignore")
        to = it.get("to", BROADCAST)
        ch = it.get("ch", 0)
        ts = it.get("ts", 0)
        if not (isinstance(to, int) and 1 <= to <= BROADCAST) or not (isinstance(ch, int) and 0 <= ch <= 7):
            continue
        if not isinstance(ts, (int, float)) or not math.isfinite(ts):
            ts = 0
        reply = it.get("reply")                     # packet id being answered: 8 hex digits, else none
        reply = int(reply, 16) if isinstance(reply, str) and REPLY_ID.fullmatch(reply) and int(reply, 16) else 0
        out.append({"id": mid, "to": to, "ch": ch if to == BROADCAST else 0, "text": text, "ts": float(ts), "reply": reply})
    return out


def public_view(c):
    """Settings safe to show on the page: never the PIN."""
    v = {k: c[k] for k in ("mt_mode", "mt_via", "mt_host", "mt_port", "mt_serial")}
    v["mt_pin_set"] = bool(c.get("mt_pin"))
    return v


# ---------------------------------------------------------------- USB ports

def _open_by_others(real):
    """PIDs (other than ours) that have this device open. Only our own account's processes are visible, which is
    the case that matters: openHop and its radio run as the same account as Scope."""
    me, out = os.getpid(), []
    for pid in os.listdir("/proc"):
        if not pid.isdigit() or int(pid) == me:
            continue
        fd_dir = f"/proc/{pid}/fd"
        try:
            for fd in os.listdir(fd_dir):
                try:
                    if os.readlink(f"{fd_dir}/{fd}") == real:
                        out.append(int(pid))
                        break
                except OSError:
                    continue
        except OSError:
            continue
    return out


def _proc_name(pid):
    try:
        with open(f"/proc/{pid}/comm", encoding="utf-8") as f:
            return clean(f.read(), 32)
    except OSError:
        return "another program"


def serial_ports(held=None):
    """USB serial ports on the Pi, with a friendly name and whether something else has them open."""
    seen, out = set(), []
    for path in sorted(glob.glob("/dev/serial/by-id/*"))[:16] + sorted(glob.glob("/dev/ttyUSB*"))[:16] + sorted(glob.glob("/dev/ttyACM*"))[:16]:
        real = os.path.realpath(path)
        if real in seen or not SERIAL_OK.fullmatch(real):
            continue
        seen.add(real)
        by_id = path if path.startswith("/dev/serial/by-id/") else ""
        users = [] if real == held else _open_by_others(real)
        out.append({"path": by_id or real, "dev": real, "name": clean(os.path.basename(by_id).replace("usb-", "").rsplit("-if", 1)[0], 80) if by_id else os.path.basename(real),
                    "busy": bool(users), "by": _proc_name(users[0]) if users else ""})
    return out[:16]


# ---------------------------------------------------------------- links

class LinkError(Exception):
    pass


class TcpLink:
    def __init__(self, host, port, pc=False):
        if not is_local(host):
            raise LinkError("Scope only connects to Meshtastic nodes on your own network")
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except socket.gaierror:
            raise LinkError(f"can't find {host} on your network")
        addrs = [i for i in infos if is_local(i[4][0])]
        if not addrs:
            raise LinkError(f"{host} is not on your local network")
        fam, typ, proto, _, addr = addrs[0]
        s = socket.socket(fam, typ, proto)
        s.settimeout(10)
        try:
            s.connect(addr)
        except ConnectionRefusedError:
            s.close()
            raise LinkError(f"{host}:{port} refused the connection (is Hoptics Link running on that computer, on port {port}?)" if pc
                            else f"{host}:{port} refused the connection (is the node's Wi-Fi on, and is another app connected to it?)")
        except OSError:
            s.close()
            raise LinkError(f"no answer from {host}:{port} (is that computer on, Hoptics Link running, and its firewall letting port {port} in?)" if pc
                            else f"no answer from {host}:{port} (is the node on and on the same Wi-Fi?)")
        s.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        s.setblocking(False)
        self.s, self.label, self.pc = s, f"{host}:{port}", pc

    def read(self, timeout):
        r, _, _ = select.select([self.s], [], [], timeout)
        if not r:
            return b""
        try:
            d = self.s.recv(4096)
        except BlockingIOError:
            return b""
        except OSError:
            raise LinkError("the Wi-Fi link dropped")
        if not d:
            raise LinkError("Hoptics Link closed the connection (was it stopped?)" if self.pc else "the node closed the Wi-Fi link (another app may have connected)")
        return d

    def write(self, b):
        self.s.setblocking(True)
        self.s.settimeout(10)
        try:
            self.s.sendall(b)
        except OSError:
            raise LinkError("the Wi-Fi link dropped while sending")
        finally:
            self.s.setblocking(False)

    def close(self):
        try:
            self.s.close()
        except OSError:
            pass


class SerialLink:
    def __init__(self, path):
        if not SERIAL_NAME.fullmatch(path) or ".." in path:
            raise LinkError("that is not a USB serial port")
        real = os.path.realpath(path)
        if not SERIAL_OK.fullmatch(real):
            raise LinkError("that is not a USB serial port")
        users = _open_by_others(real)
        if users:
            raise LinkError(f"{os.path.basename(real)} is in use by {_proc_name(users[0])}. Scope won't take a port another program has open (it could be your repeater's radio).")
        try:
            fd = os.open(real, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        except PermissionError:
            raise LinkError(f"the repeater account isn't allowed to open {os.path.basename(real)} (it needs to be in the dialout group)")
        except FileNotFoundError:
            raise LinkError(f"{os.path.basename(real)} isn't plugged in")
        except OSError as e:
            raise LinkError(f"can't open {os.path.basename(real)}: {clean(e.strerror, 60)}")
        try:
            fcntl.ioctl(fd, termios.TIOCEXCL)            # nobody else may open it while Scope holds it
            a = termios.tcgetattr(fd)
            a[0] = 0                                      # iflag: raw
            a[1] = 0                                      # oflag: raw
            a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL   # no HUPCL: closing must not reset the board
            a[3] = 0                                      # lflag: raw
            a[4] = a[5] = termios.B115200
            a[6][termios.VMIN] = 0
            a[6][termios.VTIME] = 0
            termios.tcsetattr(fd, termios.TCSANOW, a)
            termios.tcflush(fd, termios.TCIOFLUSH)
        except (OSError, termios.error):
            os.close(fd)
            raise LinkError(f"couldn't set up {os.path.basename(real)}")
        self.fd, self.label, self.real = fd, os.path.basename(real), real
        self.write(b"\xc3" * 32)                          # wake the node's serial API, as the Meshtastic apps do
        time.sleep(0.1)

    def read(self, timeout):
        r, _, _ = select.select([self.fd], [], [], timeout)
        if not r:
            return b""
        try:
            d = os.read(self.fd, 4096)
        except BlockingIOError:
            return b""
        except OSError:
            raise LinkError("the USB link dropped (unplugged?)")
        if not d:
            raise LinkError("the USB link dropped (unplugged?)")
        return d

    def write(self, b):
        end = time.time() + 5
        view = memoryview(b)
        while view:
            try:
                n = os.write(self.fd, view)
                view = view[n:]
            except BlockingIOError:
                if time.time() > end:
                    raise LinkError("the node isn't reading from USB")
                select.select([], [self.fd], [], 0.2)
            except OSError:
                raise LinkError("the USB link dropped while sending")

    def close(self):
        try:
            os.close(self.fd)
        except OSError:
            pass


class NotCleared(Exception):
    """The message expired or Scope is stopping, noticed just before the send went out: nothing was sent."""


class HoldError(LinkError):
    """Don't try again until the settings are saved: a wrong PIN (more tries would lock the Pi out of the radio),
    a changed certificate, or not a Hoptics MT radio."""


class HopticsMtClient:
    """A Hoptics MT radio's own dashboard API, the way its web page uses it: sign in with the PIN on the radio's
    screen, read /json/hoptics, post channel messages to /hoptics/send. One short HTTPS connection per request (the
    radio serves only two at once, so Scope never holds one open and the owner's browser always gets in)."""

    def __init__(self, host, port, pin, data_dir, trust):
        if not is_local(host):
            raise LinkError("Scope only connects to radios on your own network")
        try:
            infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        except socket.gaierror:
            raise LinkError(f"can't find {host} on your network")
        addrs = [i[4] for i in infos if is_local(i[4][0])]
        if not addrs:
            raise LinkError(f"{host} is not on your local network")
        self.addr = addrs[0][:2]                            # connect to this address only (no second name lookup)
        self.hosthdr = f"[{host}]" if ":" in host else host
        self.host, self.pin, self.trust = host, pin, trust
        self.trust_file = os.path.join(data_dir, "mt_cert.json")
        self.cookie, self.label, self.fp = "", host, ""
        self.ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self.ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        self.ctx.check_hostname = False                     # the radio's certificate is its own: pinned below instead
        self.ctx.verify_mode = ssl.CERT_NONE

    def close(self):
        pass

    # ---- the radio's certificate: trusted on the first connection after each Save, then it must never change.
    # A missing record is first enrollment; a readable record from an earlier Save (another trust token) is
    # replaced because that Save asked for it. A damaged or unreadable record is never quietly replaced: it is
    # set aside and the link holds until the next Save (a new trust token) says to trust the radio again.
    def _damaged_marks(self):
        d, base = os.path.dirname(self.trust_file), os.path.basename(self.trust_file) + ".damaged-"
        try:
            return [n[len(base):] for n in os.listdir(d) if n.startswith(base)]
        except OSError:
            return None                                 # can't even list the folder: treat as damaged

    def _damaged(self):
        """Set the bad record aside, tagged with the current Save, and hold until the next Save."""
        tag = self.trust if TRUST_OK.fullmatch(self.trust or "") else "none"   # "none" never matches a Save's token
        try:
            os.replace(self.trust_file, f"{self.trust_file}.damaged-{tag}")
        except FileNotFoundError:
            pass
        except OSError:
            pass                                        # still in place: it stays held either way
        raise HoldError("Scope's saved record of the radio's certificate is damaged or unreadable, so it won't trust "
                        "whatever answers now. Check the radio is yours and on its normal address, then press Save to trust it again")

    def _pinned(self):
        """The pinned fingerprint, or '' when this Save allows enrolling the radio's certificate."""
        try:
            with open(self.trust_file, "rb") as f:
                raw = f.read(4097)
        except FileNotFoundError:
            marks = self._damaged_marks()
            if marks is None or (marks and self.trust in marks) or (marks and not TRUST_OK.fullmatch(self.trust or "")):
                self._damaged()                         # set aside since the last Save: still needs a new Save
            return ""                                   # first enrollment, or the Save after a damaged record
        except OSError:
            self._damaged()
        try:
            t = json.loads(raw.decode("utf-8")) if len(raw) <= 4096 else None
        except (ValueError, UnicodeDecodeError, RecursionError):
            t = None
        if not (isinstance(t, dict) and isinstance(t.get("host"), str) and isinstance(t.get("trust"), str)
                and isinstance(t.get("fp"), str) and FP_OK.fullmatch(t["fp"])):
            self._damaged()
        if t["trust"] != self.trust:
            return ""                                   # a newer Save: trust the radio's certificate again
        if t["host"] != self.host:
            raise HoldError("the radio's address changed without a Save. Press Save in Scope > Meshtastic to trust the radio at the new address")
        return t["fp"]

    def _check_cert(self, der):
        fp = hashlib.sha256(der or b"").hexdigest()
        want = self._pinned()
        if want and not secrets.compare_digest(fp, want):
            raise HoldError("the radio's HTTPS certificate changed since you saved. If you reflashed or reset the radio, "
                           "press Save and connect again to trust its new one; if not, something else on your network is answering")
        if not want:
            tmp = self.trust_file + ".tmp"
            try:
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0), 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump({"host": self.host, "trust": self.trust, "fp": fp}, f)
                    f.flush()
                    os.fsync(f.fileno())                # a power cut mustn't leave a half record (it would hold)
                os.replace(tmp, self.trust_file)
            except OSError:
                raise LinkError("couldn't save the radio's certificate on the Pi")
            for mark in self._damaged_marks() or []:   # enrolled after a Save: the old bad record can go
                try:
                    os.unlink(f"{self.trust_file}.damaged-{mark}")
                except OSError:
                    pass
        self.fp = fp

    def _req(self, method, path, body=None, write=False, cleared=None):
        """One HTTPS request. cleared: a last yes/no asked once connected, right before anything is sent."""
        conn = http.client.HTTPSConnection(self.addr[0], self.addr[1], timeout=15, context=self.ctx)
        try:
            try:
                conn.connect()
            except ConnectionRefusedError:
                raise LinkError(f"{self.host} refused HTTPS (is the radio's Wi-Fi on? Its HTTPS starts a minute after Wi-Fi joins)")
            except OSError:
                raise LinkError(f"no answer from {self.host} over HTTPS (is the radio on and on the same Wi-Fi?)")
            self._check_cert(conn.sock.getpeercert(binary_form=True))   # before the PIN or cookie is sent
            conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            conn.putheader("Host", self.hosthdr)
            conn.putheader("Connection", "close")
            conn.putheader("User-Agent", "HopticsScope")
            if write:
                conn.putheader("X-Hoptics", "1")
                conn.putheader("Content-Type", "text/plain; charset=utf-8")
            if self.cookie:
                conn.putheader("Cookie", f"hx={self.cookie}")
            data = body.encode("utf-8") if body is not None else b""
            if method == "POST":
                conn.putheader("Content-Length", str(len(data)))
            if cleared and not cleared():               # connecting can take many seconds
                raise NotCleared
            conn.endheaders(data if method == "POST" else None)   # the request leaves here, in one go
            r = conn.getresponse()
            out = r.read(HX_MAX_BODY + 1)
            if len(out) > HX_MAX_BODY:
                raise LinkError("the radio sent more data than expected")
            return r.status, r.getheader("Set-Cookie") or "", out
        except (OSError, http.client.HTTPException):
            raise LinkError(f"the link to {self.host} dropped")
        finally:
            conn.close()

    @staticmethod
    def _err(body, default):
        try:
            e = json.loads(body.decode("utf-8")).get("error")
            return clean(e, 120) if isinstance(e, str) and e else default
        except (ValueError, AttributeError, UnicodeDecodeError, RecursionError):
            return default

    def login(self):
        if not PIN_OK.fullmatch(self.pin or ""):
            raise HoldError("enter the 6-digit PIN from the radio (Settings > Connect > Web page) in Scope > Meshtastic")
        self.cookie = ""
        st, ck, body = self._req("POST", "/hoptics/login", self.pin, write=True)
        if st == 200:
            m = re.search(r"(?:^|;\s*)hx=([0-9a-f]{32})(?:;|$)", ck)
            if not m:
                raise LinkError("the radio signed in but sent no session")
            self.cookie = m.group(1)
            return
        if st == 401:
            raise HoldError("the radio didn't accept the PIN. Check it on the radio (Settings > Connect > Web page; a new PIN replaces the old one), enter it in Scope and save")
        if st == 429:
            raise HoldError("the radio is refusing sign-ins for a while after wrong PINs. Wait, check the PIN, then save again")
        if st == 503:
            raise LinkError("the radio is still starting")
        if st == 403 and b"https" in body.lower():
            raise LinkError("the radio wants HTTPS but it isn't ready yet")
        raise LinkError(f"the radio said: {self._err(body, f'HTTP {st}')}")

    def snapshot(self, stop=None):
        relogged, warm_until = False, time.monotonic() + HX_WARMUP
        while True:
            st, _, body = self._req("GET", "/json/hoptics")
            if st == 401 and not relogged:             # session ended (20 min idle, new PIN, radio restarted)
                relogged = True
                self.login()
                continue
            if st == 503:
                # The radio builds this data only while someone is reading it: after a quiet spell the first read
                # answers 503 "starting" and the data is ready ~3 s later. Each read keeps it building, so ask again.
                if time.monotonic() < warm_until:
                    if stop is None:
                        time.sleep(HX_WARMUP_STEP)
                    elif stop.wait(HX_WARMUP_STEP):
                        raise LinkError("stopping")
                    continue
                raise LinkError("the radio isn't sending its dashboard data (is it on its home screen? It only builds it there)")
            if st == 404:
                raise HoldError("that address isn't a Hoptics MT radio (no /json/hoptics). For stock Meshtastic, pick Node Wi-Fi")
            if st != 200:
                raise LinkError(f"the radio said: {self._err(body, f'HTTP {st}')}")
            try:
                j = json.loads(body.decode("utf-8"))
            except (ValueError, UnicodeDecodeError, RecursionError):
                raise LinkError("the radio sent data Scope couldn't read")
            if not isinstance(j, dict) or j.get("v") != 1:
                raise LinkError("this Hoptics MT version sends data Scope doesn't know (update Scope or the radio)")
            return j

    def send(self, ch, text, cleared=None):
        """'' when the radio took it; 'busy' to try again shortly; otherwise why it was refused.
        cleared() is asked before every try, also after signing in again; on False it raises NotCleared, unsent."""
        for attempt in (0, 1):
            st, _, body = self._req("POST", "/hoptics/send", f"{ch}\n{text}", write=True, cleared=cleared)
            if st == 401 and attempt == 0:
                self.login()
                if cleared and not cleared():           # signing in took time: don't even reconnect
                    raise NotCleared
                continue
            if st == 202:
                return ""
            if st == 429:
                return "busy"
            return self._err(body, f"HTTP {st}")
        return "the radio keeps ending the session"


# ---------------------------------------------------------------- the node model

def node_id(num):
    return f"!{num:08x}"


class Mesh:
    def __init__(self, cfg, data_dir):
        self.cfg, self.data = cfg, data_dir
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.thread = None
        self.link = None
        self.state, self.error, self.since = ("off" if cfg["mt_mode"] == "off" else "connecting"), "", 0
        self.my = {}
        self.meta = {}
        self.lora = {}
        self.channels = {}
        self.nodes = {}
        self.msgs = collections.deque(maxlen=MAX_MSGS)
        self.by_pid = {}
        self.queue = collections.deque()
        self.done = collections.OrderedDict()
        self.hist = collections.deque(maxlen=HIST_MAX)
        self.hist_node, self.hist_saved = None, 0.0   # whose history it is, and when it was last written
        self.ports = collections.Counter()
        self.per_min = collections.OrderedDict()
        self.notices = collections.deque(maxlen=5)
        self.local = {}
        self.frames = self.bad = self.dropped = 0
        self.rate = [time.time(), 0]
        self.got_config, self.want = False, None
        self.dirty = True
        self.urgent = True
        self.msgs_dirty = False
        self.last_send = 0.0
        self.hx = {}                                   # Hoptics MT radio extras (version, board, web chat on)
        self.hx_seen = collections.OrderedDict()       # Hoptics MT chat already taken in
        self.hx_mine = {}                              # our own messages on a Hoptics MT radio, for reach updates
        self.hx_pkts = None
        self._load()

    # ---- persistence (messages and which outbox items were already handled)
    def _path(self, name):
        return os.path.join(self.data, name)

    def _load(self):
        try:
            with open(self._path("mt_messages.json"), encoding="utf-8") as f:
                saved = json.load(f)
            for m in saved.get("msgs", [])[-MAX_MSGS:]:
                if isinstance(m, dict) and isinstance(m.get("text"), str) and isinstance(m.get("k"), str):
                    m = {k: m[k] for k in ("k", "id", "t", "from", "to", "ch", "text", "snr", "rssi", "hops", "mine", "st", "err", "mqtt", "emoji", "reply", "name", "rf", "rfh", "gw", "hxk") if k in m}
                    m["text"] = clean(m["text"], 400)
                    if m.get("st") in ("sending", "sent"):
                        m["st"] = "unknown"           # the service restarted before an answer came
                    self.msgs.append(m)
            now = time.time()
            for r in saved.get("hist", [])[-HIST_MAX:]:
                if isinstance(r, list) and len(r) == 4 and all(v is None or (type(v) in (int, float) and abs(v) < 1e12) for v in r) and r[0] and now - 86400 < r[0] <= now:
                    self.hist.append(r)
            self.hist_node = saved.get("hist_node") if isinstance(saved.get("hist_node"), int) else None
            for i in saved.get("done", [])[-200:]:
                if isinstance(i, str) and MSG_ID.fullmatch(i):
                    self.done[i] = 1
        except (OSError, ValueError, RecursionError, AttributeError, TypeError):
            pass

    def save(self, force=False):
        """Write messages and the handled-ids list to disk, flushed to the card. True when it is safely there."""
        with self.lock:
            if not (self.msgs_dirty or force):
                return True
            self.msgs_dirty = False
            body = {"msgs": list(self.msgs), "done": list(self.done)[-200:],
                    "hist": list(self.hist), "hist_node": self.hist_node}
            self.hist_saved = time.time()
        tmp = None
        try:
            fd, tmp = tempfile.mkstemp(dir=self.data, prefix=".mt_messages-", suffix=".tmp")
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(body, f, separators=(",", ":"))
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp, 0o600)
            os.replace(tmp, self._path("mt_messages.json"))
            tmp = None
            dfd = os.open(self.data, os.O_RDONLY)
            try:
                os.fsync(dfd)                      # make the rename itself survive a power cut
            finally:
                os.close(dfd)
            return True
        except OSError:
            with self.lock:
                self.msgs_dirty = True             # try again next round
            return False
        finally:
            if tmp:
                try:
                    os.unlink(tmp)
                except OSError:
                    pass

    # ---- control from the main loop
    def start(self):
        if self.cfg["mt_mode"] == "off":
            return
        self.thread = threading.Thread(target=self.run, name="hoptics-meshtastic", daemon=True)
        self.thread.start()

    def shutdown(self, deadline=None):
        """Stop the link thread, waiting no later than `deadline` (time.monotonic()), then save."""
        self.stop.set()
        if self.thread:
            left = 2.0 if deadline is None else deadline - time.monotonic() - 0.5   # keep ~0.5 s for the save
            self.thread.join(timeout=max(0.0, left))
        self.save(force=True)

    def take_outbox(self, items):
        """New messages from the page. Already-handled ids are ignored; very old ones are marked expired.

        At most once: an id is written to disk as handled (fsynced) *before* it can reach the
        radio. If that write fails the message is not sent at all, so a crash or restart can
        never hand the same message to the node twice."""
        now = time.time()
        fresh = []
        with self.lock:
            queued = {q["id"] for q in self.queue}
            for it in items:
                if it["id"] in self.done or it["id"] in queued:
                    continue
                self.done[it["id"]] = 1
                while len(self.done) > 400:
                    self.done.popitem(last=False)
                key = f"c:{it['ch']}" if it["to"] == BROADCAST else f"d:{it['to']}"
                m = {"k": key, "id": it["id"], "t": now, "from": self.my.get("num"), "to": it["to"], "ch": it["ch"], "text": it["text"], "mine": True, "st": "sending"}
                if it.get("reply"):
                    m["reply"] = f"{it['reply']:08x}"
                age = now - it["ts"] / 1000 if it["ts"] else 0.0
                if abs(age) > MSG_MAX_AGE:
                    m["st"], m["err"] = "failed", "too old to send (the page and the Pi clocks disagree, or it waited too long)"
                elif self.cfg["mt_mode"] == "off":
                    m["st"], m["err"] = "failed", "Meshtastic is off in Scope"
                else:
                    # rechecked just before each hand-over to the radio (queue waits, busy retries, slow polls)
                    it = dict(it, exp=time.monotonic() + min(MSG_MAX_AGE, MSG_MAX_AGE - age))
                    fresh.append((it, m))
                self.msgs.append(m)
                self.msgs_dirty = self.dirty = self.urgent = True
        if not fresh:
            return
        ok = self.save(force=True)                 # the "handled" mark must be on disk before any send
        with self.lock:
            for it, m in fresh:
                if ok:
                    self.queue.append(it)
                else:
                    m["st"], m["err"] = "failed", "not sent: Scope couldn't save its send record (is the SD card full or read-only?). Send again when it's fixed"
            self.msgs_dirty = self.dirty = self.urgent = True

    # ---- the link thread
    def _set(self, state, error=""):
        with self.lock:
            if state == "live" and self.state != "live":
                self.since = int(time.time())
            self.state, self.error = state, error
            self.dirty = self.urgent = True

    def run(self):
        backoff = 5
        while not self.stop.is_set():
            try:
                self._session()
                backoff = 5
            except HoldError as e:                     # retrying can't help (or would lock the Pi out): wait for a Save
                self._set("failed", str(e))
                self._fail_pending("Scope isn't connected to the radio")
                self.stop.wait()
                break
            except LinkError as e:
                self._set("failed", str(e))
            except Exception as e:  # keep running whatever the node sends
                self._set("failed", f"unexpected problem: {type(e).__name__}")
            finally:
                if self.link:
                    self.link.close()
                    self.link = None
            self._fail_pending(STOPPED if self.stop.is_set() else "the link to the node dropped before it answered")
            if self.stop.wait(backoff):
                break
            backoff = min(backoff * 2, 60)

    def _session(self):
        self._set("connecting")
        c = self.cfg
        if c["mt_mode"] == "hoptics":
            return self._hoptics_session()
        if c["mt_mode"] == "tcp":
            if not c["mt_host"]:
                raise LinkError("enter the address in Scope > Meshtastic")
            self.link = TcpLink(c["mt_host"], c["mt_port"], pc=c["mt_via"] == "pc")
        else:
            if not c["mt_serial"]:
                raise LinkError("pick the node's USB port in Scope > Meshtastic")
            self.link = SerialLink(c["mt_serial"])
        nonce = secrets.randbelow(0x7FFFFFFF) + 1
        self.link.write(to_radio_want_config(nonce))
        df = Deframer()
        self.want, self.got_config = nonce, False
        t0 = last_beat = time.time()
        last_hist = 0
        while not self.stop.is_set():
            data = self.link.read(1.0)
            if data:
                for fr in df.feed(data):
                    self._frame(fr)
            now = time.time()
            if not self.got_config and now - t0 > HANDSHAKE_WAIT:
                raise LinkError("the node didn't answer (is it plugged into that computer, and is Hoptics Link showing \"Node found\"?)" if c["mt_mode"] == "tcp" and c["mt_via"] == "pc"
                                else "the node didn't answer (is it a Meshtastic node? Try unplugging it and plugging it back in)")
            if self.got_config:
                if now - last_beat > HEARTBEAT:
                    self.link.write(to_radio_heartbeat())
                    last_beat = now
                self._send_queued()
                self._timeouts(now)
                if now - last_hist > HIST_EVERY:
                    self._sample(now)
                    last_hist = now

    # ---- a Hoptics MT radio over its HTTPS dashboard API
    def _hoptics_session(self):
        c = self.cfg
        if not c["mt_host"]:
            raise HoldError("enter the radio's address in Scope > Meshtastic")
        port = 443 if c["mt_port"] == 4403 else c["mt_port"]       # 4403 is the TCP API's port, left from another mode
        cl = self.link = HopticsMtClient(c["mt_host"], port, c["mt_pin"], self.data, c["mt_trust"])
        cl.login()
        with self.lock:
            for m in self.msgs:
                if m.get("id"):
                    self.hx_seen[m["id"]] = 1
                if m.get("hxk"):
                    self.hx_seen[m["hxk"]] = 1
                    self.hx_mine[m["hxk"]] = m
            self.hx_pkts = None
        next_poll = last_hist = 0.0
        while not self.stop.is_set():
            now = time.time()
            if now >= next_poll:
                j = cl.snapshot(self.stop)
                with self.lock:
                    self._apply_hx(j, now)
                    if self.state != "live":
                        self.state, self.error, self.since = "live", "", int(now)
                    self.dirty = True
                next_poll = now + HX_POLL
                if self.stop.is_set():                 # a poll can take ~30 s while the radio warms up
                    break
            self._send_hx(cl)
            self._timeouts(now)
            if now - last_hist > HIST_EVERY:
                self._sample(now)
                last_hist = now
            self.stop.wait(0.5)

    def _mark(self, mid, st, err):
        with self.lock:
            for m in self.msgs:
                if m.get("id") == mid and m.get("mine"):
                    m["st"], m["err"] = st, err
                    break
            self.msgs_dirty = self.dirty = self.urgent = True

    def _cleared(self, it):
        """Last check right before a message is handed to the radio: Scope isn't stopping, and it isn't too old.
        False means it must not be sent (it has been marked failed)."""
        if self.stop.is_set():
            self._fail_pending(STOPPED)           # it is still "sending", so this marks it too
            return False
        if time.monotonic() >= it.get("exp", 0):
            self._mark(it["id"], "failed", "too old to send: it waited more than 15 minutes for the radio")
            return False
        return True

    def _send_hx(self, cl):
        if time.time() - self.last_send < SEND_GAP:
            return
        with self.lock:
            if not self.queue:
                return
            it = self.queue.popleft()
            chans = {ch["i"] for ch in self.channels.values()}
        if not self._cleared(it):
            return
        why = ""
        if it["to"] != BROADCAST:
            why = "direct messages can't go through a Hoptics MT radio's web link yet (channel messages only). Use Pi USB or My computer for DMs"
        elif not self.hx.get("chat"):
            why = "web chat is off on the radio: turn it on there (Settings > Connect), then send again"
        elif it["ch"] not in chans:
            why = "that channel isn't on the radio"
        if not why:
            text = re.sub(r"\s+", " ", it["text"]).strip()
            while len(text.encode("utf-8")) > MAX_TEXT_BYTES:
                text = text[:-1]
            if text and not self._cleared(it):         # again: the checks above can't take long, but be exact
                return
            try:
                why = cl.send(it["ch"], text, lambda: self._cleared(it)) if text else "nothing to send"
            except NotCleared:                         # expired or stopping while connecting or signing in again
                return                                 # _cleared has already marked it failed
            if why == "busy":
                with self.lock:
                    self.queue.appendleft(it)          # the radio had a full queue: try again after the gap
                self.last_send = time.time()
                return
            self.last_send = time.time()
        with self.lock:
            for m in self.msgs:
                if m.get("id") == it["id"] and m.get("mine"):
                    if why:
                        m["st"], m["err"] = "failed", why
                    else:
                        m["st"], m["sent"], m["text"] = "sent", time.time(), text
                        self.by_pid[it["id"]] = m      # _timeouts marks it "quiet" if no repeat is heard
                    break
            self.msgs_dirty = self.dirty = self.urgent = True

    def _apply_hx(self, j, now):
        """Take in one /json/hoptics reading. Every value is type- and range-checked; unknown keys are ignored."""
        def num(v, lo, hi):
            return v if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and lo <= v <= hi else None

        def hexnum(v):
            return int(v[1:], 16) if isinstance(v, str) and re.fullmatch(r"![0-9a-f]{8}", v) else None

        def txt(v, n):
            return clean(v, n) if isinstance(v, str) else ""

        me = hexnum(j.get("me"))
        radio = j.get("radio") if isinstance(j.get("radio"), dict) else {}
        stats = j.get("stats") if isinstance(j.get("stats"), dict) else {}
        self.my = {"num": me, "pio": "hoptics"}
        self.meta = {"fw": txt(j.get("fw"), 32), "board": txt(j.get("board"), 40)}
        preset = re.sub(r"\s+", "", txt(radio.get("preset"), 24))
        hop = num(radio.get("hops"), 1, 7)
        self.lora = {"preset": preset or "Custom", "use_preset": bool(preset), "region": txt(radio.get("region"), 16) or "?",
                     "hop": int(hop) if hop else 3, "power": num(radio.get("txdbm"), -10, 40), "mhz": num(radio.get("mhz"), 100, 3000)}
        chat_on = isinstance(j.get("chans"), list)
        self.hx = {"ui": txt(j.get("ui"), 40), "board": self.meta["board"], "chat": chat_on, "mqtt": stats.get("mqttUp") is True,
                   "clock": j.get("clock") is True}
        self.channels = {}
        for ch in (j.get("chans") or [])[:8] if chat_on else []:
            i = num(ch.get("i"), 0, 7) if isinstance(ch, dict) else None
            if i is not None:
                i = int(i)
                self.channels[i] = {"i": i, "name": txt(ch.get("name"), 12), "primary": i == 0, "open": None}
        # nodes
        nodes = {}
        for raw in (j.get("nodes") or [])[:MAX_NODES] if isinstance(j.get("nodes"), list) else []:
            if not isinstance(raw, dict):
                continue
            n_ = hexnum(raw.get("id"))
            if not n_ or n_ == BROADCAST:
                continue
            n = {"n": n_, "id": node_id(n_), "long": txt(raw.get("long"), 40), "short": txt(raw.get("short"), 6),
                 "role": txt(raw.get("role"), 20), "mqtt": raw.get("mqtt") is True}
            for key, src, lo, hi in (("last", "last", 0, now + 86400), ("hops", "hops", 0, 15), ("snr", "snr", -40, 40), ("rssi", "rssi", -200, 20),
                                     ("bat", "batt", 0, 101), ("v", "volt", 0, 30), ("cu", "ch", 0, 100), ("au", "air", 0, 100), ("up", "up", 0, 10 ** 9)):
                v = num(raw.get(src), lo, hi)
                if v is not None:
                    n[key] = v
            lat, lon = num(raw.get("lat"), -90, 90), num(raw.get("lon"), -180, 180)
            if lat is not None and lon is not None and (lat or lon):
                n["lat"], n["lon"] = round(lat, 5), round(lon, 5)
            city = txt(raw.get("city"), 80)
            if city:
                n["city"] = city
            env = raw.get("env") if isinstance(raw.get("env"), dict) else {}
            for key, src, lo, hi in (("temp", "t", -80, 100), ("hum", "h", 0, 100), ("press", "p", 300, 1200)):
                v = num(env.get(src), lo, hi)
                if v is not None:
                    n[key] = v
            if n_ == me:
                self.meta["role"] = n["role"]
            nodes[n_] = n
        self.nodes = nodes
        # this radio's counters
        loc = j.get("local") if isinstance(j.get("local"), dict) else {}
        self.local = {k: int(v) if k != "cu" and k != "au" and k != "noise" else v for k, v in
                      ((k, num(loc.get(src), -200 if k == "noise" else 0, 10 ** 9)) for k, src in
                       (("tx", "tx"), ("rx", "rx"), ("bad", "bad"), ("online", "online"), ("total", "total"), ("dupe", "dupe"),
                        ("relay", "relay"), ("noise", "noise"), ("cu", "ch"), ("au", "air"))) if v is not None}
        up = num(loc.get("up"), 0, 10 ** 9)
        if up is not None and me in self.nodes and "up" not in self.nodes[me]:
            self.nodes[me]["up"] = int(up)
        ports = stats.get("ports") if isinstance(stats.get("ports"), dict) else {}
        self.ports = collections.Counter({pn: int(v) for name, pn in HX_PORTS.items() if (v := num(ports.get(name), 0, 10 ** 9)) is not None})
        pk = num(stats.get("pkts"), 0, 10 ** 12)
        if pk is not None:
            if self.hx_pkts is not None and pk >= self.hx_pkts:
                m = int(now // 60) * 60
                self.per_min[m] = self.per_min.get(m, 0) + int(pk - self.hx_pkts)
                while len(self.per_min) > 60:
                    self.per_min.popitem(last=False)
            self.hx_pkts = pk
        # channel chat (only when the owner turned web chat on at the radio; never direct messages)
        for raw in (j.get("chat") or [])[-160:] if isinstance(j.get("chat"), list) else []:
            if not isinstance(raw, dict):
                continue
            frm, ci, t = hexnum(raw.get("from")), num(raw.get("ci"), 0, 7), num(raw.get("t"), 0, 2 ** 32)
            text = txt(raw.get("text"), 400)
            if frm is None or ci is None or t is None or not text:
                continue
            ci = int(ci)
            key = hashlib.sha256(f"{ci}|{frm}|{int(t)}|{text}".encode("utf-8")).hexdigest()[:16]
            reach = {k: int(v) for k in ("rf", "rfh", "gw") if (v := num(raw.get(k), 0, 999)) is not None}
            if frm == me:
                m = self.hx_mine.get(key)
                if m is None:
                    m = next((x for x in reversed(self.msgs) if x.get("mine") and x.get("k") == f"c:{ci}" and x.get("text") == text
                              and x.get("st") in ("sent", "quiet") and not x.get("hxk") and now - x.get("sent", 0) < 600), None)
                    if m is not None:
                        m["hxk"] = key
                        self.hx_mine[key] = m
                        self.hx_seen[key] = 1
                if m is not None:
                    if reach and any(reach.get(k, 0) != m.get(k) for k in reach):
                        m.update(reach)
                        if (reach.get("rf") or reach.get("gw")) and m.get("st") in ("sent", "quiet"):
                            m["st"] = "heard"
                            m["rtt"] = round(now - m.get("sent", now), 1)
                            self.by_pid.pop(m.get("id"), None)
                        self.msgs_dirty = self.urgent = True
                    continue
            if key in self.hx_seen:
                continue
            self.hx_seen[key] = 1
            while len(self.hx_seen) > 800:
                self.hx_seen.popitem(last=False)
            hops = num(raw.get("hops"), 0, 15)
            n = self.nodes.get(frm, {})
            m = {"k": f"c:{ci}", "id": key, "t": int(t) if self.hx["clock"] and abs(t - now) < 86400 * 365 else int(now), "from": frm, "to": BROADCAST,
                 "ch": ci, "text": text, "name": n.get("long") or n.get("short") or node_id(frm), "hops": int(hops) if hops is not None else None,
                 "mqtt": raw.get("mqtt") is True, "mine": frm == me}
            if frm == me:
                m.update(reach, st="heard" if reach.get("rf") or reach.get("gw") else "sent", hxk=key)
                self.hx_mine[key] = m
            self.msgs.append(m)
            self.msgs_dirty = self.urgent = True
        while len(self.hx_mine) > 100:
            self.hx_mine.pop(next(iter(self.hx_mine)))

    def _send_queued(self):
        while True:
            if time.time() - self.last_send < SEND_GAP:
                return                                 # spaced out to be kind to the mesh's airtime
            with self.lock:
                if not self.queue:
                    return
                it = self.queue.popleft()
                hop = self.lora.get("hop") or 3
            if not self._cleared(it):
                continue
            pid = secrets.randbelow(0xFFFFFFFE) + 1
            self.link.write(to_radio_text(pid, it["to"], it["ch"], it["text"].encode("utf-8"), max(1, min(7, hop)), it.get("reply", 0)))
            self.last_send = time.time()
            with self.lock:
                for m in self.msgs:
                    if m.get("id") == it["id"] and m.get("mine"):
                        m["st"], m["pid"], m["sent"] = "sent", pid, time.time()
                        self.by_pid[pid] = m
                        break
                while len(self.by_pid) > 100:
                    self.by_pid.pop(next(iter(self.by_pid)))
                self.msgs_dirty = self.dirty = self.urgent = True

    def _timeouts(self, now):
        with self.lock:
            for pid, m in list(self.by_pid.items()):
                wait = CH_WAIT if m["to"] == BROADCAST else DM_WAIT
                if m.get("st") == "sent" and now - m.get("sent", now) > wait:
                    m["st"] = "quiet"
                    self.by_pid.pop(pid, None)
                    self.msgs_dirty = self.dirty = self.urgent = True

    def _fail_pending(self, why):
        with self.lock:
            for m in self.msgs:
                if m.get("mine") and m.get("st") == "sending":
                    m["st"], m["err"] = "failed", why
                    self.msgs_dirty = self.dirty = self.urgent = True
            self.queue.clear()

    def _sample(self, now):
        with self.lock:
            me = self.nodes.get(self.my.get("num"), {})
            if me:
                if self.hist_node != self.my.get("num"):      # another node now: its history starts fresh
                    self.hist.clear()
                    self.hist_node = self.my.get("num")
                while self.hist and self.hist[0][0] < now - 86400:
                    self.hist.popleft()
                if self.hist and now - self.hist[-1][0] < HIST_EVERY - 5:
                    return                          # reconnected: keep to one reading every 5 minutes
                if now - self.hist_saved > 1800:
                    self.msgs_dirty = True          # written every half hour and at shutdown, to spare the SD card
                self.hist.append([int(now), me.get("bat"), me.get("cu"), me.get("au")])
                self.dirty = True

    # ---- frames
    def _frame(self, fr):
        now = time.time()
        if now - self.rate[0] >= 1:
            self.rate = [now, 0]
        self.rate[1] += 1
        if self.rate[1] > MAX_FPS and getattr(self, "got_config", False) and now - getattr(self, "config_at", 0) > BURST_GRACE:
            self.dropped += 1                      # the node list arrives in one burst at connect: never cap that
            return
        self.frames += 1
        try:
            fs = fields(fr)
            with self.lock:
                self._from_radio(fs, now)
                self.dirty = True
        except Exception:                              # one bad frame never drops the link
            self.bad += 1

    def _from_radio(self, fs, now):
        if 2 in fs:
            p = psub(fs, 2)
            if p:
                self._packet(p, now)
        elif 3 in fs:                                          # my_info
            m = psub(fs, 3) or {}
            self.my = {"num": pu(m, 1), "reboots": pu(m, 8), "pio": ptxt(m, 13, 40) or ""}
        elif 4 in fs:                                          # node_info
            n = psub(fs, 4)
            if n:
                self._node_info(n, now)
        elif 5 in fs:                                          # config
            c = psub(fs, 5) or {}
            lo = psub(c, 6)
            if lo is not None:
                preset, region = pu(lo, 2, 0), pu(lo, 7, 0)
                use = pb(lo, 1)
                self.lora = {"preset": PRESETS[preset] if use and preset < len(PRESETS) else "Custom", "use_preset": use,
                             "region": REGIONS[region] if region < len(REGIONS) else "?", "hop": max(1, min(7, pu(lo, 8, 3) or 3)),
                             "tx": pb(lo, 9), "power": pi32(lo, 10, 0), "sf": pu(lo, 4, 0), "bw": pu(lo, 3, 0), "cr": pu(lo, 5, 0)}
            dv = psub(c, 1)
            if dv is not None:
                r = pu(dv, 1, 0)
                self.meta["role"] = ROLES[r] if r < len(ROLES) else "?"
        elif 7 in fs:                                          # config_complete_id
            if pu(fs, 7) == self.want:
                self.got_config = self.urgent = True
                self.config_at = now
                self.state, self.error = "live", ""
                self.since = int(now)
        elif 10 in fs:                                         # channel
            c = psub(fs, 10)
            if c:
                idx, role = pi32(c, 1, 0), pu(c, 3, 0)
                st = psub(c, 2) or {}
                if 0 <= idx <= 7:
                    if role == 0:
                        self.channels.pop(idx, None)
                    else:
                        psk = pbytes(st, 2) or b""
                        name = ptxt(st, 3, 12) or ""
                        self.channels[idx] = {"i": idx, "name": name, "primary": role == 1,
                                              "open": len(psk) == 0 or (len(psk) == 1 and psk[0] in (0, 1))}
        elif 13 in fs:                                         # metadata
            m = psub(fs, 13) or {}
            self.meta.update({"fw": ptxt(m, 1, 32) or "", "hw": pu(m, 9, 0)})
        elif 16 in fs:                                         # client notification
            m = psub(fs, 16) or {}
            msg = ptxt(m, 4, 160)
            if msg:
                self.notices.append({"t": int(now), "text": msg})
        elif 8 in fs:                                          # rebooted
            self.notices.append({"t": int(now), "text": "The node restarted."})

    def _node(self, num):
        n = self.nodes.get(num)
        if n is None:
            if len(self.nodes) >= MAX_NODES:
                oldest = min(self.nodes, key=lambda k: self.nodes[k].get("last") or 0)
                if oldest == self.my.get("num"):
                    return {}
                self.nodes.pop(oldest)
            n = self.nodes[num] = {"n": num, "id": node_id(num)}
        return n

    def _user(self, n, u):
        n["long"] = ptxt(u, 2, 40) or n.get("long") or ""
        n["short"] = ptxt(u, 3, 6) or n.get("short") or ""
        hw = pu(u, 5)
        if hw is not None:
            n["hw"] = hw
        role = pu(u, 7, 0)                    # left out of the message when it is the default, Client
        n["role"] = ROLES[role] if role < len(ROLES) else "?"
        n["lic"] = pb(u, 6)

    def _pos(self, n, p):
        lat, lon = psfx(p, 1), psfx(p, 2)
        if lat is not None and lon is not None and (lat or lon):
            lat, lon = lat / 1e7, lon / 1e7
            if -90 <= lat <= 90 and -180 <= lon <= 180:
                n["lat"], n["lon"] = round(lat, 5), round(lon, 5)
                alt = pi32(p, 3)
                if alt is not None and -500 < alt < 12000:
                    n["alt"] = alt

    def _dm(self, n, d):
        for key, f, fn in (("bat", 1, pu), ("v", 2, pfl), ("cu", 3, pfl), ("au", 4, pfl), ("up", 5, pu)):
            v = fn(d, f)
            if v is not None:
                n[key] = v

    def _node_info(self, ni, now):
        num = pu(ni, 1)
        if not num or num == BROADCAST:
            return
        n = self._node(num)
        if not n:
            return
        u = psub(ni, 2)
        if u:
            self._user(n, u)
        p = psub(ni, 3)
        if p:
            self._pos(n, p)
        snr = pfl(ni, 4)
        if snr is not None and snr:
            n["snr"] = snr
        lh = pfx(ni, 5)
        if lh and lh <= now + 86400:
            n["last"] = lh
        d = psub(ni, 6)
        if d:
            self._dm(n, d)
        hops = pu(ni, 9)
        if hops is not None and 9 in ni:
            n["hops"] = min(hops, 15)
        n["mqtt"] = pb(ni, 8)
        n["fav"] = pb(ni, 10)

    def _packet(self, p, now):
        frm, to = pfx(p, 1, 0), pfx(p, 2, 0)
        if not frm:
            return
        d = psub(p, 4)
        n = self._node(frm)
        if n:
            n["last"] = int(now)
            snr = pfl(p, 8)
            if snr is not None and frm != self.my.get("num"):
                n["snr"] = snr
            rssi = pi32(p, 12)
            if rssi:
                n["rssi"] = rssi
            hs, hl = pu(p, 15), pu(p, 9)
            if hs and hl is not None and hs >= hl:
                n["hops"] = min(hs - hl, 15)
            n["mqtt"] = pb(p, 14)
        if d is None:
            return
        port = pu(d, 1, 0)
        self.ports[port] += 1
        while len(self.ports) > 40:
            self.ports.pop(next(iter(self.ports)))
        m = int(now // 60) * 60
        self.per_min[m] = self.per_min.get(m, 0) + 1
        while len(self.per_min) > 60:
            self.per_min.popitem(last=False)
        payload = pbytes(d, 2) or b""
        if port == 1:
            self._text(p, d, frm, to, payload, now)
        elif port == 3 and n:
            try:
                self._pos(n, fields(payload))
            except Bad:
                self.bad += 1
        elif port == 4 and n:
            try:
                self._user(n, fields(payload))
            except Bad:
                self.bad += 1
        elif port == 67:
            try:
                t = fields(payload)
            except Bad:
                self.bad += 1
                return
            dm = psub(t, 2)
            if dm and n:
                self._dm(n, dm)
            env = psub(t, 3)
            if env and n:
                for key, f in (("temp", 1), ("hum", 2), ("press", 3)):
                    v = pfl(env, f)
                    if v is not None and v:
                        n[key] = v
            ls = psub(t, 6)
            if ls and frm == self.my.get("num"):
                self.local = {"tx": pu(ls, 4, 0), "rx": pu(ls, 5, 0), "bad": pu(ls, 6, 0), "online": pu(ls, 7, 0), "total": pu(ls, 8, 0),
                              "dupe": pu(ls, 9, 0), "relay": pu(ls, 10, 0), "noise": pi32(ls, 15), "cu": pfl(ls, 2), "au": pfl(ls, 3)}
        elif port == 5:
            rid = pfx(d, 6)
            if rid and rid in self.by_pid:
                try:
                    err = pu(fields(payload), 3, 0)
                except Bad:
                    err = 0
                msg = self.by_pid[rid]
                if err:
                    msg["st"], msg["err"] = "failed", ROUTING_ERR.get(err, f"error {err}")
                    self.by_pid.pop(rid, None)
                elif msg["to"] != BROADCAST and frm == msg["to"]:
                    msg["st"] = "delivered"
                    msg["rtt"] = round(now - msg.get("sent", now), 1)
                    self.by_pid.pop(rid, None)
                elif msg.get("st") == "sent":
                    msg["st"] = "heard"                    # a neighbour was heard passing it on
                    msg["rtt"] = round(now - msg.get("sent", now), 1)
                    if msg["to"] == BROADCAST:
                        self.by_pid.pop(rid, None)
                self.msgs_dirty = self.urgent = True

    def _text(self, p, d, frm, to, payload, now):
        text = clean(payload.decode("utf-8", "replace"), 400)
        if not text:
            return
        ch = pu(p, 3, 0) if to == BROADCAST else 0
        me = self.my.get("num")
        key = f"c:{min(ch, 7)}" if to == BROADCAST else f"d:{to if frm == me else frm}"
        hs, hl = pu(p, 15), pu(p, 9)
        n = self.nodes.get(frm, {})
        m = {"k": key, "id": f"{pfx(p, 6, 0):08x}", "t": int(now), "from": frm, "to": to, "ch": ch, "text": text,
             "name": n.get("long") or n.get("short") or node_id(frm), "snr": pfl(p, 8), "rssi": pi32(p, 12),
             "hops": (hs - hl) if hs and hl is not None and hs >= hl else None, "mqtt": pb(p, 14), "mine": frm == me}
        emoji, reply = pfx(d, 8), pfx(d, 7)
        if emoji:
            m["emoji"] = True
        if reply:
            m["reply"] = f"{reply:08x}"
        self.msgs.append(m)
        self.msgs_dirty = self.urgent = True

    # ---- for runtime.json
    def snapshot(self, ports=None):
        now = time.time()
        with self.lock:
            self.dirty = self.urgent = False
            me = self.nodes.get(self.my.get("num"), {})
            nodes = sorted(self.nodes.values(), key=lambda n: -(n.get("last") or 0))[:300]
            hw = self.meta.get("hw")
            return {
                "settings": public_view(self.cfg), "state": self.state, "error": self.error, "since": self.since,
                "my": {**self.my, "id": node_id(self.my["num"]) if self.my.get("num") else "", "long": me.get("long", ""), "short": me.get("short", ""),
                       "fw": self.meta.get("fw", ""), "hw": hw, "role": self.meta.get("role", ""),
                       "hoptics": "hoptics" in (self.my.get("pio", "") + self.meta.get("fw", "")).lower(), "board": self.meta.get("board", "")},
                "hx": dict(self.hx),
                "lora": self.lora, "channels": [dict(c, name=c["name"] or (self.lora.get("preset") if c["primary"] and self.lora.get("preset") not in (None, "Custom") else "Primary" if c["primary"] else f"Channel {c['i']}")) for c in (self.channels[i] for i in sorted(self.channels))],
                "nodes": nodes, "msgs": list(self.msgs)[-150:],
                "done": list(self.done)[-60:], "hist": [r for r in self.hist if r[0] >= time.time() - 86400],
                "per_min": [[k, v] for k, v in self.per_min.items() if k > now - 3600],
                "ports": dict(self.ports), "local": self.local, "notices": list(self.notices),
                "frames": self.frames, "bad": self.bad, "dropped": self.dropped,
                "serial_ports": ports if ports is not None else [],
            }
