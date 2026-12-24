"""Local mock of the openHop API for visual testing. Fake data only."""
import json, math, random, time, sys, os, subprocess
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
ROOT = os.path.join(os.path.dirname(__file__), '..', 'share', 'openhop', 'plugins', 'hoptics.scope')
now = time.time(); random.seed(4)
LAT, LON = 38.68, -121.21
def nb(i):
    a, d = random.uniform(0, 6.28), random.uniform(0.02, 0.5)
    return {"node_name": random.choice(["SMF Ridge", "Folsom Hill", "Auburn W6EK", "Citrus Hts", "Rocklin Tower", "Kesh-909", "OffGrid", "N6OIM Office", "Bigg", "RedBeard"]) + f" {i}", "is_repeater": i % 3 == 0, "route_type": 1, "contact_type": ["Repeater", "Companion", "Room"][i % 3], "latitude": LAT + d * math.cos(a), "longitude": LON + d * math.sin(a), "first_seen": now - 86400 * 9, "last_seen": now - random.randint(10, 9000), "rssi": random.randint(-120, -70), "snr": round(random.uniform(-14, 11), 1), "advert_count": random.randint(1, 90), "zero_hop": i % 4 == 0}
def pkt(i):
    t = random.choice([4, 5, 5, 2, 3, 8, 9, 0]);  tx = random.random() < .4
    return {"timestamp": now - i * 7, "type": t, "route": random.choice([1, 1, 2, 0]), "rssi": random.randint(-118, -60), "snr": round(random.uniform(-12, 10), 1), "score": .8, "tx_delay_ms": 140, "airtime_ms": random.randint(80, 600), "transmitted": tx, "is_duplicate": (not tx) and random.random() < .5, "packet_hash": "%016x" % random.getrandbits(64), "drop_reason": None if tx else random.choice([None, "duplicate", "hop_limit"]), "src_hash": "%04x" % random.getrandbits(16), "dst_hash": "%04x" % random.getrandbits(16), "original_path": "a1b2c3", "forwarded_path": None, "path_hash_size": 1, "raw_packet": "%064x" % random.getrandbits(256), "payload_length": 40, "length": 52, "lbt_attempts": 1, "lbt_channel_busy": False}
