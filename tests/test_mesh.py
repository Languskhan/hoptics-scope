"""Meshtastic link tests: the decoder against real protobufs, hostile input, settings and outbox checks,
and a full session against a fake node over TCP and over a pseudo-terminal (USB stand-in).

Needs the official `meshtastic` Python package (test only; Scope itself uses none).
Run: python3 tests/test_mesh.py
"""
import json, os, random, socket, struct, sys, tempfile, threading, time
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import hoptics_scope_mesh as m
from meshtastic.protobuf import mesh_pb2, portnums_pb2, telemetry_pb2, channel_pb2, config_pb2

ME, BOB, CAROL = 0x1234ABCD, 0x0BADBEEF, 0xC0FFEE01


def fr(msg):
    b = msg.SerializeToString()
    return b"\x94\xc3" + len(b).to_bytes(2, "big") + b


# ---------------------------------------------------------------- 1. decoder agrees with the real protobufs
ni = mesh_pb2.NodeInfo(num=BOB, snr=-6.25, last_heard=1796600000, hops_away=2, via_mqtt=True, is_favorite=True)
ni.user.id, ni.user.long_name, ni.user.short_name, ni.user.hw_model, ni.user.role = "!0badbeef", "Bob <b>Ridge</b>\x07", "BOB", 43, 2
ni.position.latitude_i, ni.position.longitude_i, ni.position.altitude = int(38.68 * 1e7), int(-121.21 * 1e7), 150
ni.device_metrics.battery_level, ni.device_metrics.voltage, ni.device_metrics.channel_utilization, ni.device_metrics.air_util_tx, ni.device_metrics.uptime_seconds = 87, 4.05, 12.5, 1.25, 3600
mesh = m.Mesh(m.mt_config({}), tempfile.mkdtemp())
mesh.my = {"num": ME}
f = m.fields(mesh_pb2.FromRadio(node_info=ni).SerializeToString())
mesh._from_radio(f, time.time())
n = mesh.nodes[BOB]
assert n["long"] == "Bob <b>Ridge</b>" and n["short"] == "BOB" and n["hw"] == 43 and n["role"] == "Router", n
assert n["lat"] == 38.68 and n["lon"] == -121.21 and n["alt"] == 150 and n["bat"] == 87 and n["v"] == 4.05 and n["cu"] == 12.5 and n["au"] == 1.25 and n["up"] == 3600
assert n["snr"] == -6.25 and n["last"] == 1796600000 and n["hops"] == 2 and n["mqtt"] and n["fav"] and n["id"] == "!0badbeef"

# negative int32 rssi (10-byte varint), signed fixed lat/lon in the southern/western hemispheres
pkt = mesh_pb2.MeshPacket(**{"from": CAROL, "to": 0xFFFFFFFF, "id": 77, "rx_snr": 3.5, "rx_rssi": -118, "hop_limit": 1, "hop_start": 3, "channel": 2})
pkt.decoded.portnum, pkt.decoded.payload = portnums_pb2.TEXT_MESSAGE_APP, "Hi 👋 from Carol".encode()
mesh._from_radio(m.fields(mesh_pb2.FromRadio(packet=pkt).SerializeToString()), time.time())
msg = mesh.msgs[-1]
assert msg["text"] == "Hi 👋 from Carol" and msg["k"] == "c:2" and msg["rssi"] == -118 and msg["snr"] == 3.5 and msg["hops"] == 2 and not msg["mine"], msg
assert mesh.nodes[CAROL]["rssi"] == -118 and mesh.nodes[CAROL]["hops"] == 2
pos = mesh_pb2.Position(latitude_i=int(-33.8688 * 1e7), longitude_i=int(151.2093 * 1e7))
pkt2 = mesh_pb2.MeshPacket(**{"from": CAROL, "to": 0xFFFFFFFF, "id": 78})
pkt2.decoded.portnum, pkt2.decoded.payload = portnums_pb2.POSITION_APP, pos.SerializeToString()
mesh._from_radio(m.fields(mesh_pb2.FromRadio(packet=pkt2).SerializeToString()), time.time())
assert mesh.nodes[CAROL]["lat"] == -33.8688 and mesh.nodes[CAROL]["lon"] == 151.2093

