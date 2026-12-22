// Chasqui send limits are plugin-wide, like the advert cooldown: the recent send times live in Scope's openHop
// settings (chasqui_air), so a refreshed page, a second tab, another browser or a new session can't skip them.
// Checks the 3 s gap between team lines, 10 a minute, one roll call a minute and one position share per 20 s,
// across pages; two pages pressing at once; and that nothing is sent when the shared record can't be checked.
// Run: node tests/test_chq_air.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

const sockets = [], sent = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
  send(b) { sent.push([...b.slice(3)]); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: '' }); }
}
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible', hidden: false };
globalThis.addEventListener = () => {};
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
// one browser's localStorage; another browser gets its own
const browser = () => { const m = new Map([['pymc_jwt_token', 'a.b.c']]); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = browser();

const KEY = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 255);
const hex = (u) => [...u].map((x) => x.toString(16).padStart(2, '0')).join('');
// openHop's plugin settings, kept on the "repeater": shared by every page and browser below
const store = { config: { chasqui: { team: 'SMF Ops', key: hex(KEY), created: true, labels: [], roll_seq: 0, roll_t: 0, my_st: 0 } } };
let offline = false;
const json = (o) => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => o });
globalThis.fetch = async (path, opts = {}) => {
  if (offline) throw new Error('Failed to fetch');
  if (!/^\/api\/plugins\/settings/.test(path)) return json({ success: true, data: {} });
  if (opts.method === 'POST') { const b = JSON.parse(opts.body); assert.equal(b.restart, false); store.config = structuredClone(b.config); return json({ success: true, data: {} }); }
  return json({ success: true, data: { config: structuredClone(store.config) } });
};
const held = new Map();
globalThis.navigator.locks = { request: (name, fn) => { const run = (held.get(name) || Promise.resolve()).then(() => fn()); held.set(name, run.catch(() => {})); return run; } };

const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
Conn.prototype.getSelfInfo = async () => ({ name: 'Post' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public', secret: [] }, { channelIdx: 1, name: 'SMF Ops', secret: [...KEY] }];
Conn.prototype.getContacts = async () => [];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});

const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const lines = () => sent.filter((b) => b[0] === 3).length;            // channel text sends handed to the companion
let ws = null;
// answer every channel send with OK, as the companion would
const answer = async () => { for (let i = 0; i < 40; i++) { await tick(5); if (ws) ws.onmessage({ data: Uint8Array.from([0x3e, 1, 0, 0]).buffer }); } };

// A page: its own chat and Chasqui modules (a refresh, another tab or another browser)
let pages = 0;
async function page() {
  const n = ++pages;
  const { chat } = await import(`../frontend/src/chat.js?p=${n}`);
  const { chq } = await import(`../frontend/src/chasqui.js?p=${n}`);
  return { chat, chq };
}
// chasqui.js imports './chat.js' itself, so every page shares that one chat module; link it once
const { chat } = await import('../frontend/src/chat.js');
async function ready(chq) {
  await chq.load();
  for (let i = 0; i < 50 && chq.s.chan < 0; i++) { await chq.findChan(); await tick(); }
  assert.equal(chq.s.chan, 1, 'the team channel is found on the companion');
}
const say = async (chq, f) => { const p = f(chq); answer(); return p; };

chat.connect('compA'); ws = sockets.at(-1); ws.onopen();
for (let i = 0; i < 50 && chat.s.status !== 'online'; i++) await tick();
assert.equal(chat.s.status, 'online');

// 1. one page: a line goes out; another inside 3 s doesn't
let A = (await page()).chq; await ready(A);
sent.length = 0;
assert.equal((await say(A, (q) => q.chat('first'))).ok, true); assert.equal(lines(), 1);
let r = await say(A, (q) => q.chat('too soon'));
assert.equal(r.ok, false); assert.match(r.text, /Slow down/); assert.equal(lines(), 1);

