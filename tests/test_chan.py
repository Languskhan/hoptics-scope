"""Channel counts read from openHop's database: same answers as the page's own sums, nothing readable but the packets
table, new names, cleared history, hostile rows. Run: python3 tests/test_chan.py   (needs node for the comparison)"""
import json, os, pathlib, random, sqlite3, subprocess, sys, tempfile, time
HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import hoptics_scope_chan as c

GRP = {"Public": "112bf9921f44c6cfdd089f67352929deb5eb2b", "#test": "d9b4009e3cf004c20fd4d00af259a0c73a5dc22a647ac92e8817cdbc93815bad91e705", "#secretplace": "86a4cdbb4c4a9b0b21d6a78ff9af97d2210a8a"}
COLS = "id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp REAL, type INTEGER, route INTEGER, packet_hash TEXT, payload TEXT, original_path TEXT"
def store(root, rows):
    con = sqlite3.connect(root / "repeater.db"); con.execute("PRAGMA journal_mode=WAL")
    con.execute(f"CREATE TABLE IF NOT EXISTS packets ({COLS})"); con.execute("CREATE TABLE IF NOT EXISTS companion_channels (secret TEXT)")
    con.executemany("INSERT INTO packets (timestamp, type, route, packet_hash, payload, original_path) VALUES (?,?,?,?,?,?)", rows); con.commit(); con.close()
def until(f, secs=20):
    end = time.time() + secs
    while time.time() < end:
        if f(): return
        time.sleep(.02)
    raise AssertionError("timed out")

# ---- names from the settings file: only well-formed ones get through
assert c.names_of({"chan_names": ["#a-1", "#B", "x", 5, None, "#" + "a" * 31, "#a-1", "#<b>"], "chan_own": ["#alert"]}) == ("#a-1", "#alert")
for bad in ({}, {"chan_names": 5}, {"chan_names": {"a": 1}}, {"chan_own": "x"}): assert c.names_of(bad) == ()
assert c.regions_of({"net_regions": ["SMF", "#sac", "a b", 3]}) == ("#smf", "#sac")
js = subprocess.check_output(["node", "--input-type=module", "-e", f"import('{HERE.parent}/frontend/src/insightlib.js').then(m=>console.log(JSON.stringify(m.KNOWN)))"])
assert json.loads(js) == list(c.KNOWN), "the page and the service know the same channel names"

# ---- the same numbers as the page's own sums, for each window
rnd, now = random.Random(4), time.time(); rows = []
for i in range(9000):
    t = now - 9 * 86400 + i * 86.4 * 0.999; name = rnd.choice(["Public", "Public", "#test", "#secretplace"]); h = "%016X" % i; path = json.dumps(["%04X" % rnd.randrange(65536) for _ in range(rnd.randrange(12))])
    for k in range(rnd.choice([1, 1, 3])): rows.append((t + k, rnd.choice([5, 5, 4]) if k == 0 else 5, rnd.choice([1, 1, 0, 2]) if k == 0 else 1, h, GRP[name], path))
rows.sort(key=lambda r: r[0])
odd = [(now - 50, 5, 1, "A1", None, None), (now - 50, 5, 1, "A2", "zz" * 19, None), (now - 50, 5, 1, "A3", GRP["Public"] + "ff", None), (now - 50, 5, 1, None, GRP["Public"], None), (None, 5, 1, "A4", GRP["Public"], None),
       ("x", 5, 1, "A5", GRP["Public"], None), (now + 9e9, 5, 1, "A6", GRP["Public"], None), (now - 50, 5, 1, "A7", "11" * 90000, None), (now - 50, 5, 1, b"\xff\xfe", b"\x00" * 19, b"\xff"), (now - 50, 5, "q", "A8", GRP["Public"], "[" * 5000)]
root = pathlib.Path(tempfile.mkdtemp()); data = root / "plugins" / "hoptics.scope" / "data"; data.mkdir(parents=True)
store(root, rows)
ch = c.Channels(str(data), {}); assert ch.snapshot()["state"] == "reading"; ch.start(); until(lambda: ch.snapshot()["state"] == "ok"); got = ch.snapshot()
src = "import('%s/frontend/src/insightlib.js').then(async m=>{const {pathOf}=await import('%s/frontend/src/reachlib.js');const d=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify([24,72,168].map(hours=>m.channelsHeard(d.rows,m.KNOWN,{now:d.now,hours,pathOf}))))})" % (HERE.parent, HERE.parent)
at = got["at"] + .5
want = json.loads(subprocess.run(["node", "-e", src], input=json.dumps({"now": at, "rows": [dict(zip(("timestamp", "type", "route", "packet_hash", "payload", "original_path"), r)) for r in rows]}), capture_output=True, text=True, check=True).stdout)
for h, w in zip(("24", "72", "168"), want):
    g = got["windows"][h]; assert g["n"] > 500
    a = {r[1]: r for r in g["rows"]}; b = {x["code"]: x for x in w}; assert set(a) == set(b) == {"11", "D9", "86"}
    for k in a:
        assert a[k][0] == b[k]["name"] and abs(a[k][2] - b[k]["n"]) <= 1 and abs(a[k][3] - b[k]["hops"]) <= .5 and abs(a[k][4] - b[k]["last"]) < 1, (h, k, a[k], b[k])
        assert sum(a[k][5]) == a[k][2] and max(abs(x - y) for x, y in zip(a[k][5], b[k]["slots"])) <= 2
    assert (g["named"], g["unknown"]) == (2, 1)