# telemetry: device + environment, and own-node local stats
tel = telemetry_pb2.Telemetry()
tel.environment_metrics.temperature, tel.environment_metrics.relative_humidity = 21.5, 40.0
pkt3 = mesh_pb2.MeshPacket(**{"from": CAROL, "to": 0xFFFFFFFF, "id": 79})
pkt3.decoded.portnum, pkt3.decoded.payload = portnums_pb2.TELEMETRY_APP, tel.SerializeToString()
mesh._from_radio(m.fields(mesh_pb2.FromRadio(packet=pkt3).SerializeToString()), time.time())
assert mesh.nodes[CAROL]["temp"] == 21.5 and mesh.nodes[CAROL]["hum"] == 40.0
tel2 = telemetry_pb2.Telemetry()
tel2.local_stats.num_packets_tx, tel2.local_stats.num_online_nodes, tel2.local_stats.noise_floor, tel2.local_stats.channel_utilization = 12, 9, -112, 8.5
pkt4 = mesh_pb2.MeshPacket(**{"from": ME, "to": 0xFFFFFFFF, "id": 80})
pkt4.decoded.portnum, pkt4.decoded.payload = portnums_pb2.TELEMETRY_APP, tel2.SerializeToString()
mesh._from_radio(m.fields(mesh_pb2.FromRadio(packet=pkt4).SerializeToString()), time.time())
assert mesh.local["tx"] == 12 and mesh.local["online"] == 9 and mesh.local["noise"] == -112 and mesh.local["cu"] == 8.5, mesh.local

# config: lora preset, region, hop limit; device role; channels (secret key never exposed)
cfg = config_pb2.Config()
cfg.lora.use_preset, cfg.lora.modem_preset, cfg.lora.region, cfg.lora.hop_limit, cfg.lora.tx_power = True, 4, 1, 5, 27
mesh._from_radio(m.fields(mesh_pb2.FromRadio(config=cfg).SerializeToString()), time.time())
assert mesh.lora["preset"] == "MediumFast" and mesh.lora["region"] == "US" and mesh.lora["hop"] == 5 and mesh.lora["power"] == 27, mesh.lora
cfg2 = config_pb2.Config()
cfg2.lora.use_preset, cfg2.lora.modem_preset = True, 99            # preset number from a newer firmware
mesh._from_radio(m.fields(mesh_pb2.FromRadio(config=cfg2).SerializeToString()), time.time())
assert mesh.lora["preset"] == "Custom"
mesh._from_radio(m.fields(mesh_pb2.FromRadio(config=cfg).SerializeToString()), time.time())
ch0 = channel_pb2.Channel(index=0, role=1); ch0.settings.psk = b"\x01"
ch1 = channel_pb2.Channel(index=1, role=2); ch1.settings.name, ch1.settings.psk = "SacMesh", os.urandom(32)
ch7 = channel_pb2.Channel(index=7, role=0)
for c in (ch0, ch1, ch7):
    mesh._from_radio(m.fields(mesh_pb2.FromRadio(channel=c).SerializeToString()), time.time())
snap = mesh.snapshot()
chans = {c["i"]: c for c in snap["channels"]}
assert chans[0]["name"] == "MediumFast" and chans[0]["primary"] and chans[0]["open"] and chans[1]["name"] == "SacMesh" and not chans[1]["open"] and 7 not in chans, chans
assert "psk" not in json.dumps(snap) and json.dumps(snap)                       # serialisable, no keys
print("1. decoder matches real Meshtastic protobufs")

# ---------------------------------------------------------------- 2. encoder: the real protobuf library reads what we send
raw = m.to_radio_text(0xDEADBEEF, BOB, 0, "hello 🌍".encode(), 3)
assert raw[:2] == b"\x94\xc3" and int.from_bytes(raw[2:4], "big") == len(raw) - 4
tr = mesh_pb2.ToRadio(); tr.ParseFromString(raw[4:])
assert tr.packet.to == BOB and tr.packet.id == 0xDEADBEEF and tr.packet.want_ack and tr.packet.hop_limit == 3
assert tr.packet.decoded.portnum == portnums_pb2.TEXT_MESSAGE_APP and tr.packet.decoded.payload.decode() == "hello 🌍"
tr = mesh_pb2.ToRadio(); tr.ParseFromString(m.to_radio_text(5, 0xFFFFFFFF, 3, b"x", 7)[4:])
assert tr.packet.channel == 3 and tr.packet.to == 0xFFFFFFFF
tr = mesh_pb2.ToRadio(); tr.ParseFromString(m.to_radio_want_config(123456)[4:]); assert tr.want_config_id == 123456
tr = mesh_pb2.ToRadio(); tr.ParseFromString(m.to_radio_heartbeat()[4:]); assert tr.HasField("heartbeat")
print("2. what Scope sends parses as real Meshtastic ToRadio")

