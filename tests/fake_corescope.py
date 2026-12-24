"""A pretend CoreScope server for the Reach tests and the mock dashboard: invented repeaters, observers and packets."""
import hashlib, json, math, random, urllib.parse

ME = "5e29d0b6" + "11" * 28
LAT, LON = 38.68, -121.21


class Fake:
    def __init__(self, seed=7, n=110):
        r = random.Random(seed)
        self.calls, self.adverts, self.r = [], {}, r
        self.nodes = [{"public_key": ME, "name": "Bluffs <b>G3</b>", "role": "repeater", "lat": LAT, "lon": LON, "last_seen": "2026-12-24T20:00:00Z"}]
        spine = [(LAT - i * 0.22 + r.uniform(-.1, .1), LON + math.sin(i / 2) * .8) for i in range(16)]
        for i in range(n):
            la, lo = spine[min(15, i * 16 // n)]
            self.nodes.append({"public_key": "%064x" % r.getrandbits(256), "name": r.choice(["Ridge", "Tower", "Canyon", "Water Tank", "Oak Hill", "Mesa", "Quarry"]) + f" {i}", "role": "repeater",
                               "lat": la + r.uniform(-.14, .14), "lon": lo + r.uniform(-.2, .2), "last_seen": "2026-12-24T20:00:00Z"})
        self.nodes[9].update(lat=None, lon=None); self.nodes[14].update(lat=0, lon=0)
        self.nodes.append({"public_key": self.code(self.nodes[20]).lower() + "ab" * 30, "name": "Same Code Far Away", "role": "repeater", "lat": 45.0, "lon": -93.0, "last_seen": ""})
        self.obs = {("%064X" % r.getrandbits(256)): (n["name"].split()[0] + " Obs", n["lat"], n["lon"], r.choice(["SMF", "SFO", "SJC", "FAT"])) for n in r.sample(self.nodes[1:80], 26)}

    def code(self, n):
        return n["public_key"][:4].upper()

    def routes(self, h, origin=None):
        """One packet spreading: real parent links, seeded by its hash."""
        r = random.Random(h); reps = [n for n in self.nodes[1:-1]]
        far = lambda a, b: math.hypot((a["lat"] or LAT) - (b["lat"] or LAT), (a["lon"] or LON) - (b["lon"] or LON))
        me = self.nodes[0]
        start = min(reps, key=lambda n: far(n, me) + r.random() * .1)
        path = {self.code(start): [self.code(start)], self.code(me): [self.code(start), self.code(me)]}; at = {self.code(start): start, self.code(me): me}
        if origin == ME:
            path, at = {}, {}
            for n in sorted(reps, key=lambda n: far(n, me))[:4]: path[self.code(n)] = [self.code(n)]; at[self.code(n)] = n
        for n in sorted(reps, key=lambda n: far(n, me)):
            c = self.code(n)
            if c in path or r.random() < .25: continue
            up = min((k for k in at if k != self.code(start) or origin), key=lambda k: far(at[k], n) + len(path[k]) * .02)
            if far(at[up], n) < .6 and len(path[up]) < 20: path[c] = path[up] + [c]; at[c] = n
        out = []
        for oid, (name, la, lo, reg) in self.obs.items():
            near = sorted(at, key=lambda k: far(at[k], {"lat": la, "lon": lo}))[:3]
            for k in near[: r.randint(1, 3)]:
                if far(at[k], {"lat": la, "lon": lo}) < .7:
                    out.append({"observer": oid + (f"@g1@{reg}" if r.random() < .3 else ""), "observer_name": name, "time": "", "snr": round(r.uniform(-12, 10), 1) if r.random() < .7 else None, "rssi": None, "path_json": json.dumps(path[k])})
        return out

    def advert(self, key, name="New Roof <img src=x>", lat=38.75, lon=-121.1):
        h = hashlib.sha256(f"{key}{len(self.adverts)}".encode()).hexdigest()[:16]
        self.adverts[h] = {"pubKey": key, "name": name, "lat": lat, "lon": lon}
        if all(n["public_key"] != key for n in self.nodes):
            self.nodes.append({"public_key": key, "name": name, "role": "repeater", "lat": lat, "lon": lon, "last_seen": "2026-12-24T21:00:00Z"})
        return h

    def fetch(self, url):
        self.calls.append(url); u = urllib.parse.urlsplit(url); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path
        assert u.scheme == "https", url
        if p == "/api/packets" and "hash" in q:
            a = self.adverts.get(q["hash"])
            if q["hash"].startswith("dead"): return {"packets": []}
            return {"packets": [{"hash": q["hash"], "route_type": 1, "payload_type": 4 if a else 5, "first_seen": "2026-12-24T21:16:19Z", "decoded_json": json.dumps(a or {"type": "CHAN"})}]}
        if p == "/api/packets":
            return {"packets": [{"hash": h, "payload_type": 4, "decoded_json": json.dumps(a)} for h, a in reversed(self.adverts.items()) if a["pubKey"] == q["node"]]}
        if p.startswith("/api/traces/"):
            h = p.rsplit("/", 1)[1]; return {"traces": self.routes(h, (self.adverts.get(h) or {}).get("pubKey"))}
        if p == "/api/resolve-hops":
            out = {}
            for c in q["hops"].split(","):
                m = [n for n in self.nodes if n["public_key"].upper().startswith(c)]
                out[c] = {"name": None, "confidence": "unique_prefix" if len(m) == 1 else "ambiguous" if m else "no_match", "candidates": [{"name": n["name"], "pubkey": n["public_key"], "lat": n["lat"], "lon": n["lon"]} for n in m]}
            return {"resolved": out}
        if p == "/api/nodes/search":
            k = q["q"].lower(); return {"nodes": [n for n in self.nodes if k in n["name"].lower() or n["public_key"].startswith(k)]}
        if p.endswith("/reach"):
            r = random.Random(3)
            return {"window": {"days": 7, "truncated": False}, "reliable_tokens": ["5E29"], "direct_observers": [{"name": "Ridge Obs", "count": 40, "avg_snr": 5.5}],
                    "links": [{"name": n["name"], "pubkey": n["public_key"], "lat": n["lat"], "lon": n["lon"], "we_hear": int(10 ** r.uniform(0, 4)), "they_hear": 0 if i % 7 == 0 else int(10 ** r.uniform(0, 4))} for i, n in enumerate(self.nodes[1:32])]}
        raise AssertionError(url)
