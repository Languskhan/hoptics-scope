"""A pretend Meshtastic node on TCP for testing Scope end to end. Made-up nodes and messages only.

Speaks the real Meshtastic client protocol (built with the official protobufs): answers the
config request, keeps sending chatter, positions and telemetry, and answers every text Scope
sends with a delivery receipt (direct) or a heard-rebroadcast (channel).
Run: python3 tests/fake_meshtastic.py [port]
"""
import math, random, socket, sys, threading, time
from meshtastic.protobuf import mesh_pb2, portnums_pb2, telemetry_pb2, channel_pb2, config_pb2

ME = 0x1A2B3C4D
LAT, LON = 38.68, -121.21
random.seed(7)
NAMES = ["Folsom Lake Base", "Rocklin Hill", "Auburn W6EK MT", "Citrus Heights Roof", "Elk Grove Mobile", "Davis Tower", "Roseville Solar", "Fair Oaks Bike", "Carmichael Attic", "Rancho Cordova", "Placerville Peak", "Lincoln Relay",
         "El Dorado Hills", "Natomas Truck", "Granite Bay", "Loomis Ridge", "Orangevale Park", "Sloughhouse Farm", "Shingle Springs", "Cool Hilltop", "Penryn Water", "Arden Tower", "Midtown Desk", "West Sac Pole"]
NODES = []
for i, n in enumerate(NAMES):
    a, d = random.uniform(0, 6.28), random.uniform(0.02, 0.4)
    NODES.append({"num": 0x40000000 + i * 977, "long": n, "short": "".join(w[0] for w in n.split()[:3]).upper()[:4], "hw": random.choice([43, 48, 9, 50, 71, 110, 25]),
                  "role": random.choice([0, 0, 0, 2, 11, 5]), "lat": LAT + d * math.cos(a), "lon": LON + d * math.sin(a), "snr": round(random.uniform(-14, 9), 1), "hops": random.choice([0, 0, 1, 2, 3]), "bat": random.choice([101, 95, 77, 54, 31, 12])})
CHAT = ["radio check from the hill", "anyone up early?", "heard you 5x5", "testing the new antenna", "wind is picking up out here", "SacMesh net tonight at 8", "good copy, thanks", "battery at 40%, heading home"]


def fr(msg):
    b = msg.SerializeToString()
    return b"\x94\xc3" + len(b).to_bytes(2, "big") + b


def node_info(n):
    ni = mesh_pb2.NodeInfo(num=n["num"], snr=n["snr"], last_heard=int(time.time()) - random.randint(10, 4000), hops_away=n["hops"])
    ni.user.id, ni.user.long_name, ni.user.short_name, ni.user.hw_model, ni.user.role = f"!{n['num']:08x}", n["long"], n["short"], n["hw"], n["role"]
    ni.position.latitude_i, ni.position.longitude_i = int(n["lat"] * 1e7), int(n["lon"] * 1e7)
    ni.device_metrics.battery_level, ni.device_metrics.channel_utilization, ni.device_metrics.air_util_tx = n["bat"], random.uniform(3, 18), random.uniform(0.2, 3)
    return mesh_pb2.FromRadio(node_info=ni)


def packet(frm, to, port, payload, ch=0, hops=None):
    hs = 3
    p = mesh_pb2.MeshPacket(**{"from": frm, "to": to, "id": random.randint(1, 2**31), "rx_time": int(time.time()), "rx_snr": random.uniform(-12, 8), "rx_rssi": random.randint(-125, -70), "hop_start": hs, "hop_limit": hs - (hops if hops is not None else random.choice([0, 1, 2])), "channel": ch})
    p.decoded.portnum, p.decoded.payload = port, payload
    return mesh_pb2.FromRadio(packet=p)