# ---------------------------------------------------------------- 3. hostile input: deframer and decoder never crash or overflow
df = m.Deframer()
stream = b"booting... \x94\xc3\x00" + fr(mesh_pb2.FromRadio(id=1)) + b"\x94\xc3\xff\xff" + os.urandom(300) + fr(mesh_pb2.FromRadio(id=2)) + b"\x94"
got = df.feed(stream[:7]) + df.feed(stream[7:])
assert len(got) >= 2 and mesh_pb2.FromRadio.FromString(got[-1]).id == 2, got
for _ in range(3000):
    blob = os.urandom(random.randint(0, 600))
    for out in m.Deframer().feed(blob):
        assert len(out) <= m.MAX_FRAME
    try:
        m.fields(blob)
    except m.Bad:
        pass
assert len(m.Deframer().feed(b"\x00" * 100000)) == 0
for bad in (b"\x0a\xff\xff\xff\xff\x0f", b"\x08" + b"\xff" * 11, b"\x0b", b"\x00\x01", b"\x15\x01\x02", b"\x0a\x05ab", b"\x08\x01" * 600):
    try:
        m.fields(bad); assert False, bad
    except m.Bad:
        pass
# a hostile node: every field the wrong type, NaN floats, huge numbers, bad UTF-8, endless nodes
evil = m.Mesh(m.mt_config({}), tempfile.mkdtemp()); evil.my = {"num": ME}
nan = m.ef32(4, struct.unpack("<I", struct.pack("<f", float("nan")))[0])
def feed_all(mesh_obj, frames):
    for x in frames:
        mesh_obj.rate = [time.time(), 0]           # every hostile frame really gets decoded
        mesh_obj._frame(x)
feed_all(evil, [m.eb(4, m.ev(1, 5) + nan + m.eb(2, b"\xff\xfe" * 40)), m.eb(4, m.ev(1, 0)), m.eb(4, m.ev(1, 0xFFFFFFFF)), m.eb(2, m.eb(4, b"\x99")), m.ev(7, 999), m.eb(10, m.ev(1, 9999)), m.eb(5, m.eb(6, m.ev(2, 2**40) + m.ev(7, 2**33))), b"\x0a\xff\xff\x03junk"])
assert evil.frames == 8 and evil.bad == 1 and evil.dropped == 0, (evil.frames, evil.bad, evil.dropped)
feed_all(evil, [m.eb(4, m.ev(1, 1000 + i)) for i in range(m.MAX_NODES + 50)])
assert len(evil.nodes) <= m.MAX_NODES and json.dumps(evil.snapshot())
texts = []
for i in range(500):
    p = mesh_pb2.MeshPacket(**{"from": BOB, "to": 0xFFFFFFFF, "id": i}); p.decoded.portnum, p.decoded.payload = 1, os.urandom(200)
    texts.append(mesh_pb2.FromRadio(packet=p).SerializeToString())
feed_all(evil, texts)
assert len(evil.msgs) == m.MAX_MSGS and evil.dropped == 0
# just after setup, newer firmware (2.8) sends the rest of its node list: none of it is capped
evil.got_config = True; evil.config_at = time.time(); evil.rate = [time.time(), 0]
late = [mesh_pb2.FromRadio(node_info=mesh_pb2.NodeInfo(num=0x50000000 + i)).SerializeToString() for i in range(300)]
for x in late:
    evil._frame(x)
assert evil.dropped == 0, evil.dropped
# once settled, a flood beyond the cap is dropped and counted, not processed
evil.config_at = time.time() - m.BURST_GRACE - 1; evil.rate = [time.time(), 0]
for x in texts[:300]:
    evil._frame(x)