assert got["since"] <= now - 9 * 86400 + 60 and len(json.dumps(got)) < 4000

# ---- a new name is picked up at once, and named all the way back
before = {r[1]: r[2] for r in got["windows"]["168"]["rows"]}
ch.settings({"chan_names": ["#secretplace"]}); until(lambda: ch.snapshot()["names"] == ["#secretplace"]); got = ch.snapshot()
row = next(r for r in got["windows"]["168"]["rows"] if r[1] == "86"); assert row[0] == "#secretplace" and abs(row[2] - before["86"]) <= 1 and got["windows"]["168"]["unknown"] == 0
ch.shutdown(); ch.join(5); assert not ch.is_alive()

# ---- new packets are added, none twice; odd rows are left out; cleared history is forgotten
T = c.Tally(c.KNOWN); last, old = ch2 = c.Channels(str(data), {}).read(T, None, now); n = len(T.msgs)
last2, _ = c.Channels(str(data), {}).read(T, last, now); assert (last2, len(T.msgs)) == (last, n)
store(root, odd + [(now, 5, 1, "NEW", GRP["#test"], '["AA","BB"]')] * 2); last, _ = c.Channels(str(data), {}).read(T, last, now)
assert T.msgs["NEW"][1:] == (("#test", 0xD9), 2) and T.msgs["A8"][2] == 0 and not {"A1", "A2", "A3", "A4", "A5", "A7"} & set(T.msgs); assert T.window(24, now)["n"] == sum(1 for m in T.msgs.values() if now - 86400 <= m[0] <= now)
con = sqlite3.connect(root / "repeater.db"); con.execute("DELETE FROM packets"); con.commit(); con.close()
last, old = c.Channels(str(data), {}).read(T, last, now); T.expire(max(now - c.SPAN, old - 1)); assert T.window(168, now + 1)["n"] <= 1
c.MAX_MSGS = 50; T = c.Tally(["Public"])
for i in range(80): T.add(1000 + i, 1, str(i), GRP["Public"], None)
assert len(T.msgs) == 50 and T.cut == 1029

# ---- the connection can read the packets table, and nothing else
con = c.open_db(c.find_db(data)); con.execute("SELECT count(*) FROM packets").fetchone()
for q in ("SELECT secret FROM companion_channels", "SELECT * FROM sqlite_master", "DELETE FROM packets", "INSERT INTO packets (type) VALUES (1)", "DROP TABLE packets", "PRAGMA query_only=0", "ATTACH '/tmp/x.db' AS x", "CREATE TABLE z(a)",
          "SELECT packet_hash FROM packets UNION SELECT secret FROM companion_channels"):
    try: con.execute(q).fetchall()
    except sqlite3.DatabaseError: continue
    raise AssertionError("allowed: " + q)
con.close()

# ---- no database, or one it doesn't know: said plainly, and the thread lives on
for make in (lambda d: None, lambda d: (d / "repeater.db").write_bytes(b"not a database" * 99), lambda d: sqlite3.connect(d / "repeater.db").execute("CREATE TABLE other(a)")):
    d = pathlib.Path(tempfile.mkdtemp()); make(d); (d / "p" / "x" / "data").mkdir(parents=True)
    k = c.Channels(str(d / "p" / "x" / "data"), {}); k.start(); until(lambda: k.snapshot()["state"] == "none"); assert k.is_alive(); k.shutdown(); k.join(5); assert not k.is_alive()

