// How long a message can be depends only on the kind of conversation and your name, never on what was typed or sent
// before, and nothing too long leaves the page. Run: node tests/test_chat_limit.mjs
import assert from 'node:assert/strict';

const sockets = [];
class FakeWS { constructor() { this.readyState = 1; sockets.push(this); } send() {} close() { this.readyState = 3; } }
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };
let list = [];
globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ success: true, data: list }), text: async () => JSON.stringify({ success: true, data: list }) });

const { chat } = await import('../frontend/src/chat.js');
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
const sent = []; let self = { name: 'Bluffs G3 Companion' };          // 19 bytes: 160 - 19 - 2 = 139
Object.assign(Conn.prototype, { getSelfInfo: async () => self, getChannels: async () => [{ channelIdx: 0, name: '#test' }, { channelIdx: 1, name: 'Public' }], getContacts: async () => [],
  syncNextMessage: async () => null, deviceQuery: async () => ({}), sendChannelTextMessage: async (i, t) => { sent.push(t); } });
const link = async (name) => { chat.connect(name); sockets.at(-1).onopen(); for (let i = 0; i < 50 && chat.s.status !== 'online'; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(chat.s.status, 'online'); };

await link('a'); chat.open('c:0');
assert.equal(chat.room(), 139);
for (const t of ['hi', 'x'.repeat(139), 'é'.repeat(69)]) { assert.equal((await chat.send(t)).stage, 'sent'); assert.equal(chat.room(), 139, 'sending changes nothing'); }
chat.open('c:1'); assert.equal(chat.room(), 139); chat.open(`d:${'ab'.repeat(32)}`); assert.equal(chat.room(), 160);
chat.open('c:0'); const n = sent.length;
assert.equal(await chat.send('x'.repeat(140)), undefined); assert.equal(await chat.send('é'.repeat(70)), undefined); assert.equal(sent.length, n);

// the name got longer since: openHop would cut the end off a retry without saying so
const m = await chat.send('y'.repeat(139));
chat.s.self = { name: 'Bluffs G3 Companion 2' };
const again = await chat.retry(m); assert.equal(again.stage, 'failed'); assert.match(again.err, /Too long by 2 bytes/); assert.equal(sent.length, n + 1);

// a companion that doesn't say its name: the last one's is not used, and room is held for the longest
self = null; await link('b'); chat.open('c:0'); assert.equal(chat.room(), 126);
list = [{ companion_name: 'b', node_name: 'Bee' }]; await chat.loadCompanions(); assert.equal(chat.room(), 155);
console.log('chat limit tests passed');
process.exit(0);