assert evil.dropped == 300 - m.MAX_FPS, evil.dropped
assert len(evil.msgs) <= m.MAX_MSGS and all("\x00" not in x["text"] for x in evil.msgs)
print(f"3. hostile input handled (bad frames counted: {evil.bad}, dropped by rate cap: {evil.dropped})")

# ---------------------------------------------------------------- 4. settings and outbox checks
c = m.mt_config({"mt_mode": "evil", "mt_host": "a b;rm", "mt_port": 99999, "mt_serial": "/etc/passwd", "mt_outbox": "x"})
assert c["mt_mode"] == "off" and c["mt_host"] == "" and c["mt_port"] == 4403 and c["mt_serial"] == "" and c["mt_outbox"] == []
assert m.mt_config({"mt_serial": "/dev/serial/by-id/../../etc/passwd"})["mt_serial"] == ""
assert m.mt_config({"mt_serial": "/dev/ttyUSB0", "mt_mode": "serial"})["mt_serial"] == "/dev/ttyUSB0"
assert m.mt_config({"mt_serial": "/dev/serial/by-id/usb-Silicon_Labs_CP2102_0001-if00-port0"})["mt_serial"].endswith("port0")
ob = m.outbox([{"id": "zz", "text": "x"}, {"id": "a1b2c3d4", "text": ""}, {"id": "a1b2c3d4", "text": "hi", "to": 0}, {"id": "a1b2c3d4", "text": "hi", "ch": 9},
               {"id": "a1b2c3d4", "text": "é" * 300, "to": BOB, "ch": 3, "ts": float("nan")}, {"id": "0a0b0c0d", "text": "yo\x00\x1b[31m", "ch": 1, "ts": 5}] + [1, None, []])
assert len(ob) == 2 and len(ob[0]["text"].encode()) <= m.MAX_TEXT_BYTES and ob[0]["ch"] == 0 and ob[0]["ts"] == 0 and ob[1]["text"] == "yo [31m" and ob[1]["to"] == m.BROADCAST, ob
# replies: 8 hex digits become reply_id (field 7 of Data); anything else is dropped
assert [x["reply"] for x in m.outbox([{"id": "a1b2c3d4", "text": "a", "reply": "0badc0de"}, {"id": "a1b2c3d5", "text": "b", "reply": "zz"}, {"id": "a1b2c3d6", "text": "c", "reply": 7}, {"id": "a1b2c3d7", "text": "d", "reply": "00000000"}])] == [0x0BADC0DE, 0, 0, 0]
_d = m.pbytes(m.fields(m.pbytes(m.fields(m.to_radio_text(5, m.BROADCAST, 0, b"hi", 3, 0x0BADC0DE)[4:]), 1)), 4)
assert m.pfx(m.fields(_d), 7) == 0x0BADC0DE and m.pfx(m.fields(m.pbytes(m.fields(m.pbytes(m.fields(m.to_radio_text(5, m.BROADCAST, 0, b"hi", 3)[4:]), 1)), 4)), 7) is None
assert len(m.outbox([{"id": f"{i:08x}", "text": "x"} for i in range(100)])) == m.MAX_OUTBOX
assert m.is_local("10.0.0.5") and m.is_local("node.local") and not m.is_local("8.8.8.8") and not m.is_local("example.com")
try:
    m.TcpLink("8.8.8.8", 4403); assert False
except m.LinkError as e:
    assert "own network" in str(e)
try:
    m.SerialLink("/dev/sda"); assert False
except m.LinkError:
    pass
print("4. settings, outbox and link targets checked")


