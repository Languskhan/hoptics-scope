"""Reach service tests: requests, trimming, hostile replies, the new-node test, limits. Run: python3 tests/test_reach.py"""
import email.message, json, os, sys, threading, time, urllib.error
sys.path[:0] = [os.path.dirname(os.path.dirname(os.path.abspath(__file__))), os.path.dirname(os.path.abspath(__file__))]
import hoptics_scope_net as n
import hoptics_scope_reach as r
from fake_corescope import Fake, ME

# ---- requests from the settings file: only well-formed ones get through
ok = {"id": "a1", "kind": "packet", "hash": "ABCDEF0123456789"}
assert r.ask_config({"reach_ask": ok})["hash"] == "abcdef0123456789"
for bad in (None, 5, [], {**ok, "id": "../x"}, {**ok, "id": 4}, {**ok, "kind": "rm"}, {**ok, "hash": "abc"}, {**ok, "hash": "../../etc/passwd"}, {**ok, "hash": ["a"]},
            {"id": "a", "kind": "links", "key": "zz"}, {"id": "a", "kind": "links", "key": "ab" * 31}, {"id": "a", "kind": "find", "q": "x"}, {"id": "a", "kind": "test"}, {"id": "a", "kind": "find", "q": None}):
    assert r.ask_config({"reach_ask": bad}) is None, bad
assert r.ask_config([]) is None and r.ask_config({"reach_ask": {"id": "s", "kind": "stop"}})

# ---- replies: anything odd is dropped, never trusted
assert r.parse_path('["AAAA","bbbb"]') == ["AAAA", "BBBB"] and r.parse_path(None) == [] and r.parse_path("[]") == []
for bad in ('["zz"]', '["AAA"]', '{"a":1}', "nope", '["AAAAAAAA"]', json.dumps(["AA"] * 65), "[" * 5000, 7):
    assert r.parse_path(bad) is None, bad[:20] if isinstance(bad, str) else bad
key = "A1B2C3D4E5F6" + "0" * 52
t = {"traces": [{"observer": key + "@g3909@SMF", "observer_name": "Hill\x07 <b>", "snr": "nan", "path_json": '["AAAA"]'}, {"observer": "x", "path_json": "[]"}, {"observer": key, "path_json": '["!"]'}, 5, None]}
assert r.parse_reports(t) == [{"o": "A1B2C3D4E5F6", "n": "Hill <b>", "s": None, "p": ["AAAA"]}], r.parse_reports(t)
assert len(r.parse_reports({"traces": [{"observer": key, "path_json": "[]"}] * 5000})) == r.MAX_REPORTS
for bad in (None, [], "x", {"traces": "x"}, {"traces": {"a": 1}}): assert r.parse_reports(bad) == []
pl = r.parse_places({"resolved": {"aaaa": {"confidence": "unique_prefix", "candidates": [{"name": "A", "lat": 1e999, "lon": "x", "pubkey": 5}]}, "zz": {}, "BBBB": [], "CC": {"candidates": [{"name": str(i), "lat": 1, "lon": 2} for i in range(500)]}}})
assert pl["AAAA"] == {"sure": True, "n": 1, "c": [["A", None, None, "5"]]} and set(pl) == {"AAAA", "CC"} and len(pl["CC"]["c"]) == r.MAX_PLACES and not pl["CC"]["sure"], pl
for bad in (None, {"links": 5}, []):
    try: r.parse_links(bad, 3); raise SystemExit("accepted")
    except r.ReachError: pass
assert r.parse_links({"links": [{"we_hear": -5, "they_hear": True, "name": 7}, "x"]}, 3)["links"] == [{"name": "7", "key": "", "we": 0, "they": 0, "lat": None, "lon": None}]
assert r.spot({"lat": 0, "lon": 0}) == (None, None) and r.spot({"lat": 91, "lon": 5}) == (None, None) and r.spot({"lat": 38.123456, "lon": -121}) == (38.12346, -121.0)

