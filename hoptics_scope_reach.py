"""Hoptics Reach: where packets went, for Hoptics Scope.

Asks the CoreScope server set on the Network page (there is no default) and hands the page trimmed, checked answers:
  packet  every observer's report of one packet, with the route it took to each of them
  links   which repeaters hear a node and which it hears, over the last 3 days
  find    nodes by name or key
  test    waits for a node's next advert, then follows it (for setting up a new node)

The page asks by saving "reach_ask" in the plugin's settings (the service opens no port); answers go in runtime.json.
Read-only: nothing is sent on the mesh from here. One request at a time, https only, no redirects, every reply
size-capped and every field checked before use.

Standard library only.
"""
import collections
import json
import re
import threading
import time
import urllib.error
import urllib.parse

import hoptics_scope_net as net

MAX_REPLY = 1024 * 1024
MAX_REPORTS = 300          # observer reports kept per packet
MAX_HOPS = 160             # different repeaters looked up per packet
MAX_PLACES = 4             # candidates kept for a short code more than one repeater shares
KEEP = 4                   # answers kept in runtime.json...
KEEP_S = 180               # ...for three minutes (the page keeps its own copy)
LINKS_DAYS = (3, 1)        # a busy server can take most of a minute to add up a week; if 3 days is slow too, 1 will do
TEST_WAIT = 120            # seconds a test waits for the node's advert...
TEST_AFTER = 45            # ...and keeps collecting after the first report
TEST_EVERY = 5
CACHE_MAX = 4000           # looked-up path codes remembered
CACHE_S = 6 * 3600
LIVE_EVERY = 15            # seconds between lookups for the live map
LIVE_HOPS = 60

HASH = re.compile(r"[0-9A-Fa-f]{16}")
KEY = re.compile(r"[0-9a-f]{64}")
HOP = re.compile(r"(?:[0-9A-F]{2}){1,3}")
ASK_ID = re.compile(r"[\w-]{1,32}")
KINDS = ("packet", "links", "find", "test", "stop")


class ReachError(Exception):
    pass


def ask_config(raw):
    """A checked request from config.json, or None."""
    a = raw.get("reach_ask") if isinstance(raw, dict) else None
    if not isinstance(a, dict) or a.get("kind") not in KINDS or not isinstance(a.get("id"), str) or not ASK_ID.fullmatch(a["id"]):
        return None
    out = {"id": a["id"], "kind": a["kind"], "hash": "", "key": "", "q": net.text(a.get("q"), 40)}
    if isinstance(a.get("hash"), str) and HASH.fullmatch(a["hash"]):
        out["hash"] = a["hash"].lower()
    if isinstance(a.get("key"), str) and KEY.fullmatch(a["key"].lower()):
        out["key"] = a["key"].lower()
    ok = {"packet": out["hash"], "links": out["key"], "find": len(out["q"]) >= 2, "test": out["key"] or len(out["q"]) >= 2, "stop": True}
    return out if ok[out["kind"]] else None


def spot(o):
    """(lat, lon) or (None, None): out of range and 0,0 count as not shared."""
    lat, lon = net._num(o.get("lat"), -85, 85, 5), net._num(o.get("lon"), -180, 180, 5)
    return (None, None) if lat is None or lon is None or (abs(lat) < 0.01 and abs(lon) < 0.01) else (lat, lon)


def count(v):
    return v if isinstance(v, int) and not isinstance(v, bool) and 0 <= v < 10 ** 9 else 0


def rows(v, n):
    return [x for x in v[:n] if isinstance(x, dict)] if isinstance(v, list) else []


def loads(v):
    try:
        return json.loads(v) if isinstance(v, str) and len(v) < 8192 else v
    except (ValueError, RecursionError):
        return None


def parse_path(v):
    """A report's route as upper-case hop codes, or None when it isn't one."""
    if v in (None, "", "null"):
        return []                                # heard straight from the sender
    p = loads(v)
    if not isinstance(p, list) or len(p) > 64:
        return None
    p = [str(x).upper() for x in p]
    return p if all(HOP.fullmatch(x) for x in p) else None