# ---------------------------------------------------------------- 5. a whole session against a fake node
class FakeNode:
    """Plays a Meshtastic node: answers want_config, sends a text, acks what Scope sends."""

    def __init__(self, write):
        self.write, self.df, self.got = write, m.Deframer(), []

    def handshake(self, cid):
        out = [mesh_pb2.FromRadio(my_info=mesh_pb2.MyNodeInfo(my_node_num=ME, pio_env="heltec-v4-tft", reboot_count=3)),
               mesh_pb2.FromRadio(metadata=mesh_pb2.DeviceMetadata(firmware_version="2.7.15.abc", hw_model=110))]
        me = mesh_pb2.NodeInfo(num=ME); me.user.long_name, me.user.short_name = "Bluffs MT", "BLMT"; me.device_metrics.battery_level = 99
        out.append(mesh_pb2.FromRadio(node_info=me)); out.append(mesh_pb2.FromRadio(node_info=ni))
        for i in range(350):                               # a big mesh: the node list arrives in one burst
            x = mesh_pb2.NodeInfo(num=0x20000000 + i); x.user.long_name = f"Node {i}"; out.append(mesh_pb2.FromRadio(node_info=x))
        ch = channel_pb2.Channel(index=0, role=1); ch.settings.psk = b"\x01"; out.append(mesh_pb2.FromRadio(channel=ch))
        out.append(mesh_pb2.FromRadio(config=cfg))
        out.append(mesh_pb2.FromRadio(config_complete_id=cid))
        hello = mesh_pb2.MeshPacket(**{"from": BOB, "to": 0xFFFFFFFF, "id": 501, "rx_snr": 5.0, "hop_limit": 3, "hop_start": 3})
        hello.decoded.portnum, hello.decoded.payload = 1, b"radio check"
        out.append(mesh_pb2.FromRadio(packet=hello))
        self.write(b"debug log line\r\n" + b"".join(fr(x) for x in out))

    def on_bytes(self, data):
        for f in self.df.feed(data):
            tr = mesh_pb2.ToRadio(); tr.ParseFromString(f)
            self.got.append(tr)
            if tr.HasField("want_config_id"):
                self.handshake(tr.want_config_id)
            elif tr.HasField("packet"):
                p = tr.packet
                assert p.decoded.portnum == 1 and p.want_ack
                ack = mesh_pb2.MeshPacket(**{"from": p.to if p.to != 0xFFFFFFFF else ME, "to": ME, "id": 900 + len(self.got)})
                ack.decoded.portnum, ack.decoded.request_id = portnums_pb2.ROUTING_APP, p.id
                ack.decoded.payload = mesh_pb2.Routing(error_reason=0).SerializeToString()
                if p.decoded.payload == b"fail please":
                    ack.decoded.payload = mesh_pb2.Routing(error_reason=5).SerializeToString()
                self.write(fr(mesh_pb2.FromRadio(packet=ack)))


m.SEND_GAP = 0.4                                  # short gap so the test runs fast; spacing is still checked


def run_session(mode, cfg_extra, serve):
    data = tempfile.mkdtemp()
    c = m.mt_config({"mt_mode": mode, **cfg_extra})
    mt = m.Mesh(c, data)
    stop = threading.Event()
    srv = threading.Thread(target=serve, args=(stop,), daemon=True); srv.start()
    mt.start()
    for _ in range(100):
        if mt.state == "live" and any(x.get("text") == "radio check" for x in mt.msgs):
            break
        time.sleep(0.1)
    s = mt.snapshot()
    assert s["state"] == "live", (s["state"], s["error"])
    assert len(mt.nodes) >= 352, len(mt.nodes)
    assert s["my"]["long"] == "Bluffs MT" and s["my"]["fw"] == "2.7.15.abc" and s["my"]["pio"] == "heltec-v4-tft" and s["lora"]["preset"] == "MediumFast"
    mt.take_outbox(m.outbox([{"id": "aaaa0001", "to": BOB, "text": "hi bob"}, {"id": "aaaa0002", "ch": 0, "text": "hello channel"}, {"id": "aaaa0003", "ch": 0, "text": "fail please"}]))
    mt.take_outbox(m.outbox([{"id": "aaaa0001", "to": BOB, "text": "hi bob"}]))       # the same id again: ignored
    for _ in range(100):
        st = {x["id"]: x["st"] for x in mt.msgs if x.get("mine")}
        if st.get("aaaa0001") == "delivered" and st.get("aaaa0002") == "heard" and st.get("aaaa0003") == "failed":
            break
        time.sleep(0.1)
    st = {x["id"]: (x["st"], x.get("err")) for x in mt.msgs if x.get("mine")}
    assert st["aaaa0001"][0] == "delivered" and st["aaaa0002"][0] == "heard" and st["aaaa0003"] == ("failed", m.ROUTING_ERR[5]), st
    assert sum(1 for x in mt.msgs if x.get("id") == "aaaa0001") == 1
    sent = sorted(x["sent"] for x in mt.msgs if x.get("mine") and x.get("sent"))
    assert len(sent) == 3 and all(b - a >= m.SEND_GAP - 0.01 for a, b in zip(sent, sent[1:])), sent
    mt.shutdown()
    stop.set()
    saved = json.load(open(os.path.join(data, "mt_messages.json")))
    assert "aaaa0001" in saved["done"] and any(x["text"] == "hi bob" for x in saved["msgs"])
    assert oct(os.stat(os.path.join(data, "mt_messages.json")).st_mode & 0o777) == "0o600"
    again = m.Mesh(c, data)                       # restart: history back, old outbox ids not resent
    again.take_outbox(m.outbox([{"id": "aaaa0001", "to": BOB, "text": "hi bob"}]))
    assert not again.queue and any(x["text"] == "hi bob" for x in again.msgs)
    return s