# ---- the worker
def make(fetch, src="corescope", url="wss://scope.example.org/ws", seen=None):
    col = n.Collector(); w = r.Reach(n.net_config({"net_source": src, "net_url": url}), "test", col, seen=seen, fetch=fetch); w.start(); return w, col
def ask(w, wait=5, **a):
    a.setdefault("id", os.urandom(4).hex()); w.ask(r.ask_config({"reach_ask": a})); end = time.time() + wait
    while time.time() < end:
        x = w.snapshot()["results"].get(a["id"])
        if x and x["done"]: return x
        time.sleep(.01)
    raise AssertionError(f"no answer: {a} {w.snapshot()['results']}")

f = Fake(); w, col = make(f.fetch)
a = ask(w, kind="packet", hash="1234567890abcdef")
p = a["packet"]
assert p["flood"] and len(p["reports"]) > 20 and p["places"]["5E29"]["sure"] and p["origin"] is None and not a["error"]
two = [ask(w, kind="packet", hash="%016x" % i)["packet"]["places"].get(f.code(f.nodes[20])) for i in range(12)]
assert any(two) and all(v["n"] == 2 and not v["sure"] for v in two if v), "a code two repeaters share is never sure"
assert len(json.dumps(a)) < 40000, len(json.dumps(a))
c = len(f.calls); ask(w, kind="packet", hash="1234567890abcdef"); assert len(f.calls) == c + 2, "codes are remembered"
assert ask(w, kind="packet", hash="dead000000000000")["error"] == "This server hasn't seen that packet."
l = ask(w, kind="links", key=ME); assert len(l["links"]) == 31 and l["known"] and l["links"][0]["we"] + l["links"][0]["they"] >= l["links"][-1]["we"] + l["links"][-1]["they"]
assert ask(w, kind="find", q=ME[:8])["nodes"][0]["key"] == ME
for _ in range(6): ask(w, kind="find", q="ridge")
assert len(w.snapshot()["results"]) == r.KEEP
w.ask(r.ask_config({"reach_ask": {"id": w.last_id, "kind": "find", "q": "ridge"}})); time.sleep(.1); assert w.next is None, "the same request never runs twice"
w.shutdown(); w.join(2); assert not w.is_alive()

# a direct packet's path isn't a list of who carried it
g = Fake(); real = g.fetch
g.fetch = lambda u: {"packets": [{"hash": "1234567890abcdef", "route_type": 2, "payload_type": 2, "first_seen": ""}]} if "hash=" in u else real(u)
w, _ = make(g.fetch); p = ask(w, kind="packet", hash="1234567890abcdef")["packet"]; assert not p["flood"] and not p["places"] and all(x["p"] == [] for x in p["reports"]); w.shutdown()

# nothing set, or an MQTT broker: contacts nobody and says so. No server is ever chosen for you
for src, url in (("off", ""), ("corescope", ""), ("mqtt", ""), ("off", "wss://scope.example.org/ws"), ("corescope", "ws://10.0.0.5/ws")):
    def never(u): raise AssertionError("contacted " + u)
    w, _ = make(never, src, url); assert ask(w, kind="find", q="abc")["error"].startswith("Pick a CoreScope server"); assert w.snapshot()["server"] == ""; w.shutdown()

# errors in plain words, and the thread survives every one of them
def boom(e):
    def go(u): raise e
    return go
def http(c): return urllib.error.HTTPError("https://x", c, "m", email.message.Message(), None)
for e, says in ((http(429), "busy"), (http(500), "(500)"), (n.NetError("reply was too large"), "too large"), (ValueError("x"), "wasn't understood"), (RecursionError(), "wasn't understood"),
                (urllib.error.URLError(ConnectionRefusedError()), "connection refused"), (TimeoutError(), "timed out"), (KeyError("x"), "wasn't expected")):
    w, _ = make(boom(e)); x = ask(w, kind="links", key=ME); assert says in x["error"], (e, x); assert ask(w, kind="find", q="abc")["error"]; w.shutdown()
