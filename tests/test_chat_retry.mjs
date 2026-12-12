// R2 regression: a MeshCore retry must go to the message's original recipient on the
// original companion link, whatever conversation or companion is picked meanwhile.
// Run: node tests/test_chat_retry.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';

const sockets = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 1; sockets.push(this); }
  send() {}
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: (k) => (k === 'pymc_jwt_token' ? 'a.b.c' : null), setItem() {}, removeItem() {} };

const { chat } = await import('../frontend/src/chat.js');
const s = chat.s;

// Stand in for the companion link with a recorder instead of a real radio.
function fakeLink(log, resetDelay = 0) {
  return {
    async sendChannelTextMessage(idx, text) { log.push(['ch', idx, text]); },
    async sendTextMessage(pk, text) { log.push(['dm', Buffer.from(pk).toString('hex'), text]); return { expectedAckCrc: 1, result: 1, estTimeout: 1000 }; },
    async resetPath() { await new Promise((r) => setTimeout(r, resetDelay)); },
    async close() {},
  };
}
const pk = 'aa'.repeat(32);

const log = [];
// The chat module keeps its link private: patch the radio calls on meshcore.js's Connection
// prototype (WsFrameConnection inherits them) so they record instead of transmitting.
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
const fake = fakeLink(log, 300);
for (const k of ['sendChannelTextMessage', 'sendTextMessage', 'resetPath']) Conn.prototype[k] = fake[k];
Conn.prototype.getSelfInfo = async () => ({ name: 'Me' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }, { channelIdx: 3, name: 'Three' }];
Conn.prototype.getContacts = async () => [{ publicKey: Uint8Array.from(Buffer.from(pk, 'hex')), advName: 'Bob', type: 1, outPathLen: 2, lastAdvert: 1 }];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});
chat.connect('compA');
const ws = sockets.at(-1);
assert.ok(ws, 'connect opened a link');
ws.onopen();
for (let i = 0; i < 20 && s.status !== 'online'; i++) await new Promise((r) => setTimeout(r, 10));
assert.equal(s.status, 'online');

// 1. send a DM to Bob
chat.open(chat.key.dm(pk));
await chat.send('hello bob');
const first = s.convos.get(chat.key.dm(pk)).at(-1);
assert.deepEqual(log.at(-1), ['dm', pk, 'hello bob']);
first.stage = 'unconfirmed';

// 2. Retry as flood; while the route reset is slow, switch to channel 3
const p = chat.retry(first, true);
chat.open(chat.key.ch(3));
await p;
assert.deepEqual(log.at(-1), ['dm', pk, 'hello bob'], 'retry went to Bob, not channel 3');
assert.equal(log.filter((x) => x[0] === 'ch').length, 0, 'nothing handed to any channel');
const again = s.convos.get(chat.key.dm(pk)).at(-1);
assert.ok(again !== first && again.kind === 'dm' && again.target === pk, 'retry shows in the DM thread');
assert.ok(!(s.convos.get(chat.key.ch(3)) || []).length, 'channel 3 thread untouched');

// 3. A double tap during a retry sends once
const n = log.length;
await Promise.all([chat.retry(first, true), chat.retry(first, true)]);
assert.equal(log.length, n + 1, 'one send per retry, even on a double tap');

// 4. Companion switched during the slow reset: refused, nothing sent on the new link
const n2 = log.length;
const p2 = chat.retry(first, true);
await new Promise((r) => setTimeout(r, 20));
chat.connect('compB');
const r2 = await p2;
assert.equal(log.length, n2, 'nothing sent after the companion changed');
assert.equal(r2.stage, 'failed');

// 5. Retry while on another companion is refused outright
const r3 = await chat.retry(first, false);
assert.equal(r3, undefined); assert.match(first.err, /compA/);
assert.equal(log.length, n2);

console.log('chat retry tests passed');
process.exit(0);
