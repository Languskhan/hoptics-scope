// A timed-out advert can't interfere with later commands (review of 0.8.7, point 2).
// The reviewer's steps: send a Flood advert and hold the companion's answer past the timeout,
// submit a channel message while the advert is still pending, let the advert's OK arrive late,
// then have the companion reject the channel message. The message must never show as Queued.
// Run: node tests/test_chat_advert_timeout.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

const sockets = [], sent = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
  send(b) { if (this.readyState !== 1) throw new Error('closed socket'); sent.push([...b.slice(3)]); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.onclose?.({ code: 1000, reason: '' }); }
}
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };
const store = { config: {} };
const json = (o) => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => o });
globalThis.fetch = async (path, opts = {}) => {
  if (opts.method === 'POST') { store.config = structuredClone(JSON.parse(opts.body).config); return json({ success: true, data: {} }); }
  return json({ success: true, data: { config: structuredClone(store.config) } });
};
// The advert timeout is 30 s; run it in 40 ms so the test is quick. Nothing else uses 30000.
const realST = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => realST(fn, ms === 30000 ? 40 : ms, ...a);

const { chat, explain } = await import('../frontend/src/chat.js');
const s = chat.s;
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
Conn.prototype.getSelfInfo = async () => ({ name: 'Me' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }];
Conn.prototype.getContacts = async () => [];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});

const tick = (ms = 10) => new Promise((r) => realST(r, ms));
const reply = (ws, code) => ws.onmessage({ data: Uint8Array.from([0x3e, code === 0 ? 1 : 2, 0, code, ...(code ? [3] : [])]).buffer });
async function link(name) {
  chat.connect(name); const ws = sockets.at(-1); ws.onopen();
  for (let i = 0; i < 50 && s.status !== 'online'; i++) await tick();
  assert.equal(s.status, 'online'); sent.length = 0; return ws;
}
const last = () => s.convos.get('c:0').at(-1);

// 1. Flood advert goes out; the companion holds its answer
let ws = await link('compA');
const adv = chat.advert('flood'); await tick();
assert.deepEqual(sent, [[7, 1]]);

// 2. a channel message is submitted while the advert is pending: it waits, nothing is sent
const msg = chat.send('hello mesh'); await tick();
assert.equal(sent.length, 1, 'the message waits behind the advert');
assert.equal(last().stage, 'sending');

// 3. the advert times out: the link is closed and the waiting message is not sent on it
const r = await adv;
assert.equal(r.ok, false); assert.match(r.text, /closed the link/);
const m = await msg;
assert.equal(m.stage, 'failed', 'the waiting message is refused, not sent on an uncertain link');
assert.equal(explain(m).title, 'Not sent');
assert.match(m.err, /link .* changed/);
assert.equal(s.status, 'error', 'the user is asked to connect again');
assert.match(s.error, /Connect again/);
assert.equal(ws.readyState, 3, 'the companion link was closed');
assert.equal(sent.length, 1, 'nothing but the advert reached the companion');

// 4. the advert's late OK, then a rejection: neither can change anything
reply(ws, 0); reply(ws, 1); await tick();
assert.equal(m.stage, 'failed', 'the late advert OK is never taken as a chat acknowledgment');
assert.notEqual(explain(m).title, 'Queued');

// 5. sending before reconnecting does nothing
assert.equal(await chat.send('too soon'), undefined);
assert.equal(sent.length, 1);

// 6. after reconnecting, chat acknowledgments line up again: a rejection shows Not sent, an OK shows Queued
ws = await link('compA');
const a = chat.send('one'); await tick(); assert.deepEqual(sent.map((x) => x[0]), [3]);
reply(ws, 1); assert.equal((await a).stage, 'failed'); assert.equal(explain(last()).title, 'Not sent');
const b = chat.send('two'); await tick();
reply(ws, 0); assert.equal((await b).stage, 'sent'); assert.equal(explain(last()).title, 'Queued');

// 7. the advert that timed out still holds the Flood cooldown (it may have gone out)
const again = await chat.advert('zero');
assert.equal(again.ok, false); assert.match(again.text, /again in \d+ s/);
assert.equal(sent.length, 2);

console.log('chat advert timeout tests passed');
process.exit(0);