for junk in (None, [], 5, "x", {"packets": [5]}, {"packets": [{"hash": None}]}, {"nodes": 5}, {"resolved": 5}):
    w, _ = make(lambda u, j=junk: j)
    for k in ({"kind": "packet", "hash": "1234567890abcdef"}, {"kind": "links", "key": ME}): assert ask(w, **k)["error"], junk
    assert ask(w, kind="find", q="abc")["nodes"] == []; w.shutdown()

# a request left in the settings from before a restart isn't run again
w, _ = make(f.fetch, seen="old"); w.ask(r.ask_config({"reach_ask": {"id": "old", "kind": "find", "q": "ridge"}})); time.sleep(.1); assert not w.snapshot()["results"]; w.shutdown()

# ---- testing a node: only an advert sent after the start counts, even from a node no server knew
r.TEST_EVERY, r.TEST_AFTER, r.TEST_WAIT = .05, .4, 1.5
f = Fake(); NEW = "ab" * 32; old = f.advert(ME); w, _ = make(f.fetch)
threading.Timer(.3, lambda: f.advert(ME)).start(); x = ask(w, kind="test", key=ME)
assert x["state"] == "heard" and x["packet"]["hash"] != old and x["node"]["key"] == ME and x["packet"]["origin"]["name"] == "New Roof <img src=x>"
threading.Timer(.3, lambda: f.advert(NEW, "Brand New")).start(); x = ask(w, kind="test", q="brand new"); assert x["state"] == "heard" and x["node"]["key"] == NEW, x
x = ask(w, kind="test", q="not there"); assert x["state"] == "nothing" and "packet" not in x
f.nodes += [{**f.nodes[1], "public_key": "cd" * 32, "name": "Twin"}, {**f.nodes[1], "public_key": "ce" * 32, "name": "twin"}]
assert len(ask(w, kind="test", q="Twin")["choose"]) == 2
# a newer request takes over from a running test at once
w.ask(r.ask_config({"reach_ask": {"id": "t9", "kind": "test", "key": ME}})); time.sleep(.2); t0 = time.time(); ask(w, kind="find", q="ridge"); assert time.time() - t0 < .5
w.shutdown(); w.join(2); assert not w.is_alive()

# ---- the live map's routes
col = n.Collector(); full = lambda path, o="A1B2C3D4E5F6", rt=1: col.add({"hash": "H", "type": 5, "route": rt, "hops": len(path), "hsz": 2, "path": path, "len": 20, "obs": o, "name": "", "snr": 1.0, "rssi": -90, "region": ""})
cfg = n.net_config({}); full(["AAAA", "BBBB"]); full(["AAAA", "CCCC", "DDDD"], "C0FFEE123456"); full(["AAAA", "BBBB", "AAAA"])
s = col.snapshot(cfg)["live"][0]; assert s["tree"] == [["AAAA", -1], ["BBBB", 0], ["CCCC", 0], ["DDDD", 2]] and s["near"], s
full([f"{i:04X}" for i in range(64)], "C0FFEE000001"); assert len(col.snapshot(cfg)["live"][0]["tree"]) == n.MAX_TREE
col.spread["H"]["at"] -= 100; assert col.snapshot(cfg)["live"] == [] and col.live_hops() == [] and len(col.snapshot(cfg)["recent"][0]["path"]) <= 8
col2 = n.Collector(); col = col2; full(["AAAA"], rt=2); assert col.snapshot(cfg)["live"] == [], "a direct route isn't drawn"
# another region's packets reach the live map, marked, but none of the counts
cz = n.Collector(); it = {"type": 5, "route": 1, "hops": 1, "hsz": 2, "len": 20, "obs": "A1B2C3D4E5F6", "name": "", "snr": 1.0, "rssi": -90}
for h, reg in (("FAR", "SFO"), ("HOME", "SMF"), ("FAR2", "SFO")): cz.add({**it, "hash": h, "path": ["AAAA"], "region": reg}, {"SMF"})
z = cz.snapshot(cfg); assert [(x["hash"], x["near"]) for x in z["live"]] == [("HOME", True), ("FAR2", False), ("FAR", False)] and z["reports"] == 1 and z["filtered"] == 2 and len(z["recent"]) == 1, z["live"]
for i in range(300): cz.add({**it, "hash": f"H{i}", "path": ["AAAA"], "region": "SFO"}, {"SMF"})
assert len(cz.spread) == n.MAX_SPREAD and len(cz.snapshot(cfg)["live"]) == n.LIVE_TREES
# links say which ends are observers, so the page can explain a 0
w, _ = make(Fake().fetch); k = ask(w, kind="links", key=ME)["links"]
with w.col.lock: w.col.directory[k[3]["key"]] = {"region": "SMF", "name": "x", "lat": None, "lon": None}
k2 = ask(w, kind="links", key=ME)["links"]; assert k2[3]["obs"] is True and sum(l["obs"] for l in k2) <= sum(l["obs"] for l in k) + 1; w.shutdown()
# a server too slow to add up 3 days is asked for 1
def slow(u):
    if "days=3" in u: raise TimeoutError()
    return Fake().fetch(u)
