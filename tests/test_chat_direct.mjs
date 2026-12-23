// Direct tab, message history from openHop, saved-route decoding and the byte limit.
// Run: node tests/test_chat_direct.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

const sockets = [];
class FakeWS { constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); } send() {} close() { this.readyState = 3; } }
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };

const me = 'ee'.repeat(32), bob = 'aa'.repeat(32), amy = 'bb'.repeat(32), gone = 'cc'.repeat(32);
const u8 = (x) => Uint8Array.from(Buffer.from(x, 'hex'));
const base = 1798000000;
let rows = [], calls = 0, status = 200, gate = null;
const row = (id, o) => ({ id, sender_key: '', recipient_key: '', txt_type: 0, timestamp: base + id, text: `Al: m${id}`, is_channel: true, channel_idx: 0, path_len: 0x42, snr: 5, channel_data_type: 0, created_at: base + id + 1, ...o });
const dm = (id, from, to, text, o) => row(id, { sender_key: from, recipient_key: to, text, is_channel: false, path_len: 255, ...o });
globalThis.fetch = async (url) => {
  const u = new URL(url, 'http://pi');
  const json = (b, st = 200) => ({ ok: st < 400, status: st, headers: { get: () => 'application/json' }, json: async () => b });
  if (u.pathname !== '/api/companion/messages') return json({});
  calls++;
  if (gate) await gate;
  if (status !== 200) return json({ error: 'x' }, status);
  const since = Number(u.searchParams.get('since')), limit = Number(u.searchParams.get('limit'));
  assert.ok(limit <= 500); assert.ok(['compA', 'compB'].includes(u.searchParams.get('companion_name')));
  const src = u.searchParams.get('companion_name') === 'compA' ? rows : [];
  return json({ success: true, data: src.filter((x) => x.id > since).slice(0, limit) });
};

const { chat, dmList, routeText, explain } = await import('../frontend/src/chat.js');
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
let queue = []; const sent = [];
Conn.prototype.getSelfInfo = async () => ({ name: 'Me', publicKey: u8(me) });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }];
Conn.prototype.getContacts = async () => [{ publicKey: u8(bob), advName: 'Bob', type: 1, outPathLen: 65, lastAdvert: 1 }, { publicKey: u8(amy), advName: 'Amy', type: 1, outPathLen: -1, lastAdvert: 2 }];
Conn.prototype.deviceQuery = async () => ({});
Conn.prototype.syncNextMessage = async () => queue.shift() || null;
Conn.prototype.sendTextMessage = async (pk, t) => { sent.push(t); return { expectedAckCrc: 1, result: 0, estTimeout: 1000 }; };
Conn.prototype.sendChannelTextMessage = async (i, t) => { sent.push(t); };
const s = chat.s, wait = async (f) => { for (let i = 0; i < 1000 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); assert.ok(f(), 'timed out'); };
const link = async (name) => { chat.connect(name); sockets.at(-1).onopen(); await wait(() => s.status === 'online'); };
const texts = (k) => (s.convos.get(k) || []).map((m) => m.text);

// 1. saved routes: top two bits are the hop code size, the low six the hop count
assert.equal(routeText(-1), 'no route yet · flood'); assert.equal(routeText(255), 'no route yet · flood');
assert.equal(routeText(0), 'direct'); assert.equal(routeText(0x40), 'direct');
assert.equal(routeText(0x41), '1 hop route', 'was shown as "65 hop route"'); assert.equal(routeText(66), '2 hop route');
assert.equal(routeText(0x82 - 256), '2 hop route', '3-byte codes arrive as a negative number, and are still a route');

// 2. history: a big store, direct messages spread through it, found without the newest id being known
rows = Array.from({ length: 12712 }, (_, i) => row(i + 1));
rows[99] = dm(100, gone, '', 'long ago');
rows[11999] = dm(12000, bob, '', 'hi from bob');
rows[12699] = dm(12700, amy, '', 'hi from amy');
rows[12709] = dm(12710, me, bob, 'yo bob', { path_len: 0, snr: null });
rows[12710] = dm(12711, bob, '', 'secret', { txt_type: 1 });         // remote admin, not chat
rows[12000] = row(12001, { text: null }); rows[12001] = row(12002, { timestamp: 'x' }); rows[12002] = dm(12003, 'zz', '', 'bad key');
queue = [{ contactMessage: { pubKeyPrefix: u8(amy.slice(0, 12)), pathLen: 255, senderTimestamp: base + 12700, text: 'hi from amy', snr: 1 } }];
chat.watch();
await link('compA');
await wait(() => s.hist === 'on');
assert.ok(calls < 45, `${calls} requests`);
assert.deepEqual(dmList(s).map((x) => x.name), ['Bob', 'Amy', 'cccccccc'], 'newest first; an unknown sender shows its key');
assert.deepEqual(texts(chat.key.dm(bob)), ['hi from bob', 'yo bob']);
assert.deepEqual(texts(chat.key.dm(amy)), ['hi from amy'], 'in the queue and in history: shown once');
assert.equal(s.unread.get(chat.key.dm(amy)), 1, 'but still counted as new');
assert.equal(s.unread.has(chat.key.dm(bob)), false, 'history is not new');
const ch = s.convos.get(chat.key.ch(0));
assert.equal(ch.length, 300); assert.equal(ch.at(-1).text, 'm12712'); assert.equal(ch.at(-1).from, 'Al'); assert.equal(ch.at(-1).hops, 2);
assert.ok(ch.every((m, i) => !i || m.at >= ch[i - 1].at), 'in order');
const old = s.convos.get(chat.key.dm(bob)).at(-1);
assert.equal(old.stage, 'past'); assert.match(explain(old).text, /not whether/, 'no delivery claim');