# TCP
lsock = socket.socket(); lsock.bind(("127.0.0.1", 0)); lsock.listen(1); port = lsock.getsockname()[1]
def serve_tcp(stop):
    conn, _ = lsock.accept()
    node = FakeNode(conn.sendall)
    conn.settimeout(0.2)
    while not stop.is_set():
        try:
            d = conn.recv(4096)
        except socket.timeout:
            continue
        if not d:
            break
        node.on_bytes(d)
    conn.close()
s = run_session("tcp", {"mt_host": "127.0.0.1", "mt_port": port}, serve_tcp)
print("5a. full session over Wi-Fi (TCP): handshake, nodes, channel message in, DM delivered, channel message heard, failure reason, restart")

# USB stand-in: a pseudo-terminal, with the port name check widened for this test only
master, slave = os.openpty()
slave_path = os.ttyname(slave)
m.SERIAL_OK = m.SERIAL_NAME = __import__("re").compile(r"/dev/pts/\d+")
def serve_pty(stop):
    node = FakeNode(lambda b: os.write(master, b))
    import select
    while not stop.is_set():
        r, _, _ = select.select([master], [], [], 0.2)
        if r:
            try:
                d = os.read(master, 4096)
            except OSError:
                break
            d = d.replace(b"\xc3" * 32, b"")              # the wake-up bytes
            if d:
                node.on_bytes(d)
s = run_session("serial", {"mt_serial": slave_path}, serve_pty)
os.close(slave)
print("5b. full session over USB (serial): same checks pass")

# a port another program holds is refused
fd = os.open(slave_path, os.O_RDWR | os.O_NOCTTY)
import subprocess
holder = subprocess.Popen([sys.executable, "-c", f"import os,time;f=os.open('{slave_path}',os.O_RDWR|os.O_NOCTTY);time.sleep(5)"])
time.sleep(0.5)
try:
    m.SerialLink(slave_path); assert False, "busy port was opened"
except m.LinkError as e:
    assert "in use by" in str(e), e
holder.kill(); os.close(fd)
print("5c. a USB port that another program has open is refused (protects the repeater's own radio)")
# the 24-hour health history survives a restart, keeps to one reading per 5 minutes, and is never mixed between nodes
import tempfile as _tf
_d = _tf.mkdtemp(); _c = m.mt_config({}); a = m.Mesh(_c, _d); a.my = {"num": 7}; a.nodes[7] = {"bat": 90, "cu": 1.5, "au": 0.5}; _t = __import__("time").time()
for k in range(5): a._sample(_t - 90000 + k * 300)
for k in range(12): a._sample(_t - 3600 + k * 300); a._sample(_t - 3600 + k * 300 + 20)
assert len(a.hist) == 12, len(a.hist)
a.save(force=True); b = m.Mesh(_c, _d); assert list(b.hist) == list(a.hist) and b.hist_node == 7
b.my = {"num": 8}; b.nodes[8] = {"bat": 50}; b._sample(_t); assert len(b.hist) == 1 and b.hist_node == 8
json.dump({"msgs": [], "done": [], "hist": [[1], "x", [_t, "a", 1, 1], [_t + 9e9, 1, 1, 1], [None, 1, 1, 1], [_t - 60, 5, None, True]], "hist_node": "z"}, open(os.path.join(_d, "mt_messages.json"), "w")); assert not m.Mesh(_c, _d).hist

print("mesh tests passed")
