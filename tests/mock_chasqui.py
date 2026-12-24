"""A repeater, its companion and a Chasqui team, for trying the Chasqui page in a browser.

Serves the built UI and just enough of openHop's API, a live packet feed (/ws/packets) with the team's channel
messages encrypted exactly as MeshCore does (AES-128-ECB, 2-byte HMAC-SHA256, SHA-256 channel hash), and a MeshCore
companion on /ws/companion_frame (self info, 40 channel slots, channel send, set channel). Runners report in, answer
roll calls the page sends, and one of them calls for help. Nothing here touches a radio.

    python3 tests/mock_chasqui.py [port]        then open http://127.0.0.1:<port>/plugins/hoptics.scope/#/chasqui
Env: CHQ_CODE=<team code> joins that team's traffic (default: a fixed test key); CHQ_FAST=1 speeds the story up.
Needs: pip install aiohttp cryptography
"""
import asyncio, hashlib, hmac, json, os, random, struct, sys, time
from aiohttp import web, WSMsgType
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

ROOT = os.path.join(os.path.dirname(__file__), '..', 'share', 'openhop', 'plugins', 'hoptics.scope', 'ui')
LAT, LON = 38.6954, -121.2271
KEY = bytes((i * 37 + 11) & 255 for i in range(16))
TEAM = 'SMF Ops'
FAST = os.environ.get('CHQ_FAST') == '1'
CONFIG = {}                       # the plugin's settings, as openHop keeps them
B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

def code_parse(s):
    v = []
    for c in s.upper():
        if c in '- ': continue
        c = {'O': '0', 'I': '1', 'L': '1'}.get(c, c)
        v.append(B32.index(c))
    acc = bits = 0; out = bytearray()
    for x in v:
        acc = (acc << 5) | x; bits += 5
        if bits >= 8: bits -= 8; out.append((acc >> bits) & 255)
    return bytes(out[:16])
if os.environ.get('CHQ_CODE'): KEY = code_parse(os.environ['CHQ_CODE'])

def team_packet(key, line, hops=1, hash_size=2, ts=None):
    """A group-text packet as MeshCore builds it (BaseChatMesh::sendGroupMessage, Mesh::createGroupDatagram)."""
    data = struct.pack('<I', int(ts or time.time())) + b'\x00' + line.encode()
    data += b'\x00' * (-len(data) % 16)
    enc = Cipher(algorithms.AES(key), modes.ECB()).encryptor()
    ct = enc.update(data) + enc.finalize()
    mac = hmac.new(key + b'\x00' * 16, ct, hashlib.sha256).digest()[:2]
    payload = bytes([hashlib.sha256(key).digest()[0]]) + mac + ct
    path = bytes(random.getrandbits(8) for _ in range(hops * hash_size))
    return bytes([(5 << 2) | 1, ((hash_size - 1) << 6) | hops]) + path + payload

def record(raw, tx=False):
    # as openHop's live feed sends it: the whole packet, its payload, and the path as a list of hash strings
    hs, n = (raw[1] >> 6) + 1, raw[1] & 63
    path = [raw[2 + i * hs:2 + (i + 1) * hs].hex().upper() for i in range(n)]
    pay = raw[2 + n * hs:]
    return {'timestamp': time.time(), 'type': (raw[0] >> 2) & 15, 'route': raw[0] & 3, 'rssi': random.randint(-118, -70), 'snr': round(random.uniform(-9, 9), 1),
            'transmitted': tx, 'is_duplicate': False, 'packet_hash': '%016x' % random.getrandbits(64), 'raw_packet': raw.hex(), 'payload': pay.hex(), 'payload_length': len(pay),
            'length': len(raw), 'airtime_ms': 300, 'tx_delay_ms': 0, 'path_hash_size': hs, 'original_path': json.dumps(path), 'src_hash': None, 'dst_hash': None}

RUNNERS = {
    'Ana':  (38.7012, -121.1805), 'Ben': (38.6650, -121.1520), 'Cruz': (38.7400, -121.2700),
    'Dee':  (38.7250, -121.1580), 'Eli': (38.6800, -121.3050),
}
FEED, HISTORY = set(), []

async def to_feed(rec):
    HISTORY.insert(0, {k: v for k, v in rec.items() if k not in ('raw_packet', 'path_hash_size')}); del HISTORY[200:]   # openHop's history: payload only
    for ws in list(FEED):
        try: await ws.send_str(json.dumps({'type': 'packet', 'data': rec}))
        except Exception: FEED.discard(ws)

