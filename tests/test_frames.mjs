// Companion frames cut short, empty, or with counts that are too big: each is dropped and counted, nothing is read past
// its end, and neither the frames after it nor a waiting command are held up. Run: node tests/test_frames.mjs
import assert from 'node:assert/strict';

const sockets = [];
class FakeWS { constructor() { this.readyState = 1; sockets.push(this); } send() {} close() { this.readyState = 3; } }
globalThis.WebSocket = FakeWS;
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
console.log = ((log) => (...a) => (String(a[0]).startsWith('unhandled frame') ? null : log(...a)))(console.log);
const warned = []; console.warn = (...a) => warned.push(a.join(' '));

const { WsFrameConnection } = await import('../frontend/src/chat.js');
const { frameOk } = await import('../frontend/src/frames.js');
const lib = '../frontend/node_modules/@liamcottle/meshcore.js/src/';
const C = (await import(`${lib}constants.js`)).default, Reader = (await import(`${lib}buffer_reader.js`)).default;
const { TraceData, MsgWaiting } = C.PushCodes, RC = C.ResponseCodes;

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const wrap = (f) => [0x3e, f.length & 255, f.length >> 8, ...f];
const open = () => { const c = new WsFrameConnection('ws://x'), ws = sockets.at(-1); return { c, feed: (...b) => ws.onmessage({ data: Uint8Array.from(b).buffer }) }; };
// a trace as the firmware and openHop send it: one signal per repeater, path_len in bytes
const trace = (hops, flags) => { const w = 1 << (flags & 3); return [TraceData, 0, hops * w, flags, 1, 0, 0, 0, 2, 0, 0, 0, ...Array(hops * w).fill(0xab), ...Array(hops).fill(20), 0xec]; };

// 1. whole traces are read right at every code size, the ones that used to run off the end included
for (const flags of [0, 1, 2]) for (const hops of [0, 1, 5]) {
  const { c, feed } = open(), got = []; c.on(TraceData, (t) => got.push(t));
  feed(...wrap(trace(hops, flags))); await tick(5);
  assert.equal(got.length, 1, `${hops} hops, flags ${flags}`); assert.equal(c.bad, 0);
  assert.equal(got[0].pathHashes.length, hops << flags); assert.equal(got[0].pathSnrs.length, hops); assert.equal(got[0].lastSnr, -5); assert.equal(got[0].tag, 1);
}

// 2. cut short at every length, and with counts that promise more than there is
{
  const { c, feed } = open(), got = []; let bad = 0, live = 0;
  c.on(TraceData, (t) => got.push(t)); c.on(MsgWaiting, () => { live += 1; });
  const whole = trace(4, 1);
  for (let n = 1; n < whole.length; n++) { feed(...wrap(whole.slice(0, n)), ...wrap([MsgWaiting])); bad += 1; assert.equal(c.bad, bad, `${n} bytes`); }
  for (const count of [9, 64, 255]) { const t = [...whole]; t[2] = count; feed(...wrap(t), ...wrap([MsgWaiting])); bad += 1; assert.equal(c.bad, bad); }
  await tick(); assert.equal(got.length, 0); assert.equal(live, bad, 'the frame after each bad one is still read');
  assert.equal(warned.length, 5, 'a flood of bad frames does not fill the console');
  feed(0x3e, 0, 0, ...wrap(whole)); await tick(); assert.equal(got.length, 1, 'a frame with no bytes is skipped');
}

// 3. every frame type, at every length, with the worst count bytes: whatever passes the check is never read past its end
const readBytes = Reader.prototype.readBytes; let past = 0;
Reader.prototype.readBytes = function (n) { if (n > this.getRemainingBytesCount()) past += 1; return readBytes.call(this, n); };
{
  const { c } = open(); let ok = 0;
  for (let code = 0; code < 256; code++) for (let len = 1; len <= 180; len++) for (const fill of [0, 1, 2, 127, 255]) {
    const f = new Uint8Array(len).fill(fill); f[0] = code;
    if (!frameOk(f)) continue;
    ok += 1; past = 0; c.onFrameReceived(f); assert.equal(past, 0, `code ${code}, ${len} bytes of ${fill}`);
  }
  assert(ok > 1000); assert.equal(frameOk(new Uint8Array(0)), false);
}
Reader.prototype.readBytes = readBytes;

// 4. a command whose answer was thrown away is not left waiting
const answered = async (p) => { let r = 'waiting'; p.then((v) => { r = ['ok', v]; }, () => { r = ['refused']; }); await tick(); return r; };
for (const code of [RC.ContactMsgRecv, RC.ContactMsgRecvV3, RC.ChannelMsgRecv, RC.ChannelMsgRecvV3, RC.ChannelDataRecv]) {
  const { c, feed } = open(), p = answered(c.syncNextMessage()); feed(...wrap([code, 0]));
  assert.deepEqual(await p, ['ok', { channelData: null }], `message frame ${code}`);
}
{ const { c, feed } = open(), p = answered(c.getContacts()); feed(...wrap([RC.EndOfContacts])); assert.deepEqual(await p, ['ok', []]); }
{ const { c, feed } = open(), p = answered(c.getChannel(0)); feed(...wrap([RC.ChannelInfo, 0, ...Array(64).fill(65)])); assert.deepEqual(await p, ['refused']); }

// 5. a length nobody sends can't hold up what follows
{ const { c, feed } = open(); let live = 0; c.on(MsgWaiting, () => { live += 1; }); feed(0x3e, 0xff, 0x0f, ...wrap([MsgWaiting])); await tick(); assert.equal(live, 1); assert.equal(c.buf.length, 0); }
console.log('frame tests passed');
process.exit(0);
