// ✓ Verified in MeshCore chat: a sent message is marked once enough Hoptics Network observers
// (not your own boards) reported its packet. Hostile or missing counts never mark it.
// Run: node tests/test_chat_verify.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

class FakeWS { constructor() { this.readyState = 1; FakeWS.last = this; } send() {} close() { this.readyState = 3; } }
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
const store = { pymc_jwt_token: 'a.b.c' };
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };

let runtime = null;
globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ exists: true, runtime }) });

const { chat, verifyInfo } = await import('../frontend/src/chat.js');
const { service, prefs } = await import('../frontend/src/core.js');
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
Conn.prototype.sendChannelTextMessage = async () => {};
Conn.prototype.getSelfInfo = async () => ({ name: 'Me' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }];
Conn.prototype.getContacts = async () => [];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});

chat.connect('compA');
FakeWS.last.onopen();
for (let i = 0; i < 20 && chat.s.status !== 'online'; i++) await new Promise((r) => setTimeout(r, 10));
chat.open(chat.key.ch(0));
await chat.send('test from the hills');
const m = chat.s.convos.get(chat.key.ch(0)).at(-1);
m.hash = 'abcdef0123456789';            // openHop reports hashes in lower case; the service in upper
const feedOn = (msgs) => ({ network: { settings: { net_source: 'corescope', net_url: 'wss://scope.sacmesh.org/ws' }, msgs } });

// default: on, 2 observers; no feed yet -> not verified, and the page says why
assert.equal(verifyInfo(m).on, true); assert.equal(verifyInfo(m).need, 2); assert.equal(verifyInfo(m).ok, false);
runtime = { network: { settings: { net_source: 'off' }, msgs: { ABCDEF0123456789: [9, 1] } } };
await service.load();
assert.equal(verifyInfo(m).feedOn, false); assert.equal(verifyInfo(m).ok, false, 'feed off: never verified');

// one observer: not yet
runtime = feedOn({ ABCDEF0123456789: [1, 1] }); await service.load();
assert.equal(m.obs, 1); assert.equal(verifyInfo(m).ok, false); assert.equal(verifyInfo(m).where, 'SacMesh');
// hostile shapes are ignored
for (const bad of [{ ABCDEF0123456789: ['9', 1] }, { ABCDEF0123456789: [2.5, 1] }, { ABCDEF0123456789: { 0: 9 } }, { ABCDEF0123456789: [-5, 1] }, 'x', null, []]) {
  runtime = feedOn(bad); await service.load();
}
assert.equal(m.obs, 1, 'bad counts never change it');
runtime = feedOn({ ABCDEF0123456789: [1e9, 1] }); await service.load();
assert.equal(m.obs, 999, 'huge counts are capped');
m.obs = 1;
// two observers: verified; the feed forgetting it later keeps the mark
runtime = feedOn({ ABCDEF0123456789: [2, 1] }); await service.load();
assert.equal(verifyInfo(m).ok, true);
runtime = feedOn({}); await service.load();
assert.equal(verifyInfo(m).ok, true, 'stays verified');
// threshold and off switch
prefs.set('verifyN', 3); assert.equal(verifyInfo(m).ok, false);
prefs.set('verifyN', 77); assert.equal(verifyInfo(m).need, 2, 'odd threshold falls back to 2');
prefs.set('verify', false); assert.equal(verifyInfo(m).ok, false);
prefs.set('verify', true);
// a message never heard on air (no hash) is never matched
await chat.send('second'); const m2 = chat.s.convos.get(chat.key.ch(0)).at(-1);
runtime = feedOn({ UNDEFINED: [9, 1], '': [9, 1] }); await service.load();
assert.ok(!m2.obs);
// other CoreScope servers are named generically
runtime = { network: { settings: { net_source: 'corescope', net_url: 'wss://evil.example/sacmesh.org' }, msgs: {} } }; await service.load();
assert.equal(verifyInfo(m).where, 'Hoptics Network', 'only a sacmesh.org host is called SacMesh');
runtime = { network: { settings: { net_source: 'mqtt' }, msgs: {} } }; await service.load();
assert.equal(verifyInfo(m).where, 'Hoptics Network');

console.log('chat verify tests passed');
process.exit(0);
