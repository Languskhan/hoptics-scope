// Messages, drafts and incoming traffic stay with the companion and conversation they belong to.
// Uses the bundled MeshCore connection with simulated WebSocket frames, and the real chat page on a
// small stand-in for the browser's page. Nothing is transmitted.
// Run: node tests/test_chat_isolation.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

// ---------- stand-in for the page ----------
class Node {
  constructor(tag = '') { this.tag = tag; this.kids = []; this.attrs = {}; this.on = {}; this.style = {}; this.parentElement = null; this._t = ''; this.value = ''; this.hidden = false; this.scrollTop = this.scrollHeight = this.clientHeight = 0; }
  get firstChild() { return this.kids[0] || null; }
  get children() { return this.kids; }
  removeChild(k) { this.kids.splice(this.kids.indexOf(k), 1); k.parentElement = null; }
  append(...l) { for (const k of l) { if (!(k instanceof Node)) { if (k !== '') this.append(text(k)); continue; } k.parentElement?.removeChild(k); k.parentElement = this; this.kids.push(k); } }
  get textContent() { return this._t + this.kids.map((k) => k.textContent).join(''); }
  set textContent(v) { this.kids = []; this._t = String(v); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'value') this.value = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(e, f) { (this.on[e] ||= []).push(f); }
  fire(e, o = {}) { for (const f of this.on[e] || []) f({ target: this, preventDefault() {}, stopImmediatePropagation() {}, ...o }); }
  get classList() { const el = this, get = () => (el.attrs.class || '').split(' '); return { contains: (c) => get().includes(c), toggle: (c, on) => { el.attrs.class = get().filter((x) => x && x !== c).concat(on ? c : []).join(' '); }, add(c) { this.toggle(c, true); } }; }
  contains(o) { return o === this || this.kids.some((k) => k.contains(o)); }
  all(f) { return this.kids.flatMap((k) => [...(f(k) ? [k] : []), ...k.all(f)]); }
  cls(c) { return this.all((x) => (x.attrs.class || '').split(' ').includes(c)); }
  focus() {} blur() {} setSelectionRange() {} scrollIntoView() {}
}
const text = (v) => { const n = new Node('#text'); n._t = String(v); return n; };
globalThis.Node = Node;
globalThis.window = {};
globalThis.document = { visibilityState: 'visible', createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t), createTextNode: text, addEventListener() {} };
let frames = [];
globalThis.requestAnimationFrame = (f) => frames.push(f); globalThis.cancelAnimationFrame = () => {};
const paint = () => { const l = frames; frames = []; l.forEach((f) => f()); };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };

// ---------- two simulated companions, down to the frames ----------
const bob = 'aa'.repeat(32), base = 1798000000;
const enc = new TextEncoder(), bytes = (x) => [...Buffer.from(x, 'hex')], u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const cstr = (t, n) => { const b = [...enc.encode(t)]; return [...b, ...Array(n - b.length).fill(0)]; };
const comps = {
  compA: { key: 'e1'.repeat(32), channels: ['Private'], history: [] },
  compB: { key: 'e2'.repeat(32), channels: ['Public'], history: [] },
};
const sockets = [];
class FakeWS {
  constructor(url) { this.name = new URL(url).searchParams.get('companion_name'); this.readyState = 1; this.got = []; this.queue = []; this.hold = new Set(); sockets.push(this); }
  close() { this.readyState = 3; }                       // the browser may still deliver what was on its way
  push(...b) { this.onmessage({ data: Uint8Array.from([0x3e, b.length & 255, b.length >> 8, ...b]).buffer }); }
  chan(from, t, o = 0) { return [8, 0, 1, 0, ...u32(base + o), ...enc.encode(`${from}: ${t}`)]; }
  answer(cmd) { return this.got.filter((f) => f[0] === cmd).length; }
  send(out) {
    const f = [...new Uint8Array(out)].slice(3), me = comps[this.name]; this.got.push(f);
    if (this.hold.has(f[0])) return;
    if (f[0] === 22) this.push(13, 8, ...Array(6).fill(0), ...cstr('10 Dec 2026', 12), ...enc.encode('Test'));
    else if (f[0] === 1) this.push(5, 1, 20, 20, ...bytes(me.key), ...u32(0), ...u32(0), 0, 0, 0, 0, ...u32(910525), ...u32(62500), 7, 5, ...enc.encode(`Me-${this.name}`));
    else if (f[0] === 31) { const n = me.channels[f[1]]; if (n) this.push(18, f[1], ...cstr(n, 32), ...Array(16).fill(1)); else this.push(1); }
    else if (f[0] === 4) { this.push(2, ...u32(1)); this.push(3, ...bytes(bob), 1, 0, 0, ...Array(64).fill(0), ...cstr('Bob', 32), ...u32(base), ...u32(0), ...u32(0), ...u32(base)); this.push(4, ...u32(base)); }
    else if (f[0] === 10) this.push(...(this.queue.shift() || [10]));
    else if (f[0] === 3) this.push(0);
    else if (f[0] === 2) this.push(6, 0, ...u32(7), ...u32(1000));
  }
}
globalThis.WebSocket = FakeWS;
globalThis.fetch = async (url) => {
  const u = new URL(url, 'http://pi'), q = u.searchParams;
  const data = u.pathname === '/api/companion/messages' ? comps[q.get('companion_name')].history.filter((x) => x.id > Number(q.get('since'))).slice(0, Number(q.get('limit'))) : [];
  return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ success: true, data }) };
};

const { chat, chatView } = await import('../frontend/src/chat.js');
const s = chat.s, pub = chat.key.ch(0), dmBob = chat.key.dm(bob);
const tick = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const until = async (f, why) => { for (let i = 0; i < 300 && !f(); i++) await tick(10); assert.ok(f(), why); };
const start = (name, hold = []) => { chat.connect(name); const w = sockets.at(-1); w.hold = new Set(hold); w.onopen(); return w; };
const link = async (name, hold) => { const w = start(name, hold); await until(() => s.status === 'online' && s.name === name, `${name} online`); await until(() => w.answer(10) > 0, `${name}: asked for waiting messages`); if (!w.hold.has(10)) await until(() => s.hist === 'on', 'history'); return w; };
const said = (k = pub) => (s.convos.get(k) || []).map((m) => `${m.from}: ${m.text}`);
const texts = (w) => w.got.filter((f) => f[0] === 3 || f[0] === 2).map((f) => (f[0] === 3 ? `ch${f[2]}:` : 'dm:') + Buffer.from(f.slice(f[0] === 3 ? 7 : 13)).toString());

const root = new Node('div');
chatView(root, { drawer() {} });
const box = () => root.cls('composer-in')[0], sendBtn = () => root.all((x) => x.attrs['aria-label'] === 'Send')[0];
const type = (t) => { box().value = t; box().fire('input'); };

// 1. Drafts. Channel 0 is Private on compA and Public on compB.
let a = await link('compA'); paint();
type('for the private channel');
chat.open(dmBob); paint();
assert.equal(box().value, '', 'another conversation starts empty');
type('for bob on compA');
chat.disconnect(); paint();
let b = await link('compB'); paint();
assert.equal(s.active, pub);
assert.equal(box().value, '', "compA's private draft must not show up in compB's Public channel");
sendBtn().fire('click'); await tick();
assert.deepEqual(texts(b), [], 'and Send hands nothing over');
type('for public'); chat.open(dmBob); paint();
assert.equal(box().value, '', 'the same contact on another companion has its own draft too');
chat.disconnect(); paint();
// released straight from the channel, without visiting another conversation first
a = await link('compA'); paint();
assert.equal(box().value, 'for the private channel', "compA's draft is still there on compA");
chat.disconnect(); paint();
b = await link('compB'); paint();
assert.equal(box().value, 'for public');
type('');