def series(h):
    n = 61; ts = [now - h * 3600 + i * h * 3600 / (n - 1) for i in range(n)]
    def s(name, typ, f): return {"name": name, "type": typ, "data": [[t, f(i)] for i, t in enumerate(ts)]}
    return {"timestamps": ts, "series": [s("rx", "rx_count", lambda i: 20 + 8 * math.sin(i / 6) + random.random() * 5), s("tx", "tx_count", lambda i: 9 + 4 * math.sin(i / 5) + random.random() * 3), s("drop", "drop_count", lambda i: 6 + random.random() * 4), s("snr", "avg_snr", lambda i: 3 + math.sin(i / 9) * 2), s("rssi", "avg_rssi", lambda i: -96 + random.random() * 4), s("nc", "neighbor_count", lambda i: 230 + i // 10)]}
API = {
 "/api/stats": {"local_hash": "5e29d0b6", "rx_count": 48211, "forwarded_count": 20113, "dropped_count": 21007, "rx_per_hour": 1204, "forwarded_per_hour": 498, "uptime_seconds": 412000, "noise_floor_dbm": -111.5, "neighbors": {"%064x" % random.getrandbits(256): nb(i) for i in range(60)}, "config": {"node_name": "BLUFFS_G3_OH", "repeater": {"mode": "forward", "latitude": LAT, "longitude": LON, "max_flood_hops": 64}}},
 "/api/hardware_stats": {"success": True, "data": {"cpu": {"usage_percent": 23, "count": 4, "frequency": 1000, "load_avg": {"1": .4, "5": .5, "15": .45}}, "memory": {"total": 4e8, "used": 2.1e8, "usage_percent": 52}, "disk": {"total": 3e10, "free": 2e10, "usage_percent": 33}, "network": {"bytes_sent": 1e9, "bytes_recv": 2e9}, "system": {"uptime": 500000, "os": "Linux", "kernel": "6.6.51", "arch": "aarch64"}, "temperatures": {"cpu_thermal": 48.2}}},
 "/api/packet_stats": {"success": True, "data": {"packet_types": [{"type": 4, "count": 9000}, {"type": 5, "count": 6100}, {"type": 2, "count": 1200}, {"type": 3, "count": 900}, {"type": 8, "count": 400}, {"type": 9, "count": 120}], "drop_reasons": [{"reason": "duplicate", "count": 8200}, {"reason": "hop_limit", "count": 1400}, {"reason": "score_threshold", "count": 900}]}},
 "/api/companion/": {"success": True, "data": [{"companion_name": "Open hop Companion rptr", "node_name": "Bluffs G3 Companion", "is_running": False, "contacts_count": 243, "channels_count": 14, "max_contacts": 1000, "offline_queue_size": 512}]},
}
sys.path[:0] = [os.path.join(os.path.dirname(__file__), '..'), os.path.dirname(os.path.abspath(__file__))]
import hoptics_scope_net as hn
NETCFG = hn.net_config({"net_source": "corescope", "net_url": "wss://scope.sacmesh.org/ws", "net_mine": ["A1B2C3D4E5F6", "0BADC0FFEE00"], "mqtt_pass": "x"})
_col = hn.Collector(NETCFG["net_mine"]); _col.status("live")
NETCFG["net_regions"] = ["SMF", "SCK"]
_col.set_directory({"A1B2C3D4E5F6": {"region": "SMF", "name": ""}, "C0FFEE123456": {"region": "SMF", "name": ""}, "D00D00D00D00": {"region": "SMF", "name": ""}, "1234567890AB": {"region": "SCK", "name": ""}, "FACEFACE0001": {"region": "SMF", "name": ""}, "BEEF00112233": {"region": "SMF", "name": ""}, "AAAA00000001": {"region": "SFO", "name": ""}, "AAAA00000002": {"region": "STS", "name": ""}, "AAAA00000003": {"region": "RNO", "name": ""}, "AAAA00000004": {"region": "LAX", "name": ""}},
    {"SMF": {"name": "SMF", "lat": 38.6954, "lon": -121.5908}, "SCK": {"name": "SCK", "lat": 37.894, "lon": -121.238}, "SFO": {"name": "SFO", "lat": 37.6213, "lon": -122.379}, "STS": {"name": "STS", "lat": 38.509, "lon": -122.8128}, "RNO": {"name": "RNO", "lat": 39.4991, "lon": -119.7681}, "LAX": {"name": "LAX", "lat": 33.9425, "lon": -118.4081}})
OBS = [("A1B2C3D4E5F6", "BLUFFS HOPTICS RC32"), ("C0FFEE123456", "Folsom Ridge Obs"), ("D00D00D00D00", "Auburn W6EK Obs"), ("1234567890AB", "Rocklin MQTT"), ("FACEFACE0001", "Elk Grove Obs"), ("BEEF00112233", "Davis Hilltop")]
for k in range(400):
    d = hn.decode(bytes([random.choice([0x11, 0x15, 0x15, 0x09, 0x0e, 0x22]), 0x40 | random.randint(0, 5)]) + bytes(random.getrandbits(8) for _ in range(12 + k % 7)))
    if not d: continue
    for o in random.sample(OBS, random.randint(1, 4)):
        _col.add(dict(d, obs=o[0], name=o[1], snr=round(random.uniform(-12, 11), 1), rssi=random.randint(-120, -70)), frozenset(NETCFG['net_regions']))
    _col.add(dict(d, obs='AAAA0000000%d' % (k % 4 + 1), name='far', snr=1.0, rssi=-90), frozenset(NETCFG['net_regions']))
NETSNAP = _col.snapshot(NETCFG); NETSNAP["recent"][0]["hash"] = "%016X" % 7
# Reach: the real worker against a pretend server (REACH_OFF=1 shows the page with no server set)
import hoptics_scope_reach as hr
from fake_corescope import Fake, ME
FAKE = Fake(); OFF = bool(os.environ.get('REACH_OFF'))
def slow(u): time.sleep(.25); return FAKE.fetch(u)
REACH = hr.Reach(dict(NETCFG, net_source='off') if OFF else NETCFG, 'mock', _col, fetch=slow); REACH.start()
API["/api/stats"]["local_hash"] = "0x5e29"; API["/api/stats"]["neighbors"] = {n["public_key"]: dict(nb(i), node_name=n["name"], latitude=n["lat"] or 0, longitude=n["lon"] or 0, is_repeater=True) for i, n in enumerate(FAKE.nodes[1:50])}
API["/api/trace_info"] = {"success": True, "data": {"hashes": {"1": "0x5e", "2": "0x5e29", "4": "0x5e29d0b6"}}}
CODES = [FAKE.code(n) for n in FAKE.nodes[1:14]]
def sent(i):
    '''One packet this repeater passed on, and the echoes it heard of it.'''
    h = "%016X" % (0xABC0000000000000 + i); t = now - 30 - i * 41; first = random.choice(CODES); base = dict(pkt(1), packet_hash=h, route=1, type=random.choice([5, 5, 4, 2]), drop_reason=None)
    out = [dict(base, timestamp=t, transmitted=True, is_duplicate=False, original_path=json.dumps([first]))]
    for k in random.sample(CODES, random.choice([0, 1, 1, 2, 3])): out.append(dict(base, timestamp=t + 1, transmitted=False, is_duplicate=True, original_path=json.dumps([first, "5E29", k])))
    return out
_col.directory.update({k[:12]: {"region": v[3], "name": v[0], "lat": v[1] or None, "lon": v[2] or None} for k, v in FAKE.obs.items()})
SENT = [p for i in range(60) for p in sent(i)]
for k in range(12):   # packets still spreading, for the live map
    rs = [x for x in FAKE.routes(f"live{k}") if random.random() < .5]
    for x in rs: _col.add({"hash": "%016X" % (0xFEED0000 + k), "type": 5, "route": 1, "hops": 1, "hsz": 2, "path": json.loads(x["path_json"]), "len": 40, "obs": "A1B2C3D4E5F6", "name": "BLUFFS HOPTICS RC32", "snr": 3.0, "rssi": -90}, frozenset(NETCFG['net_regions']))
def reach_runtime(rt):
    for x in _col.recent.values():
        if x["hash"].startswith("00000000FEED"): x["_at"] = int(time.time())
    if not OFF: rt["network"] = _col.snapshot(NETCFG)
    else: rt["network"] = {"settings": {"net_source": "off"}, "state": "off"}
    rt["reach"] = REACH.snapshot(_col.live_hops()); return rt
class H(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def j(self, o): b = json.dumps(o).encode(); self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        p = self.path.split('?')[0]; q = self.path.split('?')[1] if '?' in self.path else ''
        hrs = float(dict(x.split('=') for x in q.split('&') if '=' in x).get('hours', 6))
        if p in API: return self.j(API[p])
        if p == '/api/plugins/runtime' and DATA:
            try: rt = json.load(open(os.path.join(DATA, 'runtime.json')))
            except (OSError, ValueError): return self.j({'success': True, 'data': {'id': 'hoptics.scope', 'exists': False}})
            rt['network'] = NETSNAP; return self.j({'success': True, 'data': {'id': 'hoptics.scope', 'exists': True, 'runtime': rt}})
        if p == '/api/plugins/runtime': return self.j({'success': True, 'data': {'id': 'hoptics.scope', 'exists': True, 'runtime': reach_runtime({'updated': now - 40, 'config': {'lat': LAT, 'lon': LON, 'radius_km': 150, 'quake_min_mag': 3, 'channel': '#alert'}, 'network': NETSNAP, 'errors': [], 'alerts': [{'id': 'nws:1', 'source': 'NWS', 'title': 'Dense Fog Advisory', 'area': 'Western Yolo County', 'severity': 'minor', 'text': 'NWS: Dense Fog Advisory - Western Yolo County until 12:00', 'detail': 'Visibility one quarter mile or less in dense fog.', 'instruction': 'Slow down and use low beams.', 'at': '', 'expires': ''}, {'id': 'usgs:1', 'source': 'USGS', 'title': 'M4.2 earthquake', 'area': '10 km N of Folsom, CA', 'severity': 'moderate', 'text': 'QUAKE M4.2 10 km N of Folsom, CA 23:53', 'detail': '', 'instruction': '', 'at': '', 'expires': ''}]})}})
        if p == '/api/plugins/settings' and DATA: return self.j({'success': True, 'data': {'config': live_config()}})
        if p == '/api/plugins/settings': return self.j({'success': True, 'data': {'config': {'lat': LAT, 'lon': LON, 'mqtt_pass': 'x', 'net_source': 'corescope', 'net_mine': NETCFG['net_mine']}}})
        if p == '/api/companion/channels': return self.j({'success': True, 'data': [{'index': 0, 'name': 'Public'}, {'index': 13, 'name': '#alert'}]})
        if p == '/api/recent_packets' and 'limit=1000' in q: return self.j(sorted(SENT, key=lambda x: -x['timestamp']))
        if p == '/api/recent_packets': return self.j([dict(pkt(i), packet_hash=NETSNAP['recent'][i]['hash'].lower()) if i < 12 else pkt(i) for i in range(120)])
        if p == '/api/metrics_graph_data': return self.j({"success": True, "data": series(hrs)})
        if p == '/api/noise_floor_history': return self.j({"success": True, "data": {"history": [{"timestamp": now - hrs * 3600 + i * hrs * 36, "noise_floor_dbm": -112 + 3 * math.sin(i / 8) + random.random()} for i in range(100)]}})
        if p == '/api/noise_floor_stats': return self.j({"success": True, "data": {"stats": {"measurement_count": 900, "avg_noise_floor": -111.4, "min_noise_floor": -115.2, "max_noise_floor": -106.9}}})
        if p.startswith('/plugins/hoptics.scope/'):
            rel = p[len('/plugins/hoptics.scope/'):] or 'index.html'
            f = os.path.join(ROOT, 'ui', rel)
            if not os.path.isfile(f): f = os.path.join(ROOT, 'ui', 'index.html')
            ct = {'js': 'text/javascript', 'css': 'text/css', 'svg': 'image/svg+xml', 'html': 'text/html'}[f.rsplit('.', 1)[1]]
            self.send_response(200); self.send_header('Content-Type', ct); self.end_headers(); self.wfile.write(open(f, 'rb').read()); return
        self.send_response(404); self.end_headers()
class H2(H):
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); b = self.rfile.read(min(n, 300000)); print('POST', self.path, b.decode()[:400], flush=True)
        if self.path.startswith('/api/plugins/settings') and DATA:
            body = json.loads(b)
            tmp = os.path.join(DATA, '.cfg.tmp'); json.dump(body['config'], open(tmp, 'w')); os.replace(tmp, os.path.join(DATA, 'config.json'))
            if body.get('restart'): start_service()
        if self.path.startswith('/api/plugins/settings'): REACH.ask(hr.ask_config(json.loads(b).get('config')))
        if self.path.startswith('/api/send_advert'): FAKE.advert(ME, 'Bluffs <b>G3</b>', LAT, LON)
        self.j({'success': True})

# Live mode (SCOPE_DATA=/some/dir): run the real Scope service in that folder, serve its runtime.json
# and config.json, and restart it on a settings save with restart, the way openHop does.
DATA = os.environ.get('SCOPE_DATA')
SVC = None
def start_service():
    global SVC
    if SVC: SVC.terminate(); SVC.wait(5)
    SVC = subprocess.Popen([sys.executable, os.path.join(os.path.dirname(__file__), '..', 'hoptics_scope_service.py')], env={**os.environ, 'OPENHOP_PLUGIN_DATA': DATA})
def live_config():
    try: return json.load(open(os.path.join(DATA, 'config.json')))
    except (OSError, ValueError): return {}
if DATA:
    os.makedirs(DATA, exist_ok=True); start_service()
ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1]) if len(sys.argv) > 1 else 8765), H2).serve_forever()
