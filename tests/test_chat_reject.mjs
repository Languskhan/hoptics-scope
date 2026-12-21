// A message the companion rejects shows Not sent, never stuck on Sending (review of 0.8.7, point 3).
// meshcore.js rejects the send with no error object at all; chat.js used to read e.message from it.
// Run: node tests/test_chat_reject.mjs   (after `npm ci` in frontend/)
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

const { chat, explain } = await import('../frontend/src/chat.js');
const s = chat.s;
const Conn = (await import('../frontend/node_modules/@liamcottle/meshcore.js/src/connection/connection.js')).default;
const pk = 'bb'.repeat(32);
Conn.prototype.getSelfInfo = async () => ({ name: 'Me' });
Conn.prototype.getChannels = async () => [{ channelIdx: 0, name: 'Public' }];
Conn.prototype.getContacts = async () => [{ publicKey: Uint8Array.from(Buffer.from(pk, 'hex')), advName: 'Bob', type: 1, outPathLen: 1, lastAdvert: 1 }];
Conn.prototype.syncNextMessage = async () => null;
Conn.prototype.deviceQuery = async () => ({});

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const err = (ws) => ws.onmessage({ data: Uint8Array.from([0x3e, 2, 0, 1, 3]).buffer });   // ResponseCodes.Err

chat.connect('compA'); const ws = sockets.at(-1); ws.onopen();
for (let i = 0; i < 50 && s.status !== 'online'; i++) await tick();
assert.equal(s.status, 'online');

// 1. channel message rejected (the real meshcore.js code path, which rejects with undefined)
chat.open(chat.key.ch(0));
const a = chat.send('refuse me'); await tick();
assert.equal(sent.at(-1)[0], 3);
err(ws);
const m = await a;
assert.equal(m.stage, 'failed');
assert.equal(explain(m).title, 'Not sent');
assert.match(explain(m).text, /companion refused it/);

// 2. direct message rejected
chat.open(chat.key.dm(pk));
const b = chat.send('refuse me too'); await tick();
assert.equal(sent.at(-1)[0], 2);
err(ws);
const d = await b;
assert.equal(d.stage, 'failed');
assert.equal(explain(d).title, 'Not sent');

// 3. retry of a rejected message is offered and works once the companion accepts
const rr = chat.retry(m, false); await tick();
ws.onmessage({ data: Uint8Array.from([0x3e, 1, 0, 0]).buffer });   // Ok
assert.equal((await rr).stage, 'sent');

console.log('chat reject tests passed');
process.exit(0);
