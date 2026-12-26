"""Hoptics Network tests: decoding, hostile input, the WebSocket and MQTT clients against local fakes.
Run: python3 tests/test_net.py   (with openhop_core installed it also cross-checks the hashes)"""
import base64, hashlib, json, os, socket, struct, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hoptics_scope_net as n

# ---- decoding: flood group text, 2-byte path hashes, 2 hops
raw = bytes([0x15, 0x42, 0xAA, 0xBB, 0xCC, 0xDD]) + bytes(range(20))
d = n.decode(raw)
assert d["type"] == 5 and d["route"] == 1 and d["hops"] == 2 and d["hsz"] == 2 and d["path"] == ["AABB", "CCDD"], d
assert d["hash"] == hashlib.sha256(bytes([5]) + bytes(range(20))).digest()[:8].hex().upper()
# transport flood (route 0) carries 4 transport-code bytes before path_len
t = n.decode(bytes([0x10, 1, 2, 3, 4, 0x01, 0x99]) + b"x" * 10)
assert t and t["route"] == 0 and t["hops"] == 1 and t["path"] == ["99"], t
# trace hashes path_len too
tr = bytes([0x26, 0x00]) + b"trace"
assert n.decode(tr)["hash"] == hashlib.sha256(bytes([9]) + struct.pack("<H", 0) + b"trace").digest()[:8].hex().upper()
try:
    from openhop_core.protocol.packet import Packet      # installed on a repeater; optional here
except ImportError:
    Packet = None
if Packet:
    for r in (raw, tr, bytes([0x11, 0x03, 1, 2, 3]) + b"advert-payload"):
        p = Packet(); p.read_from(r)
        assert p.calculate_packet_hash().hex().upper()[:16] == n.decode(r)["hash"], r
    print("hashes match openhop_core")
# hostile packets
for bad in (b"", b"\x15", bytes([0x15, 0xFF]), bytes([0x15, 0x05, 1]), bytes([0xD5, 0]), bytes([0x10, 1, 2]), b"\x15" + b"\x00" * 300):
    assert n.decode(bad) is None, bad

# ---- parse_item: CoreScope and MQTT shapes, hostile fields
cs = {"type": "packet", "data": {"raw_hex": raw.hex(), "observer_id": "a1b2c3d4e5f60011", "observer_name": "Folsom\x07 <b>Ridge</b>", "snr": 7.5, "rssi": -98}}
i = n.parse_item(cs)
assert i["obs"] == "A1B2C3D4E5F6" and i["name"] == "Folsom <b>Ridge</b>" and i["snr"] == 7.5, i
mq = {"origin": "BLUFFS M7", "raw": raw.hex().upper(), "SNR": "-3.25", "RSSI": "-110"}
i = n.parse_item(mq, "meshcore/SMF/0102030405060708090A/packets")
assert i["obs"] == "010203040506" and i["snr"] == -3.25 and i["rssi"] == -110, i
for bad in ({"raw_hex": "zz"}, {"raw_hex": "1" * 9999}, {"raw_hex": raw.hex()}, {"raw_hex": raw.hex(), "observer_id": "nothex!!!!!!"}, [], "x", {"raw_hex": raw.hex(), "observer_id": "a1b2c3d4e5f6", "snr": "1e999"}):
    r = n.parse_item(bad)
    assert r is None or r["snr"] is None, bad

# a server that adds the group and region to an observer's key
assert n.observer_key("a1b2c3d4e5f60011@g3909@SMF") == "A1B2C3D4E5F6" and n.observer_key("@SMF") == "" and n.observer_key(None) == "" and n.observer_key("a1b2") == ""
assert n.parse_item({"raw_hex": raw.hex(), "observer_id": "a1b2c3d4e5f60011@g3909@SMF"})["obs"] == "A1B2C3D4E5F6"

# ---- settings validation
c = n.net_config({"net_source": "evil", "net_url": "javascript:alert(1)", "mqtt_host": "a b;rm", "mqtt_port": 99999, "mqtt_transport": "udp",
                  "mqtt_path": "x", "mqtt_topic": "a/#/b", "net_mine": ["zz", "a1b2c3d4e5f60011", 5] * 40, "mqtt_pass": "secret"})