// 2. a refresh (same browser, new page) can't skip the 3 s gap
let B = (await page()).chq; await ready(B);
r = await say(B, (q) => q.chat('after refresh')); assert.equal(r.ok, false); assert.match(r.text, /Slow down/); assert.equal(lines(), 1);

// 3. nor can another browser with empty storage: the gap is in openHop's settings
globalThis.localStorage = browser();
let C = (await page()).chq; await ready(C);
r = await say(C, (q) => q.chat('other browser')); assert.equal(r.ok, false); assert.match(r.text, /Slow down/); assert.equal(lines(), 1);
skew += 3100;
assert.equal((await say(C, (q) => q.chat('ok now'))).ok, true); assert.equal(lines(), 2);

// 4. ten a minute across every page: alternate pages and browsers, 3.1 s apart
const both = [A, B, C];
for (let i = 0; lines() < 10 && i < 20; i++) { skew += 3100; await say(both[i % 3], (q) => q.chat(`line ${i}`)); }
assert.equal(lines(), 10);
skew += 3100;
for (const q of both) { r = await say(q, (x) => x.chat('eleventh')); assert.equal(r.ok, false); assert.match(r.text, /Slow down/); }
assert.equal(lines(), 10, 'never more than 10 team lines in a minute from the whole plugin');
skew += 60000;

// 5. one roll call a minute, plugin-wide (the button names follow it; there are none here)
sent.length = 0;
assert.equal((await say(A, (q) => q.roll())).ok, true); assert.equal(lines(), 1);
skew += 3100;
globalThis.localStorage = browser();
let D = (await page()).chq; await ready(D);
r = await say(D, (q) => q.roll()); assert.equal(r.ok, false); assert.match(r.text, /One roll call a minute/); assert.equal(lines(), 1);
assert.equal((await say(D, (q) => q.chat('a line is fine'))).ok, true, 'other lines only wait the 3 s gap'); assert.equal(lines(), 2);
skew += 60000;
assert.equal((await say(D, (q) => q.roll())).ok, true); assert.equal(lines(), 3);

// 6. one position share per 20 s, plugin-wide
skew += 60000; sent.length = 0;
for (const q of [A, D]) q.setHome(38.7, -121.2);
assert.equal((await say(A, (q) => q.sharePos())).ok, true);
skew += 3100;
r = await say(D, (q) => q.sharePos()); assert.equal(r.ok, false); assert.match(r.text, /Position sent/);
skew += 20000;
assert.equal((await say(D, (q) => q.sharePos())).ok, true); assert.equal(lines(), 2);

// 7. two pages pressing at the same moment: one line
skew += 60000; sent.length = 0;
const [x, y] = await Promise.all([say(A, (q) => q.chat('race A')), say(B, (q) => q.chat('race B'))]);
assert.equal([x, y].filter((v) => v.ok).length, 1); assert.equal(lines(), 1);

// 8. a clock a little fast in another browser still counts (as now); one an hour ahead can't hold the team off
skew += 60000; sent.length = 0;
store.config.chasqui_air = { id: 'fast', times: [Date.now() + 30000], roll: Date.now() + 30000, pos: 0 };
r = await say(C, (q) => q.roll()); assert.equal(r.ok, false); assert.match(r.text, /One roll call a minute/);
skew += 90001;
store.config.chasqui_air = { id: 'wrong', times: Array(10).fill(Date.now() + 3600e3), roll: Date.now() + 3600e3, pos: 0 };
assert.equal((await say(C, (q) => q.roll())).ok, true); assert.equal(lines(), 1);

// 9. openHop's settings can't be reached: nothing is sent, and the page says why
skew += 60000; offline = true; sent.length = 0;
r = await say(A, (q) => q.chat('offline')); assert.equal(r.ok, false); assert.match(r.text, /couldn't check/); assert.equal(lines(), 0);
offline = false;
assert.equal((await say(A, (q) => q.chat('back'))).ok, true, 'a refused claim leaves no phantom send behind'); assert.equal(lines(), 1);

console.log('chasqui plugin-wide limits: ok');
process.exit(0);
