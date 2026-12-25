"""Hoptics Scope: which channels the repeater heard over the last week, and what used the air over the last day.

openHop hands its stored packets to a web page whole, a few thousand at a time, which takes a small Pi a long time and
can't cover a busy week, and it can use up the Pi's memory. This reads them straight from openHop's own database on the Pi instead: once for the past week,
then only what is new each minute. Airtime is added up inside the database. It keeps counts, never message text: a channel is recognised by the 2-byte check on
the packet, and nothing is ever decrypted.

The same database holds keys and tokens, so the connection is opened read-only and may read the packets table and
nothing else (see _guard). When the database can't be read, the page falls back to openHop's API.
"""
import collections
import hashlib
import hmac
import json
import math
import pathlib
import re
import threading
import time

try:
    import sqlite3
except ImportError:              # a Python built without it: the page uses openHop's API
    sqlite3 = None

WINDOWS = (24, 72, 168)          # hours
SPAN = 168 * 3600
SLOTS = 24
AIR = (1, 6, 24)                 # hours
CHUNK = 400                      # rows per read, with a pause between: openHop is using the same Pi
MAX_MSGS = 40000                 # about 10 MB; a busier mesh covers less than the week, and the page says so
MAX_ROWS = 80                    # channels listed per window
MAX_NAMES = 100
EVERY = 60
PUBLIC = bytes.fromhex("8b3387e9c5cdea6ac9e5edbaa115cd72")   # MeshCore's well-known Public channel
# the same list as KNOWN in frontend/src/insightlib.js (tests/test_chan.py compares them)
KNOWN = ("Public #test #testing #bot #bots #ping #echo #chat #general #local #random #hello #mesh #meshcore #meshtastic #wardriving "
         "#ham #hamradio #aprs #emergency #sos #alert #alerts #weather #wx #news #repeater #repeaters #tech #dev #games #jokes "
         "#openbot #porchlight #noise #music #space #bikes #hiking #offgrid").split()
NAME = re.compile(r"#[a-z0-9][a-z0-9-]{0,29}")
HEX = re.compile(r"(?:[0-9A-Fa-f]{2}){19,256}")
HOP = re.compile(r"(?:[0-9A-Fa-f]{2}){1,3}")


def names_of(raw):
    """The channel names the page saved: ones the owner added, and the hashtag channels on their companion."""
    out = []
    for k in ("chan_names", "chan_own"):
        v = raw.get(k)
        out += [x for x in (v if isinstance(v, list) else [])[:MAX_NAMES] if isinstance(x, str) and NAME.fullmatch(x)]
    return tuple(dict.fromkeys(out))


def regions_of(raw):
    v = raw.get("net_regions")
    tidy = ("#" + x.strip().lower().lstrip("#") for x in (v if isinstance(v, list) else [])[:50] if isinstance(x, str))
    return tuple(x for x in tidy if NAME.fullmatch(x))


def radio_of(raw):
    """The repeater's radio settings, saved by the page: (spreading factor, bandwidth in Hz, coding rate, preamble) or None."""
    v = raw.get("air_radio")
    if not (isinstance(v, list) and len(v) == 4 and all(type(x) in (int, float) and math.isfinite(x) for x in v)):
        return None
    sf, bw, cr, pre = v
    return (int(sf), bw, cr, pre) if 5 <= sf <= 12 and 1000 <= bw <= 2e6 and 5 <= cr <= 8 and 1 <= pre <= 65535 else None


def airtime_ms(size, radio):
    """How long a packet of `size` bytes holds the channel. The same sum as airtimeMs in frontend/src/insightlib.js."""
    sf, bw, cr, pre = radio
    sym = 2 ** sf / bw
    bits = 8 * size + 16 - 4 * sf + (0 if sf <= 6 else 8) + 20
    return (pre + (6.25 if sf <= 6 else 4.25) + 8 + math.ceil(max(bits, 0) / (4 * (sf - 2) if sym * 1000 >= 16 else 4 * sf)) * cr) * sym * 1000