// 2. A link that drops while a message request is unanswered doesn't hold up the next one.
for (const next of ['compB', 'compA']) {
  const dead = await link('compB', [10]);
  dead.readyState = 3; dead.onclose({ code: 1006, reason: '' }); await tick();
  const w = await link(next);
  assert.equal(w.answer(10), 1, `${next} asked for its waiting messages`);
  w.queue.push(w.chan('Al', `new on ${next}`)); w.push(0x83); await tick();
  assert.ok(said().includes(`Al: new on ${next}`), 'a message-waiting notice is acted on');
  // the dead link's answer turns up late
  const before = [said().length, w.answer(10), dead.answer(10)];
  dead.push(...dead.chan('Zed', 'late from the old link')); dead.push(0x83); await tick();
  assert.deepEqual([said().length, w.answer(10), dead.answer(10)], before, 'a replaced link delivers nothing and asks for nothing');
}
assert.equal(s.name, 'compA'); assert.ok(!said().some((x) => /late/.test(x)));
chat.disconnect(); await link('compB'); assert.ok(!said().some((x) => /late/.test(x)));
// replaced while still starting up: its late answers don't touch the new companion
const slow = start('compA', [31]); await tick();
b = await link('compB');
slow.hold.clear(); slow.push(18, 0, ...cstr('Private', 32), ...Array(16).fill(1)); await tick(60);
assert.deepEqual(s.channels.map((c) => c.name), ['Public']); assert.equal(s.self.name, 'Me-compB'); assert.equal(s.status, 'online');
assert.equal(slow.answer(10), 0);

// 3. Two people say the same thing in the same second. History and live can arrive in either order.
const past = (id, from, t, o) => ({ id, sender_key: '', recipient_key: '', txt_type: 0, timestamp: base + o, text: `${from}: ${t}`, is_channel: true, channel_idx: 0, path_len: 1, snr: 5, channel_data_type: 0, created_at: base + o + 1 });
const last2 = () => said().filter((x) => /: (OK|Yes)$/.test(x)).sort();
b.queue.push(b.chan('Bob', 'OK', 50)); b.push(0x83); await tick();           // live first, then history
comps.compB.history.push(past(1, 'Alice', 'OK', 50), past(2, 'Bob', 'OK', 50));
b = await link('compB');
assert.deepEqual(last2(), ['Alice: OK', 'Bob: OK']);
comps.compB.history.push(past(3, 'Alice', 'Yes', 60), past(4, 'Bob', 'Yes', 60));   // history first, then live
b = await link('compB');
b.queue.push(b.chan('Cy', 'Yes', 60), b.chan('Bob', 'Yes', 60)); b.push(0x83); await tick();
assert.deepEqual(last2(), ['Alice: OK', 'Alice: Yes', 'Bob: OK', 'Bob: Yes', 'Cy: Yes'], 'each person once, nobody lost');

// 4. Pick another conversation and press Send before the page has caught up.
paint(); chat.open(pub); paint();
type('meant for the channel');
chat.open(dmBob);
sendBtn().fire('click'); box().fire('keydown', { key: 'Enter' }); await tick();
assert.deepEqual(texts(b), [], 'sent to nobody');
assert.equal(said(dmBob).length, 0);
paint();
assert.equal(box().value, '', "Bob's box is empty");
type('hi bob'); sendBtn().fire('click'); await tick();
assert.deepEqual(texts(b), ['dm:hi bob'], 'once the page shows Bob, Send goes to Bob');
chat.open(pub); paint();
assert.equal(box().value, 'meant for the channel', 'the text was kept where it was written');
box().fire('keydown', { key: 'Enter' }); await tick();
assert.deepEqual(texts(b), ['dm:hi bob', 'ch0:meant for the channel']); assert.equal(box().value, '');
// the same while the link is going away: the text is kept, not lost
type('still here'); chat.disconnect(); sendBtn().fire('click'); paint();
b = await link('compB'); paint();
assert.equal(box().value, 'still here'); assert.deepEqual(texts(b), []);
console.log('chat isolation tests passed');
process.exit(0);