def parse_reports(raw):
    """CoreScope /api/traces reply -> [{o: observer key, n: name, s: snr, p: [hops]}]."""
    out = []
    for r in rows(raw.get("traces") if isinstance(raw, dict) else None, MAX_REPORTS):
        oid, path = net.observer_key(r.get("observer")), parse_path(r.get("path_json"))
        if oid and path is not None:
            out.append({"o": oid, "n": net.text(r.get("observer_name"), 32), "s": net._num(r.get("snr"), -40, 40), "p": path})
    return out


def parse_places(raw):
    """/api/resolve-hops reply -> {code: {"sure": bool, "c": [[name, lat, lon, key prefix]]}}."""
    res = raw.get("resolved") if isinstance(raw, dict) else None
    out = {}
    for hop, v in list(res.items())[:MAX_HOPS] if isinstance(res, dict) else ():
        if not HOP.fullmatch(str(hop).upper()) or not isinstance(v, dict):
            continue
        cand = rows(v.get("candidates"), 60)
        out[hop.upper()] = {"sure": len(cand) == 1 and v.get("confidence") == "unique_prefix", "n": len(cand),
                            "c": [[net.text(c.get("name"), 32), *spot(c), str(c.get("pubkey") or "")[:12].upper()] for c in cand[:MAX_PLACES]]}
    return out


def parse_node(n):
    key = str(n.get("public_key") or n.get("pubkey") or "").lower()
    if not KEY.fullmatch(key):
        return None
    lat, lon = spot(n)
    return {"key": key, "name": net.text(n.get("name"), 32), "role": net.text(n.get("role"), 12), "lat": lat, "lon": lon,
            "last": net.text(n.get("last_seen"), 30)}


def parse_links(raw, days):
    if not isinstance(raw, dict) or not isinstance(raw.get("links"), list):
        raise ReachError("The server's reply wasn't understood.")
    links = []
    for l in rows(raw["links"], 300):
        lat, lon = spot(l)
        links.append({"name": net.text(l.get("name"), 32), "key": str(l.get("pubkey") or "")[:12].upper(), "we": count(l.get("we_hear")),
                      "they": count(l.get("they_hear")), "lat": lat, "lon": lon})
    links.sort(key=lambda l: -(l["we"] + l["they"]))
    direct = [{"name": net.text(d.get("name"), 32), "n": count(d.get("count")), "snr": net._num(d.get("avg_snr"), -40, 40)}
              for d in rows(raw.get("direct_observers"), 30)]
    win = raw.get("window") if isinstance(raw.get("window"), dict) else {}
    return {"days": days, "links": links[:80], "more": max(0, len(links) - 80), "direct": direct,
            "known": bool(raw.get("reliable_tokens")), "partial": win.get("truncated") is True}