class Session:
    def __init__(self, conn):
        self.c, self.lock, self.alive = conn, threading.Lock(), True

    def send(self, *msgs):
        with self.lock:
            try:
                self.c.sendall(b"".join(fr(m) for m in msgs))
            except OSError:
                self.alive = False

    def handshake(self, cid):
        me = mesh_pb2.NodeInfo(num=ME)
        me.user.long_name, me.user.short_name, me.user.hw_model = "Bluffs Station MT", "BSMT", 110
        me.position.latitude_i, me.position.longitude_i = int(LAT * 1e7), int(LON * 1e7)
        me.device_metrics.battery_level, me.device_metrics.voltage, me.device_metrics.channel_utilization, me.device_metrics.air_util_tx, me.device_metrics.uptime_seconds = 101, 4.98, 9.4, 1.1, 86400 * 3 + 5000
        out = [mesh_pb2.FromRadio(my_info=mesh_pb2.MyNodeInfo(my_node_num=ME, pio_env="heltec-v4-r8-tft", reboot_count=4)),
               mesh_pb2.FromRadio(metadata=mesh_pb2.DeviceMetadata(firmware_version="2.7.15.567b8ea", hw_model=110)), mesh_pb2.FromRadio(node_info=me)]
        out += [node_info(n) for n in NODES]
        c0 = channel_pb2.Channel(index=0, role=1); c0.settings.psk = b"\x01"
        c1 = channel_pb2.Channel(index=1, role=2); c1.settings.name, c1.settings.psk = "SacMesh", bytes(range(16))
        cfg = config_pb2.Config(); cfg.lora.use_preset, cfg.lora.modem_preset, cfg.lora.region, cfg.lora.hop_limit, cfg.lora.tx_power = True, 0, 1, 3, 30
        dev = config_pb2.Config(); dev.device.role = 0
        out += [mesh_pb2.FromRadio(channel=c0), mesh_pb2.FromRadio(channel=c1), mesh_pb2.FromRadio(config=cfg), mesh_pb2.FromRadio(config=dev), mesh_pb2.FromRadio(config_complete_id=cid)]
        self.send(*out)
        t = telemetry_pb2.Telemetry()
        t.local_stats.num_packets_tx, t.local_stats.num_packets_rx, t.local_stats.num_packets_rx_bad, t.local_stats.num_online_nodes, t.local_stats.num_total_nodes = 412, 5833, 41, 17, 25
        t.local_stats.num_rx_dupe, t.local_stats.num_tx_relay, t.local_stats.noise_floor, t.local_stats.channel_utilization, t.local_stats.air_util_tx = 1290, 233, -109, 9.4, 1.1
        self.send(packet(ME, 0xFFFFFFFF, portnums_pb2.TELEMETRY_APP, t.SerializeToString()))
        for i in range(6):                                              # some history in each channel
            n = random.choice(NODES)
            self.send(packet(n["num"], 0xFFFFFFFF, 1, random.choice(CHAT).encode(), ch=random.choice([0, 0, 1]), hops=n["hops"]))
        n = NODES[2]
        self.send(packet(n["num"], ME, 1, b"Hey Bluffs, is the G3 repeater back up?", hops=1))

    def chatter(self):
        while self.alive:
            time.sleep(random.uniform(6, 12))
            n = random.choice(NODES)
            kind = random.random()
            if kind < .45:
                self.send(packet(n["num"], 0xFFFFFFFF, 1, random.choice(CHAT).encode(), ch=random.choice([0, 1]), hops=n["hops"]))
            elif kind < .7:
                t = telemetry_pb2.Telemetry(); t.environment_metrics.temperature, t.environment_metrics.relative_humidity = random.uniform(8, 22), random.uniform(30, 80)
                self.send(packet(n["num"], 0xFFFFFFFF, portnums_pb2.TELEMETRY_APP, t.SerializeToString()))
            else:
                n["lat"] += random.uniform(-.002, .002)
                pos = mesh_pb2.Position(latitude_i=int(n["lat"] * 1e7), longitude_i=int(n["lon"] * 1e7))
                self.send(packet(n["num"], 0xFFFFFFFF, portnums_pb2.POSITION_APP, pos.SerializeToString()))

    def on_toradio(self, tr):
        if tr.HasField("want_config_id"):
            self.handshake(tr.want_config_id)
            threading.Thread(target=self.chatter, daemon=True).start()
        elif tr.HasField("packet"):
            p = tr.packet
            print("node got text:", p.to, p.channel, p.decoded.payload.decode(errors="replace"), flush=True)
            def later():
                time.sleep(1.2)
                ack = mesh_pb2.MeshPacket(**{"from": ME, "to": ME, "id": random.randint(1, 2**31)})
                ack.decoded.portnum, ack.decoded.request_id, ack.decoded.payload = portnums_pb2.ROUTING_APP, p.id, mesh_pb2.Routing(error_reason=0).SerializeToString()
                self.send(mesh_pb2.FromRadio(packet=ack))                # a neighbour was heard relaying it
                if p.to != 0xFFFFFFFF:
                    time.sleep(1.5)
                    ack2 = mesh_pb2.MeshPacket(**{"from": p.to, "to": ME, "id": random.randint(1, 2**31)})
                    ack2.decoded.portnum, ack2.decoded.request_id, ack2.decoded.payload = portnums_pb2.ROUTING_APP, p.id, mesh_pb2.Routing(error_reason=0).SerializeToString()
                    self.send(mesh_pb2.FromRadio(packet=ack2))           # delivered
            threading.Thread(target=later, daemon=True).start()


def serve(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", port)); s.listen(2)
    print("fake Meshtastic node on", port, flush=True)
    while True:
        conn, _ = s.accept()
        sess = Session(conn)
        buf = bytearray()
        def rx():
            while sess.alive:
                try:
                    d = conn.recv(4096)
                except OSError:
                    break
                if not d:
                    break
                buf.extend(d)
                while True:
                    i = buf.find(b"\x94\xc3")
                    if i < 0 or len(buf) < i + 4:
                        break
                    ln = (buf[i + 2] << 8) | buf[i + 3]
                    if len(buf) < i + 4 + ln:
                        break
                    tr = mesh_pb2.ToRadio(); tr.ParseFromString(bytes(buf[i + 4:i + 4 + ln])); del buf[:i + 4 + ln]
                    sess.on_toradio(tr)
            sess.alive = False
        threading.Thread(target=rx, daemon=True).start()


if __name__ == "__main__":
    serve(int(sys.argv[1]) if len(sys.argv) > 1 else 44030)