async def heard(who, line, hops=None):
    """A runner's line: the repeater hears it (feed), and the companion gets it too if it has the team channel."""
    await to_feed(record(team_packet(KEY, f'{who}: {line}', hops if hops is not None else random.randint(0, 3))))
    for c in list(COMPANIONS): await c.channel_msg(KEY, f'{who}: {line}')
    # some traffic that isn't the team's: another channel, an advert
    if random.random() < .5: await to_feed(record(team_packet(os.urandom(16), 'Someone: hello on another channel')))

async def story():
    gap = .5 if FAST else 3
    await asyncio.sleep(gap)
    for who, (la, lo) in RUNNERS.items():
        await heard(who, f'^P {la:.5f},{lo:.5f} OK'); await asyncio.sleep(gap)
    await heard('Ben', '^S MOVE heading to the bridge'); await asyncio.sleep(gap)
    await heard('Cruz', '^M a1z WATER 38.73100,-121.26000 Spring by the oak'); await asyncio.sleep(gap)
    await heard('Ana', '^T SPOT trail washed out past the second gate'); await asyncio.sleep(gap)
    await heard('Eli', 'radio check, anyone on the team channel?'); await asyncio.sleep(gap * 3)
    await heard('Dee', '^H 38.72500,-121.15800 twisted ankle at the creek'); await asyncio.sleep(gap)
    await heard('P4 Console', '^R 7'); asyncio.ensure_future(answer_roll(7))      # another command post calls a roll
    while True:
        await asyncio.sleep(20 if not FAST else 4)
        who = random.choice([r for r in RUNNERS if r != 'Dee']); la, lo = RUNNERS[who]   # Dee keeps calling for help
        la += random.uniform(-.004, .004); lo += random.uniform(-.004, .004); RUNNERS[who] = (la, lo)
        await heard(who, f'^P {la:.5f},{lo:.5f} {random.choice(["OK", "MOVE", "OK"])}')

async def answer_roll(seq):
    for who in ['Ana', 'Cruz', 'Ben', 'Eli']:
        await asyncio.sleep(random.uniform(.6, 2.0) if FAST else random.uniform(2, 6))
        la, lo = RUNNERS[who]
        await heard(who, f'^A {seq} {"MOVE" if who == "Ben" else "OK"} {la:.5f},{lo:.5f}')

# ---------------- the companion ----------------
COMPANIONS = set()
class Companion:
    NAME = 'Bluffs G3 Companion'
    def __init__(self, ws):
        self.ws = ws; self.inbox = []
        self.slots = [('Public', bytes.fromhex('8b3387e9c5cdea6ac9e5edbaa115cd72'))] + [('', bytes(16))] * 39
    async def frame(self, b):
        await self.ws.send_bytes(bytes([0x3e]) + struct.pack('<H', len(b)) + b)
    async def ok(self): await self.frame(b'\x00')
    async def err(self, code=1): await self.frame(bytes([1, code]))
    async def channel_msg(self, key, line):
        idx = next((i for i, (n, k) in enumerate(self.slots) if n and k == key), None)
        if idx is None: return
        snr = random.randint(-30, 30)
        # ChannelMsgRecvV3: snr x4, 2 reserved, channel, path length, text type, sender time, "Name: text"
        self.inbox.append(bytes([17, snr & 255, 0, 0, idx, random.randint(0, 3), 0]) + struct.pack('<I', int(time.time())) + line.encode())
        await self.frame(b'\x83')                                     # MsgWaiting
    async def handle(self, b):
        cmd = b[0]
        if cmd == 22: return await self.err()                         # DeviceQuery: not needed here
        if cmd == 1:                                                  # AppStart -> SelfInfo
            pk = hashlib.sha256(self.NAME.encode()).digest()
            return await self.frame(bytes([5, 1, 22, 22]) + pk + struct.pack('<ii', int(LAT * 1e6), int(LON * 1e6)) + b'\x00' * 3 + b'\x00' +
                                    struct.pack('<II', 909875, 62500) + bytes([9, 5]) + self.NAME.encode())
        if cmd == 4:                                                  # GetContacts: none
            await self.frame(b'\x02' + struct.pack('<I', 0)); return await self.frame(b'\x04' + struct.pack('<I', 0))
        if cmd == 10:                                                 # SyncNextMessage
            return await self.frame(self.inbox.pop(0) if self.inbox else b'\x0a')
        if cmd == 31:                                                 # GetChannel
            i = b[1]
            if i >= len(self.slots): return await self.err()
            n, k = self.slots[i]
            return await self.frame(bytes([18, i]) + n.encode().ljust(32, b'\x00')[:32] + k)
        if cmd == 32:                                                 # SetChannel
            i, n, k = b[1], b[2:34].split(b'\x00')[0].decode(), b[34:50]
            if i >= len(self.slots) or len(k) != 16: return await self.err()
            self.slots[i] = (n, k); print(f'companion: channel {i} = {n!r}', flush=True); return await self.ok()
        if cmd == 3:                                                  # SendChannelTxtMsg: type, idx, ts, text
            i, text = b[2], b[7:].decode(errors='replace')
            n, k = self.slots[i] if i < len(self.slots) else ('', b'')
            if not n: return await self.err()
            print(f'companion sends on {n!r}: {text}', flush=True)
            await self.ok()
            await to_feed(record(team_packet(k, f'{self.NAME}: {text}', 0), tx=True))   # the repeater transmits it
            if k == KEY and text.startswith('^R '): asyncio.ensure_future(answer_roll(int(text[3:])))
            return
        if cmd == 7: return await self.ok()                           # advert
        return await self.err()