class Reach(threading.Thread):
    """Answers the page's requests on its own thread, so a slow server never holds up the service. Daemon."""

    def __init__(self, cfg, ua, col, seen=None, fetch=None):
        super().__init__(daemon=True, name="hoptics-reach")
        self.base = net.directory_base(cfg["net_url"]) if cfg["net_source"] == "corescope" and cfg["net_url"] else None
        self.ua, self.col = ua, col
        self.fetch = fetch or (lambda url: net.fetch_json(url, ua, MAX_REPLY))
        self.lock = threading.Lock()
        self.wake, self.stop, self.fresh = threading.Event(), threading.Event(), threading.Event()
        self.next = None
        self.last_id = seen                      # a request left in the settings from before a restart isn't run again
        self.results = collections.OrderedDict()
        self.cache = collections.OrderedDict()   # path code -> (when, place)
        self.live_at = 0.0

    # ------------------------------------------------ called by the service's main loop
    def ask(self, a):
        with self.lock:
            if not a or a["id"] == self.last_id:
                return
            self.last_id, self.next = a["id"], a
        self.wake.set()

    def snapshot(self, live_hops=()):
        now = time.time()
        with self.lock:
            for k in [k for k, r in self.results.items() if r["at"] < now - KEEP_S]:
                del self.results[k]
            return {"server": self.base or "", "results": {k: dict(r) for k, r in self.results.items()},
                    "places": {h: self.cache[h][1] for h in live_hops if h in self.cache and self.cache[h][1]["n"]}}

    def shutdown(self):
        self.stop.set()
        self.wake.set()

    # ------------------------------------------------ the worker
    def _put(self, a, **kw):
        with self.lock:
            self.results.pop(a["id"], None)
            self.results[a["id"]] = {"id": a["id"], "kind": a["kind"], "at": int(time.time()), "done": True, "error": "", **kw}
            while len(self.results) > KEEP:
                self.results.popitem(last=False)
        self.fresh.set()

    def _get(self, path, **q):
        if self.stop.is_set():
            raise ReachError("Stopping.")
        try:
            return self.fetch(self.base + path + ("?" + urllib.parse.urlencode(q) if q else ""))
        except urllib.error.HTTPError as e:
            e.close()
            if e.code == 404:
                return None
            raise ReachError("The server is busy. Try again in a few seconds." if e.code in (429, 503) else f"The server answered with an error ({e.code}).") from None
        except net.NetError as e:
            raise ReachError(f"The server's {e}.") from None
        except (ValueError, RecursionError):
            raise ReachError("The server's reply wasn't understood.") from None
        except OSError as e:
            raise ReachError(f"Couldn't reach the server: {net.friendly(getattr(e, 'reason', None) if isinstance(getattr(e, 'reason', None), Exception) else e)}.") from None

    def places(self, hops):
        """Look up path codes, remembering answers. Returns {code: place} for the ones the server knew about."""
        now = time.time()
        with self.lock:
            want = [h for h in hops if h not in self.cache or self.cache[h][0] < now - CACHE_S]
        for i in range(0, len(want), 60):
            part = want[i:i + 60]
            got = parse_places(self._get("/api/resolve-hops", hops=",".join(part)))
            with self.lock:
                for h in part:
                    self.cache.pop(h, None)
                    self.cache[h] = (now, got.get(h) or {"sure": False, "n": 0, "c": []})
                while len(self.cache) > CACHE_MAX:
                    self.cache.popitem(last=False)
        with self.lock:
            return {h: self.cache[h][1] for h in hops if h in self.cache}

    def packet(self, h):
        """Everything the server knows about one packet, or None if it hasn't seen it."""
        info = self._get("/api/packets", hash=h, limit=1)
        info = (rows(info.get("packets") if isinstance(info, dict) else None, 1) or [None])[0]
        if not info or str(info.get("hash")).lower() != h:
            return None
        reports = parse_reports(self._get("/api/traces/" + h))
        rt, ty = info.get("route_type"), info.get("payload_type")
        flood = rt in (0, 1) and ty != 9          # only a flood's path lists the repeaters that carried it
        if not flood:
            for r in reports:
                r["p"] = []
        hops = list(dict.fromkeys(x for r in reports for x in r["p"]))[:MAX_HOPS]
        origin = None
        d = loads(info.get("decoded_json"))
        if ty == 4 and isinstance(d, dict):
            origin = parse_node({**d, "public_key": d.get("pubKey")})
        with self.col.lock:                       # observers' own places, from the server's observer list
            seen = {r["o"]: self.col.directory.get(r["o"]) or {} for r in reports}
        return {"hash": h, "type": ty if isinstance(ty, int) else -1, "flood": flood, "t": net.text(info.get("first_seen"), 30),
                "origin": origin, "reports": reports, "places": self.places(hops),
                "observers": {o: [e.get("region", ""), e.get("lat"), e.get("lon")] for o, e in seen.items()}}

    def find(self, q, exact=False):
        r = self._get("/api/nodes/search", q=q)
        out = [n for n in map(parse_node, rows(r.get("nodes") if isinstance(r, dict) else None, 200)) if n]
        same = [n for n in out if n["name"].lower() == q.lower() or n["key"].startswith(q.lower())]
        return same if exact else (same + [n for n in out if n not in same])[:12]

    def adverts(self, key):
        r = self._get("/api/packets", node=key, type=4, limit=25)
        out = []
        for p in rows(r.get("packets") if isinstance(r, dict) else None, 25):
            d = loads(p.get("decoded_json"))
            if isinstance(d, dict) and str(d.get("pubKey")).lower() == key and HASH.fullmatch(str(p.get("hash"))):
                out.append(str(p["hash"]).lower())
        return out

    def _newer(self):
        with self.lock:
            return self.next is not None

    def test(self, a):
        """Wait for the node's next advert, then follow it, reporting progress as it goes."""
        t0, key, node, first = time.time(), a["key"], None, 0.0
        if not key:
            m = self.find(a["q"], exact=True)
            if len(m) > 1:
                return self._put(a, choose=m[:12])
            if m:
                node, key = m[0], m[0]["key"]
        old = set(self.adverts(key)) if key else set()
        self._put(a, done=False, state="listening", node=node, until=int(t0 + TEST_WAIT))
        best = None
        while not self.stop.is_set() and not self._newer():
            now = time.time()
            if now > (first + TEST_AFTER if first else t0 + TEST_WAIT):
                break
            if self.wake.wait(min(TEST_EVERY, max(0.1, t0 + TEST_WAIT + TEST_AFTER - now))):
                self.wake.clear()
                continue
            try:
                if not key:                       # a node no server had heard before: it appears once its advert is in
                    m = self.find(a["q"], exact=True)
                    if len(m) == 1:
                        node, key = m[0], m[0]["key"]
                if key and not best:
                    new = [h for h in self.adverts(key) if h not in old]
                    best = {"hash": new[0]} if new else None
                if best:
                    p = self.packet(best["hash"])
                    if p and p["reports"]:
                        first, best = first or time.time(), p
                        self._put(a, done=False, state="heard", node=p["origin"] or node, until=int(first + TEST_AFTER), packet=p)
            except ReachError as e:               # one bad poll doesn't end the test
                self._put(a, done=False, state="heard" if first else "listening", node=node, note=str(e),
                          until=int(first + TEST_AFTER if first else t0 + TEST_WAIT), **({"packet": best} if first else {}))
        self._put(a, state="heard" if first else "nothing", node=(best or {}).get("origin") or node, **({"packet": best} if first else {}))

    def _answer(self, a):
        if a["kind"] == "stop":
            return
        if not self.base:
            raise ReachError("Pick a CoreScope server first.")
        if a["kind"] == "packet":
            p = self.packet(a["hash"])
            if not p:
                raise ReachError("This server hasn't seen that packet.")
            self._put(a, packet=p)
        elif a["kind"] == "links":
            for days in LINKS_DAYS:
                try:
                    r = self._get(f"/api/nodes/{a['key']}/reach", days=days)
                    break
                except ReachError:
                    if days == LINKS_DAYS[-1]:
                        raise
            if r is None:
                raise ReachError("This server doesn't know that node yet.")
            out = parse_links(r, days)
            with self.col.lock:                   # which of them are observers, from the server's observer list
                for l in out["links"]:
                    l["obs"] = l["key"] in self.col.directory
            self._put(a, **out)
        elif a["kind"] == "find":
            self._put(a, nodes=self.find(a["q"]))
        else:
            self.test(a)

    def _live(self):
        """Names and places for the codes in packets crossing the live map. 1-byte codes are left to the page:
        across a whole region they match far too many repeaters to look up."""
        if not self.base or time.time() - self.live_at < LIVE_EVERY:
            return
        self.live_at = time.time()
        with self.lock:
            want = [h for h in self.col.live_hops() if len(h) > 2 and h not in self.cache][:LIVE_HOPS]
        if want:
            try:
                self.places(want)
            except ReachError:
                self.live_at += 60               # leave a struggling server alone for a while

    def run(self):
        while not self.stop.is_set():
            if not self._newer():                # one may have come in while the last was being answered
                self.wake.wait(LIVE_EVERY)
            self.wake.clear()
            if self.stop.is_set():
                return
            with self.lock:
                a, self.next = self.next, None
            try:
                if a:
                    self._answer(a)
                else:
                    self._live()
            except ReachError as e:
                if a:
                    self._put(a, error=str(e))
            except Exception as e:               # never let one odd reply end the thread
                if a:
                    self._put(a, error=f"Something in the reply wasn't expected ({type(e).__name__}).")