// 3. a message sent now, then a reconnect that reads it back: once, keeping its live status
chat.open(chat.key.dm(bob)); await chat.send('fresh');
const live = s.convos.get(chat.key.dm(bob)).at(-1); live.stage = 'delivered';
rows.push(dm(12713, me, bob, 'fresh', { timestamp: Math.floor(live.t), created_at: live.at }), dm(12714, bob, '', 'while away', { created_at: live.at + 5 }));
chat.disconnect(); calls = 0;
await link('compA'); await wait(() => s.hist === 'on');
assert.deepEqual(texts(chat.key.dm(bob)).slice(-2), ['fresh', 'while away']); assert.equal(live.stage, 'delivered');
assert.ok(calls <= 2, 'only what is new is read again');

// 4. the limit is bytes, and a channel message carries "Me: "
assert.equal(chat.room(), 160);
let n = sent.length;
await chat.send('é'.repeat(81)); assert.equal(sent.length, n, '162 bytes is refused, not cut');
await chat.send('é'.repeat(80)); assert.equal(sent.length, n + 1);
chat.open(chat.key.ch(0)); assert.equal(chat.room(), 156);
await chat.send('x'.repeat(157)); assert.equal(sent.length, n + 1);
await chat.send('x'.repeat(156)); assert.equal(sent.at(-1).length, 156);

// 5. another companion has its own conversations; coming back finds the first one's
await link('compB'); await wait(() => s.hist === 'on');
assert.equal(dmList(s).length, 0); assert.equal(texts(chat.key.ch(0)).length, 0); assert.equal(s.active, chat.key.ch(0));
// switched away while a page is on its way: it is not filed under the new companion
let release; gate = new Promise((r) => { release = r; });
rows.push(dm(12715, bob, '', 'late page'));
await link('compA'); await link('compB'); release(); gate = null;
await new Promise((r) => setTimeout(r, 50));
assert.equal(dmList(s).length, 0, 'compB stays clean');

// released and connected again while a page is still on its way: the new link loads the rest
gate = new Promise((r) => { release = r; }); rows.push(dm(12716, bob, '', 'after a quick reconnect'));
await link('compA'); await link('compA'); release(); gate = null;
await wait(() => s.hist === 'on');
assert.equal(texts(chat.key.dm(bob)).filter((t) => t === 'after a quick reconnect').length, 1);

// 6. no history on this openHop: chat still works
status = 404;
await link('compA'); await wait(() => s.hist === 'off');
assert.equal(s.status, 'online'); assert.ok(texts(chat.key.dm(bob)).includes('hi from bob'));
// 7. the team channel takes a slot another channel used before: that channel's old messages aren't shown as the team's
status = 200;
const slots = [{ channelIdx: 0, name: 'Public' }, { channelIdx: 1, name: '' }], teamKey16 = new Uint8Array(16).fill(7);
Conn.prototype.getChannels = async () => slots.map((x) => ({ ...x }));
Conn.prototype.setChannel = async (i, name, secret) => { slots[i] = { channelIdx: i, name, secret }; };
rows.push(row(12720, { channel_idx: 1, text: 'Zed: old channel talk' }));
chat.disconnect(); await link('compA'); await wait(() => s.hist === 'on');
assert.equal(await chat.teamChannel('Ops', teamKey16, { add: true }), 1);
assert.deepEqual(texts(chat.key.ch(1)), []);
rows.push(row(12721, { channel_idx: 1, text: 'Zed: also old' }), row(12722, { channel_idx: 1, text: 'Al: ^R 8', created_at: Date.now() / 1000 + 5 }));
chat.disconnect(); await link('compA'); await wait(() => s.hist === 'on');
assert.deepEqual(texts(chat.key.ch(1)), ['^R 8'], 'only what came after the team took the slot');
assert.equal(await chat.dropTeamChannel('Ops', teamKey16), true);
assert.deepEqual(texts(chat.key.ch(1)), [], "and the team's messages don't stay for the next channel");
console.log('chat direct tests passed');
process.exit(0);