def airtime(con, radio, hours, now):
    """Airtime by packet type: [type, packets, ms heard, ms sent, [ms in each slot]]. SQLite does the grouping, so no packets are held here."""
    start, step = now - hours * 3600, hours * 3600 / SLOTS
    types, memo, copies = {}, {}, 0.0
    for slot, kind, size, sent, heard, dup, n in con.execute(
            "SELECT min(?, CAST((timestamp - ?) / ? AS INTEGER)), type, length, transmitted != 0, "
            "transmitted = 0 OR rx_radio_id IS NOT NULL OR ifnull(rssi, 0) != 0 OR ifnull(snr, 0) != 0, is_duplicate != 0, count(*) "
            "FROM packets WHERE timestamp >= ? AND timestamp <= ? GROUP BY 1, 2, 3, 4, 5, 6", (SLOTS - 1, start, step, start, now)):
        size = max(1, min(512, size)) if isinstance(size, int) and size else 32
        ms = memo.setdefault(size, airtime_ms(size, radio)) * n
        t = types.setdefault(kind if isinstance(kind, int) and 0 <= kind <= 15 else -1, [0, 0.0, 0.0, [0.0] * SLOTS])
        t[0] += n
        t[1] += ms if heard else 0
        t[2] += ms if sent else 0
        t[3][slot] += ms * (bool(heard) + bool(sent))
        copies += ms if dup and heard else 0
    return {"copies": round(copies), "types": [[k, n, round(h), round(s), [round(x) for x in b]] for k, (n, h, s, b) in types.items()]}


def key_of(name):
    """A hashtag channel's key is the start of the hash of its name: (code, name, key as MeshCore pads it)."""
    secret = PUBLIC if name == "Public" else hashlib.sha256(name.encode()).digest()[:16]
    return hashlib.sha256(secret).digest()[0], name, secret.ljust(32, b"\0")


def find_db(data):
    """openHop's database: its storage folder is the one its plugins folder sits in."""
    for d in list(pathlib.Path(data).resolve().parents)[:4]:
        f = d / "repeater.db"
        if f.is_file():
            return f
    return None


def _guard(action, table, *_):
    ok = action in (sqlite3.SQLITE_SELECT, sqlite3.SQLITE_FUNCTION) or (action == sqlite3.SQLITE_READ and table == "packets")
    return sqlite3.SQLITE_OK if ok else sqlite3.SQLITE_DENY


def open_db(path):
    con = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5, isolation_level=None)
    con.set_authorizer(_guard)
    return con


def hops_of(route, path):
    """How many repeaters passed it on before it got here. Only a flood packet's path says so."""
    if route not in (0, 1) or not isinstance(path, str) or len(path) > 4096:
        return 0
    try:
        p = json.loads(path)
    except (ValueError, RecursionError):
        return 0
    return min(64, sum(1 for x in p if HOP.fullmatch(str(x)))) if isinstance(p, list) else 0