w, _ = make(slow); assert ask(w, kind="links", key=ME)["days"] == 1; w.shutdown()
f = Fake(); w = r.Reach(n.net_config({"net_source": "corescope", "net_url": "wss://x.example/ws"}), "t", col, fetch=f.fetch); full(["5E29"]); full(["5E"])
col.spread.clear(); full(["5E29", "FFFF"]); w._live(); assert w.snapshot(["5E29", "FFFF"])["places"].keys() == {"5E29"} and len(f.calls) == 1; w._live(); assert len(f.calls) == 1, "looked up once, and not too often"
print("reach service tests passed")

# ---- the whole service: a request saved in the settings file, the answer in runtime.json, a clean stop
import subprocess, tempfile, signal
d = tempfile.mkdtemp(); cfgf = os.path.join(d, "config.json"); base = {"net_source": "corescope", "net_url": "wss://scope.invalid/ws", "nws": False, "usgs": False}
def save(c): json.dump(c, open(cfgf + ".t", "w")); os.replace(cfgf + ".t", cfgf)
save({**base, "reach_ask": {"id": "stale", "kind": "find", "q": "ridge"}})
here = os.path.dirname(os.path.abspath(__file__))
code = f"import sys; sys.path[:0]={[os.path.dirname(here), here]!r}; import hoptics_scope_net as n; from fake_corescope import Fake; f=Fake(); n.fetch_json=lambda u,ua,cap=0: f.fetch(u); import hoptics_scope_service as s; sys.exit(s.main())"
pr = subprocess.Popen([sys.executable, "-c", code], env={**os.environ, "OPENHOP_PLUGIN_DATA": d})
def runtime():
    try: return json.load(open(os.path.join(d, "runtime.json"))).get("reach", {})
    except (OSError, ValueError): return {}
try:
    time.sleep(1.5); assert runtime()["server"] == "https://scope.invalid" and runtime()["results"] == {}, runtime()
    t0 = time.time(); save({**base, "reach_ask": {"id": "live1", "kind": "packet", "hash": "1234567890abcdef"}})
    while "live1" not in runtime()["results"]: assert time.time() - t0 < 5, runtime(); time.sleep(.05)
    took = time.time() - t0; assert runtime()["results"]["live1"]["packet"]["reports"]
    t0 = time.time(); pr.send_signal(signal.SIGTERM); assert pr.wait(4) == 0; stop = time.time() - t0
finally: pr.kill()
print(f"reach end to end passed: answered in {took:.1f} s, stopped in {stop:.1f} s")
