// Adverts: the right command bytes go out, one at a time, with a cooldown, and the real answer is shown.
// The cooldown is plugin-wide: it lives in Scope's openHop settings, so a refreshed page, a second tab
// or a new session sees it too (review of 0.8.7, point 1).
// Run: node tests/test_chat_advert.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

const sockets = [], sent = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
  send(b) { sent.push([...b.slice(3)]); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000, reason: '' }); }
}
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };

// openHop's plugin settings endpoint, kept on the "repeater": shared by every page below
const store = { config: { lat: 1 } };
let offline = false;
const json = (o) => ({ status: 200, ok: true, headers: { get: () => 'application/json' }, json: async () => o });
globalThis.fetch = async (path, opts = {}) => {
  if (offline) throw new Error('Failed to fetch');
  assert.match(path, /^\/api\/plugins\/settings/);
  if (opts.method === 'POST') {
    const b = JSON.parse(opts.body);
    assert.equal(b.restart, false, 'an advert never restarts the service');
    store.config = structuredClone(b.config);
    return json({ success: true, data: {} });
  }
  return json({ success: true, data: { config: structuredClone(store.config) } });
};
// Web Locks, as a browser has them: one holder at a time per name
const held = new Map();
globalThis.navigator.locks = { request: (name, fn) => { const run = (held.get(name) || Promise.resolve()).then(() => fn()); held.set(name, run.catch(() => {})); return run; } };

const { chat } = await import('../frontend/src/chat.js');
const s = chat.s;

const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
Conn.prototype.getSelfInfo = async () => ({ name: 'Me' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }];
Conn.prototype.getContacts = async () => [];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});

const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const reply = (ws, code) => ws.onmessage({ data: Uint8Array.from([0x3e, code === 0 ? 1 : 2, 0, code, ...(code ? [3] : [])]).buffer });
async function link(name, c = chat) {
  c.connect(name); const ws = sockets.at(-1); ws.onopen();
  for (let i = 0; i < 50 && c.s.status !== 'online'; i++) await tick();
  assert.equal(c.s.status, 'online'); sent.length = 0; return ws;
}
// A page loaded afresh (refresh, another tab, a new session): its own copy of the chat module
let pages = 0;
const freshPage = async () => (await import(`../frontend/src/chat.js?page=${++pages}`)).chat;

// 1. nothing without a link, and no unknown kinds
assert.equal((await chat.advert('flood')).ok, false);
let ws = await link('compA');
assert.equal((await chat.advert('bogus')).ok, false); assert.equal(sent.length, 0);

// 2. zero-hop is [7,0]; a double tap sends once; a message waits for the advert's answer
let p = chat.advert('zero'); await tick();
assert.deepEqual(sent, [[7, 0]]);
assert.match((await chat.advert('zero')).text, /already/);
const msg = chat.send('hi'); await tick();
assert.equal(sent.length, 1, 'message held until the advert is answered');
reply(ws, 0); assert.equal((await p).ok, true); await tick();
assert.equal(sent.length, 2); assert.equal(sent[1][0], 3);
assert.equal(s.convos.get('c:0').at(-1).stage, 'sending', "the advert's OK is not taken as the message's");
skew += 11000;
assert.match((await chat.advert('zero')).text, /message is still/);
reply(ws, 0); assert.equal((await msg).stage, 'sent');

// 3. flood is [7,1]; a refusal is reported and does not start the cooldown
sent.length = 0;
p = chat.advert('flood'); await tick(); assert.deepEqual(sent, [[7, 1]]);
reply(ws, 1); let r = await p; assert.equal(r.ok, false); assert.match(r.text, /No TX/);
p = chat.advert('flood'); await tick(); reply(ws, 0); assert.equal((await p).ok, true);
r = await chat.advert('zero'); assert.equal(r.ok, false); assert.match(r.text, /again in (59|60) s/);
assert.equal(sent.length, 2, 'cooldown sends nothing');
await tick();
assert.equal(store.config.advert_claim?.kind, 'flood', 'the cooldown is saved in the plugin settings');
assert.equal(store.config.lat, 1, 'other settings are kept');