class Tally:
    """Messages heard, each counted once however many copies came in."""

    def __init__(self, names):
        self.keys = [key_of(n) for n in dict.fromkeys(names)]
        self.msgs = collections.OrderedDict()          # packet hash -> (time, channel, hops)
        self.cut = 0.0                                 # newest message dropped to save memory

    def add(self, t, route, h, payload, path):
        if not (isinstance(t, (int, float)) and math.isfinite(t) and isinstance(h, str) and h and len(h) <= 128) or h in self.msgs:
            return
        if not isinstance(payload, str) or not HEX.fullmatch(payload):
            return
        b = bytes.fromhex(payload)
        if (len(b) - 3) % 16:
            return
        name = next((n for code, n, key in self.keys if code == b[0] and hmac.new(key, b[3:], hashlib.sha256).digest()[:2] == b[1:3]), "")
        self.msgs[h] = (t, (name, b[0]), hops_of(route, path))
        while len(self.msgs) > MAX_MSGS:
            self.cut = max(self.cut, self.msgs.popitem(last=False)[1][0])

    def expire(self, before):
        for h in [h for h, m in self.msgs.items() if m[0] < before]:
            del self.msgs[h]

    def window(self, hours, now):
        start, by = now - hours * 3600, {}
        for t, ch, hops in self.msgs.values():
            if start <= t <= now:
                c = by.setdefault(ch if ch[0] else ("", ch[1]), [[], 0, [0] * SLOTS])
                c[0].append(hops)
                c[1] = max(c[1], t)
                c[2][min(SLOTS - 1, int((t - start) / (hours * 3600) * SLOTS))] += 1
        rows = []
        for (name, code), (hops, last, slots) in by.items():
            hops.sort()
            n = len(hops)
            rows.append([name, "%02X" % code, n, (hops[(n - 1) // 2] + hops[n // 2]) / 2, int(last), slots])
        rows.sort(key=lambda r: (-r[2], -r[4]))
        return {"n": sum(r[2] for r in rows), "named": sum(1 for r in rows if r[0]), "unknown": sum(1 for r in rows if not r[0]), "rows": rows[:MAX_ROWS]}


class Channels(threading.Thread):
    """Keeps the counts current, channels and airtime, on its own thread, so a slow SD card never holds up the service. Daemon."""

    def __init__(self, data, raw):
        super().__init__(daemon=True, name="hoptics-channels")
        self.data = data
        self.wake, self.stop, self.fresh = threading.Event(), threading.Event(), threading.Event()
        self.lock = threading.Lock()
        self.want = (names_of(raw), regions_of(raw), radio_of(raw))
        self.snap = {"state": "reading", "names": []}

    # ------------------------------------------------ called by the service's main loop
    def settings(self, raw):
        want = (names_of(raw), regions_of(raw), radio_of(raw))
        with self.lock:
            if want == self.want:
                return
            self.want = want
        self.wake.set()

    def snapshot(self):
        with self.lock:
            return self.snap

    def shutdown(self):
        self.stop.set()
        self.wake.set()

    # ------------------------------------------------ the worker
    def _publish(self, snap):
        with self.lock:
            self.snap = snap
        self.fresh.set()

    def read(self, tally, last, now):
        """Add what openHop stored after row `last`; None starts a week back. Returns the newest row and the oldest time."""
        con = open_db(find_db(self.data))
        try:
            top = con.execute("SELECT max(id) FROM packets").fetchone()[0] or 0
            # a Pi without a clock battery can store a few packets as 1970 before it learns the time
            oldest = con.execute("SELECT timestamp FROM packets WHERE timestamp > 1600000000 ORDER BY timestamp LIMIT 1").fetchone()
            if last is None:
                first = con.execute("SELECT id FROM packets WHERE timestamp >= ? ORDER BY timestamp LIMIT 1", (now - SPAN,)).fetchone()
                last = first[0] - 1 if first else top
            while last < top and not self.stop.is_set():
                # "+type": go by row number, not by openHop's index on the type, which would sort every channel packet it has
                rows = con.execute("SELECT id, timestamp, route, packet_hash, payload, original_path FROM packets "
                                   "WHERE id > ? AND id <= ? AND +type = 5 ORDER BY id LIMIT ?", (last, top, CHUNK)).fetchall()
                for r in rows:
                    tally.add(*r[1:])
                last = rows[-1][0] if len(rows) == CHUNK else top
                self.stop.wait(0.05)
            return last, oldest[0] if oldest else now
        finally:
            con.close()

    def air(self, radio, now):
        """On its own, so a database without one of these columns only costs the airtime."""
        try:
            con = open_db(find_db(self.data))
            try:
                return {str(h): airtime(con, radio, h, now) for h in AIR}
            finally:
                con.close()
        except Exception:
            return None

    def run(self):
        tally = last = used = None
        shown, fails = 0.0, 0
        while not self.stop.is_set():
            self.wake.clear()
            with self.lock:
                want = self.want
            try:
                if not used or want[:2] != used[:2]:   # new names: go through the week again and name what can be named
                    tally, last = Tally((*KNOWN, *want[1], *want[0])), None
                now = time.time()
                last, oldest = self.read(tally, last, now)
                if self.stop.is_set():
                    return
                now = time.time()
                tally.expire(max(now - SPAN, oldest - 1))    # older than a week, or openHop's history was cleared
                if want != used or now - shown >= 300:       # the page doesn't need every minute, and the SD card is spared
                    self._publish({"state": "ok", "at": int(now), "oldest": int(oldest), "since": int(max(oldest, tally.cut)), "names": list(want[0]),
                                   "windows": {str(h): tally.window(h, now) for h in WINDOWS},
                                   "radio": want[2], "air": self.air(want[2], int(now)) if want[2] else None})
                    shown = now
                used, fails = want, 0
            except Exception:                          # no database, no access, or a layout this doesn't know: say so, keep trying
                fails += 1                             # one busy moment is fine: the next read picks up where this one stopped
                if fails >= 3 or self.snapshot()["state"] == "reading":
                    if self.snapshot()["state"] != "none":
                        self._publish({"state": "none", "names": []})
                    used = None
            self.wake.wait(min(600, EVERY * (1 + fails * 3)))