assert c["net_source"] == "off" and c["net_url"] == "" and c["mqtt_host"] == "" and c["mqtt_port"] == 8883, c
assert c["mqtt_transport"] == "tls" and c["mqtt_path"] == "/mqtt" and c["mqtt_topic"] == "meshcore/+/+/packets" and c["net_mine"] == ["A1B2C3D4E5F6"], c
assert "mqtt_pass" not in n.public_view(c) and n.public_view(c)["mqtt_pass_set"]
assert n.net_config({"net_url": "scope.sacmesh.org"})["net_url"] == "wss://scope.sacmesh.org/ws"
assert n.net_config({"net_url": "wss://user:pw@h/ws"})["net_url"] == "" and n.net_config({})["net_url"] == ""   # no default server
_w = n.Network(n.net_config({"net_source": "corescope"}), "test")          # on without an address: says so, contacts nothing
try:
    _w._directory = lambda: (_ for _ in ()).throw(AssertionError("contacted a server")); _w._run_once(); raise AssertionError("ran without an address")
except n.NetError as e:
    assert "no CoreScope address" in str(e), e

# ---- the RFC 6455 handshake example (the fake server below must not be the only check)
assert n.accept_for('dGhlIHNhbXBsZSBub25jZQ==') == 's3pPLMBiTxaQ9kYGzzhZRbK+xOo='