# ---- airtime: radio settings checked, openHop's own formula, and the same totals as the page's own sums
R = [9, 62500, 5, 17]; assert c.radio_of({"air_radio": R}) == (9, 62500, 5, 17)
for bad in (None, 5, [], R[:3], ["9", 62500, 5, 17], [9, 0, 5, 17], [13, 62500, 5, 17], [9, float("nan"), 5, 17], [9, float("inf"), 5, 17], [9, 62500, 5, True], [9, 62500, 5, 1e9]): assert c.radio_of({"air_radio": bad}) is None, bad
for l, sf, bw, cr, pre, ms in json.load(open(HERE / "fixtures_airtime.json")): assert abs(c.airtime_ms(l, (sf, bw, cr + 4 if cr < 5 else cr, pre)) - ms) < 1e-6
AIRCOLS = "timestamp, type, length, transmitted, rx_radio_id, rssi, snr, is_duplicate"
rows = [(now - 30 * 3600 + i * 13.49, rnd.choice([0, 2, 4, 5, 5, 9]), rnd.choice([20, 60, 130, 184]), rnd.random() < .3, rnd.choice([None, "r0"]), rnd.choice([None, 0, -90]), rnd.choice([None, 0, 5.5]), rnd.random() < .6) for i in range(8000)]
rows += [(now - 60, None, None, 0, None, None, None, 0), (now - 60, "x", 0, 1, None, None, None, 1), (now - 60, None, 10 ** 9, 0, None, None, None, None), (now - 60, 5, "y", 0, None, None, None, 0), (None, 5, 20, 0, None, None, None, 0), (99, 5, 20, 0, None, None, None, 0), (now + 999, 5, 20, 0, None, None, None, 0)]
def airdb(cols):
    d = pathlib.Path(tempfile.mkdtemp()); (d / "p" / "x" / "data").mkdir(parents=True); con = sqlite3.connect(d / "repeater.db")
    con.execute(f"CREATE TABLE packets (id INTEGER PRIMARY KEY, route, packet_hash, payload, original_path, {cols})"); return d, con
d, con = airdb(AIRCOLS); con.executemany(f"INSERT INTO packets ({AIRCOLS}) VALUES (?,?,?,?,?,?,?,?)", rows); con.commit(); con.close()
got = c.Channels(str(d / "p" / "x" / "data"), {}).air((9, 62500, 5, 17), now)
src = "import('%s/frontend/src/insightlib.js').then(m=>{const d=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify([1,6,24].map(h=>{const from=d.now-h*3600,A=m.airTally(from,d.now,{spreading_factor:9,bandwidth:62500,coding_rate:5,preamble_length:17}),B=m.airFrom(d.got[h],from,d.now);A.add(d.rows);return [A,B].map(T=>({n:T.n,copies:T.copies,s:m.airSum(T),bins:T.bins.map(b=>[...b].sort((x,y)=>x[0]-y[0]))}))})))})" % HERE.parent
out = json.loads(subprocess.run(["node", "-e", src], input=json.dumps({"now": now, "got": got, "rows": [dict(zip([k.strip() for k in AIRCOLS.split(",")], r)) for r in rows if r[0]]}), capture_output=True, text=True, check=True).stdout)
for a, b in out:
    assert a["n"] == b["n"] > 200 and abs(a["copies"] - b["copies"]) < 1, (a["n"], b["n"])
    assert all(abs(a["s"][k] - b["s"][k]) < 1e-4 for k in ("busy", "heard", "sent", "copies"))
    assert {t["type"]: t["n"] for t in a["s"]["types"]} == {t["type"]: t["n"] for t in b["s"]["types"]} and -1 in {t["type"] for t in b["s"]["types"]}
    for x, y in zip(a["bins"], b["bins"]): assert [k for k, _ in x] == [k for k, _ in y] and all(abs(p[1] - q[1]) < 1 for p, q in zip(x, y))
assert len(json.dumps(got)) < 6000
# a database without one of the columns costs the airtime, not the channels; new radio settings are used at once
d2, con = airdb("timestamp, type, length"); con.execute("INSERT INTO packets (timestamp, type, length) VALUES (?, 5, 20)", (now,)); con.commit(); con.close()
k = c.Channels(str(d2 / "p" / "x" / "data"), {"air_radio": R}); k.start(); until(lambda: k.snapshot()["state"] == "ok"); assert k.snapshot()["air"] is None and k.snapshot()["radio"] == tuple(R); k.shutdown(); k.join(5)
k = c.Channels(str(d / "p" / "x" / "data"), {}); k.start(); until(lambda: k.snapshot()["state"] == "ok"); assert k.snapshot()["air"] is None and k.snapshot()["radio"] is None
k.settings({"air_radio": R}); until(lambda: k.snapshot()["radio"]); assert set(k.snapshot()["air"]) == {"1", "6", "24"} and abs(k.snapshot()["oldest"] - (now - 30 * 3600)) < 2; k.shutdown(); k.join(5)
print("channel counts and airtime passed")