// 4. the cooldown survives a refresh, a second tab and a new session, on any companion
for (const comp of ['compA', 'compB']) {
  const page = await freshPage();
  await link(comp, page);
  r = await page.advert('flood'); assert.equal(r.ok, false, `refreshed page on ${comp} is held`); assert.match(r.text, /again in \d+ s/);
  r = await page.advert('zero'); assert.equal(r.ok, false, 'zero-hop is held too');
  assert.equal(sent.length, 0, 'nothing reaches the companion during the cooldown');
  page.disconnect();
}
// The reviewer's case: two Flood adverts 3.6 s apart across a refresh. Now the second is refused.
skew += 61000; ws = await link('compA');
p = chat.advert('flood'); await tick(); reply(ws, 0); assert.equal((await p).ok, true); await tick();
skew += 3626;
let page = await freshPage(); await link('compA', page);
r = await page.advert('flood'); assert.equal(r.ok, false); assert.match(r.text, /again in (56|57) s/);
assert.equal(sent.length, 0);
// two tabs pressing at once: one advert goes out
skew += 61000;
const tabA = await freshPage(), tabB = await freshPage();
const wsA = await link('compA', tabA); const wsB = await link('compB', tabB);
const both = [tabA.advert('flood'), tabB.advert('flood')];
await tick(50);
assert.equal(sent.length, 1, 'only one tab got the slot');
reply(wsA, 0); reply(wsB, 0);
const res = await Promise.all(both);
assert.equal(res.filter((x) => x.ok).length, 1);
assert.match(res.find((x) => !x.ok).text, /again in \d+ s/);
tabA.disconnect(); tabB.disconnect();
// the same on a plain-http dashboard, where browsers offer no Web Locks: localStorage holds the other tab
const locks = globalThis.navigator.locks; delete globalThis.navigator.locks;
const local = new Map([['pymc_jwt_token', 'a.b.c']]);
globalThis.localStorage = { getItem: (k) => (local.has(k) ? local.get(k) : null), setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) };
skew += 61000;
const tabC = await freshPage(), tabD = await freshPage();
const wsC = await link('compA', tabC); const wsD = await link('compB', tabD);
const pair = [tabC.advert('flood'), tabD.advert('flood')];
await tick(50);
assert.equal(sent.length, 1, 'only one http tab got the slot');
reply(wsC, 0); reply(wsD, 0);
const res2 = await Promise.all(pair);
assert.equal(res2.filter((x) => x.ok).length, 1);
assert.match(res2.find((x) => !x.ok).text, /again in \d+ s/);
tabC.disconnect(); tabD.disconnect();
globalThis.navigator.locks = locks;

// 5. if the shared cooldown can't be checked, nothing is sent
skew += 61000; page = await freshPage(); ws = await link('compA', page);
offline = true;
r = await page.advert('zero'); assert.equal(r.ok, false); assert.match(r.text, /couldn't check/);
assert.equal(sent.length, 0, 'fails closed');
offline = false;
p = page.advert('zero'); await tick(); reply(ws, 0); assert.equal((await p).ok, true);
page.disconnect();

// 6. link lost mid-advert: reported, and the next link is not blocked
skew += 61000; ws = await link('compA');
p = chat.advert('flood'); await tick(); ws.close();
r = await p; assert.equal(r.ok, false); assert.match(r.text, /closed/);
skew += 61000; ws = await link('compB');
p = chat.advert('zero'); await tick(); reply(ws, 0); assert.equal((await p).ok, true);

// 7. Reach's test advert and trace share the same cooldown, with the Advert panel and with other tabs
skew += 61000; await tick(); let went = 0;
const go = async () => { went++; return 'answer'; };
r = await chat.onAir('flood', go); assert.deepEqual([r.ok, r.value, went], [true, 'answer', 1]); await tick();
r = await chat.onAir('flood', go); assert.equal(r.sent, false, 'stop and send again straight away is held'); assert.match(r.text, /again in \d+ s/);
page = await freshPage(); ws = await link('compA', page);
assert.equal((await page.onAir('flood', go)).sent, false, 'so is another page');
assert.equal((await page.onAir('trace', go)).sent, false, 'and a trace');
assert.equal((await page.advert('zero')).ok, false, 'and the Advert panel');
assert.equal(went, 1); assert.equal(sent.length, 0);
skew += 61000;                                   // a trace holds the others while it is out, then for 10 s
let back; p = page.onAir('trace', () => { went++; return new Promise((res) => { back = res; }); }, { busy: 30 }); await tick();
assert.equal(went, 2); skew += 20000;
assert.equal((await chat.onAir('trace', go)).sent, false, 'one trace at a time');
back(1); assert.equal((await p).ok, true); await tick(); skew += 11000;
const two = await Promise.all([chat.onAir('trace', go), page.onAir('trace', go)]);
assert.equal(two.filter((x) => x.ok).length, 1); assert.equal(went, 3, 'two tabs at once: one goes out');
await tick(); skew += 61000;
r = await chat.onAir('flood', go, { still: () => false }); assert.equal(r.sent, false); assert.equal(went, 3, 'stopped in time: nothing goes out');
await tick();
r = await chat.onAir('flood', async () => { went++; throw new Error('timeout'); }); assert.deepEqual([r.ok, r.sent], [false, true], 'may have gone out, and waits as if it did'); await tick();
assert.equal((await chat.onAir('flood', go)).sent, false);
skew += 61000; offline = true;
r = await chat.onAir('flood', go); assert.equal(r.sent, false); assert.match(r.text, /couldn't check/); assert.equal(went, 4);

console.log('chat advert tests passed');
process.exit(0);