# ---- collector
col = n.Collector(["A1B2C3D4E5F6"])
for k in range(300):
    col.add(dict(n.decode(bytes([0x15, 0]) + bytes([k % 256, k // 256])), obs="%012X" % (k % 250), name="o", snr=1.0, rssi=-90))
s = col.snapshot(c)
assert len(s["observers"]) <= n.MAX_OBS and len(s["recent"]) == n.MAX_RECENT and s["unique"] == 300 and s["reports"] == 300, (len(s["observers"]), s["unique"])
json.dumps(s)
assert len(s["msgs"]) == 300 and all(v[0] == 1 for v in s["msgs"].values()), "each channel packet heard by one observer"

# ---- Verified in chat: distinct observers per text packet, your own boards not counted
col = n.Collector(["A1B2C3D4E5F6"])
grp = n.decode(bytes([0x15, 0]) + b"hello mesh")          # flood group text
for oid in ("A1B2C3D4E5F6", "111111111111", "222222222222", "222222222222", "333333333333"):
    col.add(dict(grp, obs=oid, name="o", snr=1.0, rssi=-90))
dm = n.decode(bytes([0x09, 0]) + b"secret-ish")             # flood DM
col.add(dict(dm, obs="111111111111", name="o", snr=None, rssi=None))
s = col.snapshot(c)
assert s["msgs"][grp["hash"]][0] == 3 and s["msgs"][dm["hash"]][0] == 1, s["msgs"]
col.set_mine([])
assert col.snapshot(c)["msgs"][grp["hash"]][0] == 4
# per-message observer cap, table cap and the 15-minute window
for k in range(n.MAX_MSG_OBS + 20):
    col.add(dict(grp, obs="%012X" % (0xABC000 + k), name="", snr=None, rssi=None))
assert col.snapshot(c)["msgs"][grp["hash"]][0] == n.MAX_MSG_OBS
for k in range(n.MAX_MSGS + 50):
    col.add(dict(n.decode(bytes([0x15, 0]) + k.to_bytes(4, "big")), obs="444444444444", name="", snr=None, rssi=None))
assert len(col.msgs) <= n.MAX_MSGS and len(col.snapshot(c)["msgs"]) <= n.MAX_MSGS
for e in col.msgs.values():
    e["t"] -= n.MSG_WINDOW + 1
assert col.snapshot(c)["msgs"] == {}
col.add(dict(grp, obs="555555555555", name="", snr=None, rssi=None))
assert len(col.msgs) == 1, "stale entries are dropped on the next new message"
# region filter: reports from other regions never count
col = n.Collector()
col.add(dict(grp, obs="666666666666", region="LAX", name="", snr=None, rssi=None), keep={"SMF"})
assert col.snapshot(c)["msgs"] == {}
json.dumps(col.snapshot(c))

# ---- fake CoreScope WebSocket server
def ws_frame(op, data, fin=True):
    ln = len(data)
    h = bytes([(0x80 if fin else 0) | op]) + (bytes([ln]) if ln < 126 else bytes([126]) + struct.pack(">H", ln) if ln < 65536 else bytes([127]) + struct.pack(">Q", ln))
    return h + data

def serve(handler):
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(("127.0.0.1", 0)); srv.listen(4)
    threading.Thread(target=handler, args=(srv,), daemon=True).start()
    return srv.getsockname()[1]

def handshake(conn, extra=b""):
    req = b""
    while b"\r\n\r\n" not in req:
        req += conn.recv(1024)
    key = [l.split(": ")[1] for l in req.decode().split("\r\n") if l.lower().startswith("sec-websocket-key")][0]
    acc = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
    conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" + extra + b"Sec-WebSocket-Accept: " + acc + b"\r\n\r\n")
    return req

def read_client_frame(conn):
    b0, b1 = conn.recv(2)
    ln = b1 & 0x7F
    if ln == 126: ln = struct.unpack(">H", conn.recv(2))[0]
    mask = conn.recv(4); data = b""
    while len(data) < ln: data += conn.recv(ln - len(data))
    return b0 & 15, bytes(b ^ mask[i % 4] for i, b in enumerate(data))

got = {}
def corescope(srv):
    conn, _ = srv.accept()
    conn.sendall(b"HTTP/1.1 301 Moved\r\nLocation: /live/ws\r\nContent-Length: 0\r\n\r\n"); conn.close()
    conn, _ = srv.accept()
    got["path"] = handshake(conn).split(b" ")[1]
    msg = json.dumps(cs).encode()
    conn.sendall(ws_frame(1, msg[:30], fin=False) + ws_frame(9, b"hi") + ws_frame(0, msg[30:]))
    got["pong"] = read_client_frame(conn)
    conn.sendall(ws_frame(1, b"[" * 70000))                          # too big: skipped
    conn.sendall(ws_frame(1, b"[" * 5000 + b"]" * 5000))              # deep nesting: dropped
    conn.sendall(ws_frame(1, json.dumps({"type": "stats"}).encode()))
    conn.sendall(ws_frame(1, json.dumps(cs).encode()))
    time.sleep(0.5); conn.sendall(ws_frame(8, b"")); time.sleep(0.2); conn.close()

port = serve(corescope)
w = n.Network(n.net_config({"net_source": "corescope", "net_url": f"ws://127.0.0.1:{port}/ws"}), "test")
w.start(); time.sleep(1.5); w.shutdown()
s = w.col.snapshot(w.cfg)
assert got["path"] == b"/live/ws" and got["pong"] == (10, b"hi"), got
assert s["reports"] == 2 and s["unique"] == 1 and s["observers"][0]["name"] == "Folsom <b>Ridge</b>" and s["recent"][0]["heard"][0]["id"] == "A1B2C3D4E5F6", s
assert s["state"] in ("failed", "connecting") and "closed" in s["error"], s["error"]

# downgrade and public plain ws are refused
for url, why in (("ws://8.8.8.8/ws", "own network"),):
    try: n.WebSocket(url); raise AssertionError("allowed " + url)
    except n.NetError as e: assert why in str(e), e
# ---- fake MQTT broker
def mqtt_broker(srv, deny=False, bad_pw=False):
    conn, _ = srv.accept()
    def pkt():
        b0 = conn.recv(1)[0]; ln, mult = 0, 1
        while True:
            b = conn.recv(1)[0]; ln += (b & 127) * mult; mult *= 128
            if not b & 128: break
        body = b""
        while len(body) < ln: body += conn.recv(ln - len(body))
        return b0, body
    b0, body = pkt(); got["connect"] = body
    conn.sendall(bytes([0x20, 2, 0, 4 if bad_pw else 0]))
    if bad_pw: time.sleep(0.2); conn.close(); return
    b0, body = pkt(); got["sub"] = body
    conn.sendall(bytes([0x90, 3]) + body[:2] + (b"\x80" if deny else b"\x00"))
    if deny: time.sleep(0.5); conn.close(); return
    topic = b"meshcore/SMF/0102030405060708/packets"
    payload = json.dumps(mq).encode()
    conn.sendall(n._mpacket(0x30, struct.pack(">H", len(topic)) + topic + payload))
    conn.sendall(n._mpacket(0x30, struct.pack(">H", len(topic)) + topic + b"x" * 70000))   # skipped
    conn.sendall(n._mpacket(0x30, struct.pack(">H", len(topic)) + topic + payload))
    time.sleep(0.6); conn.close()

port = serve(mqtt_broker)
cfg = n.net_config({"net_source": "mqtt", "mqtt_host": "127.0.0.1", "mqtt_port": port, "mqtt_transport": "tcp", "mqtt_user": "obs", "mqtt_pass": "pw", "mqtt_topic": "meshcore/SMF/+/packets"})
w = n.Network(cfg, "test"); w.start(); time.sleep(1.2); w.shutdown()
s = w.col.snapshot(cfg)
assert got["connect"][:6] == b"\x00\x04MQTT" and got["connect"][7] == 0xC2 and b"pw" in got["connect"], got["connect"]
assert got["sub"].endswith(b"meshcore/SMF/+/packets\x00") and s["reports"] == 2 and s["observers"][0]["id"] == "010203040506", s

port = serve(lambda srv: mqtt_broker(srv, deny=True))
w = n.Network(dict(cfg, mqtt_port=port), "test"); w.start(); time.sleep(1); w.shutdown()
assert "not allowed to read" in w.col.snapshot(cfg)["error"], w.col.snapshot(cfg)["error"]
port = serve(lambda srv: mqtt_broker(srv, bad_pw=True))
w = n.Network(dict(cfg, mqtt_port=port), "test"); w.start(); time.sleep(1); w.shutdown()
assert "user name or password" in w.col.snapshot(cfg)["error"]
# a password never goes over plain TCP to the internet
try: n.Mqtt(dict(cfg, mqtt_host="broker.example.com"), "t"); raise AssertionError("sent password in clear")
except n.NetError as e: assert "TLS" in str(e)

# ---- regions: directory lookup, filter, MQTT topic region, hostile directory
real = n.fetch_json
def fake_fetch(url, ua, cap=n.MAX_DIR):
    if url.endswith("/api/observers"):
        return {"observers": [{"id": "A1B2C3D4E5F60011" + "0" * 48, "iata": "smf", "name": "Bluffs"}, {"id": "C0FFEE123456", "iata": "SFO"},
                              {"id": "bad", "iata": "SMF"}, {"id": "D00D00D00D00", "iata": "<script>"}, "junk", {"id": "BEEF00112233", "iata": 5}, {"id": "5C0000000001", "iata": "SCK", "lat": 37.95, "lon": -121.29}, {"id": "5C0000000002", "iata": "SCK", "lat": 37.96, "lon": -121.3}, {"id": "5C0000000003", "iata": "SCK", "lat": 0, "lon": 0}]}
    if url.endswith("/api/config/regions"):
        return {"SMF": "Sacramento", "SFO": "SFO\x07"}
    return {"coords": {"SMF": {"lat": 38.69, "lon": -121.59}, "SFO": {"lat": "x", "lon": 999}}}
n.fetch_json = fake_fetch
dirx, regs = n.load_directory("https://h", "t")
n.fetch_json = real
assert {k: {"region": v["region"], "name": v["name"]} for k, v in dirx.items() if not k.startswith("5C")} == {"A1B2C3D4E5F6": {"region": "SMF", "name": "Bluffs"}, "C0FFEE123456": {"region": "SFO", "name": ""}}, dirx
assert regs["SCK"]["lat"] in (37.95, 37.96) and regs["SCK"]["lon"] in (-121.29, -121.3), regs["SCK"]
assert regs["SMF"] == {"name": "Sacramento", "lat": 38.69, "lon": -121.59} and regs["SFO"]["lat"] is None and "\x07" not in regs["SFO"]["name"], regs
assert n.directory_base("wss://scope.sacmesh.org/ws") == "https://scope.sacmesh.org" and n.directory_base("ws://10.0.0.5/ws") is None
col = n.Collector()
col.set_directory(dirx, regs)
pk = n.decode(raw)
for obs in ("A1B2C3D4E5F6", "C0FFEE123456", "999999999999"):
    col.add(dict(pk, obs=obs, name="x", snr=1.0, rssi=-90), frozenset({"SMF"}))
s = col.snapshot(c)
assert s["reports"] == 1 and s["filtered"] == 2 and [o["region"] for o in s["observers"]] == ["SMF"], s
assert {r["code"]: r["reports"] for r in s["regions"]} == {"SMF": 1, "SFO": 1, "?": 1, "SCK": 0}, s["regions"]
i = n.parse_item(mq, "meshcore/SCK/0102030405060708090A/packets")
assert i["region"] == "SCK" and n.parse_item(mq, "meshcore/<x>/0102030405060708090A/packets")["region"] == ""
assert n.net_config({"net_regions": ["smf", "SCK", "<b>", 3, "A" * 20]})["net_regions"] == ["SCK", "SMF"]

# ---- bursts: up to MAX_BURST at once, then MAX_RATE a second
w = n.Network(n.net_config({}), "t"); b = [n.time.monotonic(), float(n.MAX_BURST)]
for _ in range(n.MAX_BURST + 50):
    w._take(json.dumps(cs), "", b)
sn = w.col.snapshot(w.cfg)
assert sn["reports"] >= n.MAX_BURST and sn["skipped"] <= 50, (sn["reports"], sn["skipped"])
# quiet minutes count as zero, and nothing before the service started is shown
q = n.Collector(); T = int(time.time()) // 60; q.began = (T - 10) * 60; q.minutes.extend([[T - 9, 4], [T - 2, 6], [T, 1]])
pm = q._per_min(T * 60 + 30); assert len(pm) == 11 and [x[1] for x in pm] == [0, 4, 0, 0, 0, 0, 0, 0, 6, 0, 1], pm
q.began = 0; assert len(q._per_min(T * 60)) == 60

print("network tests passed")