async def companion_ws(req):
    ws = web.WebSocketResponse(); await ws.prepare(req)
    c = Companion(ws); COMPANIONS.add(c); buf = b''
    try:
        async for m in ws:
            if m.type != WSMsgType.BINARY: continue
            buf += m.data
            while len(buf) >= 3 and buf[0] == 0x3c:
                n = buf[1] | (buf[2] << 8)
                if len(buf) < 3 + n: break
                f, buf = buf[3:3 + n], buf[3 + n:]
                await c.handle(f)
    finally: COMPANIONS.discard(c)
    return ws

async def packets_ws(req):
    ws = web.WebSocketResponse(); await ws.prepare(req); FEED.add(ws)
    try:
        async for m in ws:
            if m.type == WSMsgType.TEXT and '"ping"' in m.data: await ws.send_str('{"type":"pong"}')
    finally: FEED.discard(ws)
    return ws

def j(o): return web.json_response(o)
async def api(req):
    p = req.path
    if p == '/api/stats': return j({'rx_count': 1000, 'forwarded_count': 400, 'dropped_count': 300, 'uptime_seconds': 90000, 'noise_floor_dbm': -112, 'neighbors': {},
                                    'config': {'node_name': 'BLUFFS_G3_OH', 'repeater': {'mode': 'forward', 'latitude': LAT, 'longitude': LON}, 'radio': {'spreading_factor': 9, 'bandwidth': 62500, 'coding_rate': 5}}})
    if p == '/api/companion/': return j({'success': True, 'data': [{'companion_name': 'rptr', 'node_name': Companion.NAME, 'is_running': True}]})
    if p == '/api/plugins/settings':
        if req.method == 'POST':
            body = await req.json(); CONFIG.clear(); CONFIG.update(body.get('config') or {})
            print('settings saved:', json.dumps({k: v for k, v in CONFIG.items() if k == 'chasqui'})[:300], flush=True)
            return j({'success': True, 'data': {}})
        return j({'success': True, 'data': {'config': CONFIG}})
    if p == '/api/plugins/runtime': return j({'success': True, 'data': {'id': 'hoptics.scope', 'exists': False}})
    if p == '/api/recent_packets': return j(HISTORY)
    if p == '/api/hardware_stats': return j({'success': True, 'data': {}})
    return j({'success': True, 'data': {}})

async def ui(req):
    rel = req.match_info.get('rel') or 'index.html'
    f = os.path.join(ROOT, rel)
    if not os.path.isfile(f): f = os.path.join(ROOT, 'index.html')
    return web.FileResponse(f)

async def main():
    app = web.Application()
    app.router.add_get('/ws/packets', packets_ws); app.router.add_get('/ws/companion_frame', companion_ws)
    app.router.add_route('*', '/api/{tail:.*}', api)
    app.router.add_get('/plugins/hoptics.scope/{rel:.*}', ui)
    r = web.AppRunner(app); await r.setup()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    await web.TCPSite(r, '127.0.0.1', port).start()
    print(f'http://127.0.0.1:{port}/plugins/hoptics.scope/#/chasqui  (team {TEAM!r}, code needed: see the test)', flush=True)
    asyncio.ensure_future(story())
    await asyncio.Event().wait()

if __name__ == '__main__':
    asyncio.run(main())
