// Reading team messages from raw packets (frontend/src/chq_crypto.js). fixtures_chasqui_packets.tsv was made with
// MeshCore's own C++ Packet and Utils code (the copy vendored in the P4 Console), as BaseChatMesh::sendGroupMessage
// and Mesh::createGroupDatagram build a channel message: so this checks Scope against MeshCore, byte for byte.
// Run: node tests/test_chq_crypto.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { aesEcbDecrypt, teamKey, readTeamPacket, readTeamPayloadHex } from '../frontend/src/chq_crypto.js';
import { parse, CQ } from '../frontend/src/chq_fmt.js';

// AES-128 against Node's, and FIPS-197 C.1
for (let r = 0; r < 300; r++) {
  const key = crypto.randomBytes(16), pt = crypto.randomBytes(16 * (1 + (r % 5)));
  const c = crypto.createCipheriv('aes-128-ecb', key, null); c.setAutoPadding(false);
  assert.deepEqual(Buffer.from(aesEcbDecrypt(key, Buffer.concat([c.update(pt), c.final()]))), pt);
}
assert.equal(Buffer.from(aesEcbDecrypt(Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex'), Buffer.from('69c4e0d86a7b0430d8cdb78070b4c55a', 'hex'))).toString('hex'), '00112233445566778899aabbccddeeff');

// MeshCore's packets
const lines = readFileSync(new URL('./fixtures_chasqui_packets.tsv', import.meta.url), 'utf8').trim().split('\n');
const key = Buffer.from(lines[0], 'hex'), tk = teamKey(key), other0 = teamKey(crypto.randomBytes(16));
const rows = lines.slice(1).map((l) => { const [ts, hs, hops, raw, line] = l.split('\t'); return { ts: +ts, hs: +hs, hops: +hops, raw, line }; });
assert.equal(rows.length, 6);
for (const r of rows) {
  const g = readTeamPacket(r.raw, tk);
  assert.ok(g, `decoded: ${r.line}`);
  assert.equal(g.ts, r.ts); assert.equal(`${g.from}: ${g.text}`, r.line);
  assert.equal(g.hashSize, r.hs); assert.equal(g.hops, r.hops); assert.equal(g.path.length, r.hs * r.hops);
}
// openHop's packet history keeps only the payload: the same messages from that alone
for (const r of rows) {
  const b = Buffer.from(r.raw, 'hex'); let i = 1; if ((b[0] & 3) === 0 || (b[0] & 3) === 3) i += 4;
  const pay = b.subarray(i + 1 + ((b[i] >> 6) + 1) * (b[i] & 63)).toString('hex');
  const g = readTeamPayloadHex(pay, tk);
  assert.ok(g && `${g.from}: ${g.text}` === r.line && g.ts === r.ts, `payload only: ${r.line}`);
  assert.equal(readTeamPayloadHex(pay, other0), null);
  assert.equal(readTeamPayloadHex(pay.slice(0, -2) + (pay.slice(-2) === '00' ? '01' : '00'), tk), null, 'tampered payload');
}
for (const s of [null, '', 'zz', '11', 'ab'.repeat(300)]) assert.equal(readTeamPayloadHex(s, tk), null);
const got = rows.map((r) => readTeamPacket(r.raw, tk));
assert.equal(parse(got[0].text).type, CQ.POS);
assert.equal(parse(got[1].text).type, CQ.HELP); assert.equal(parse(got[1].text).note, 'twisted ankle at the creek');
assert.equal(parse(got[2].text).type, CQ.ANS);
assert.equal(parse(got[3].text).type, CQ.LABELS, 'transport-flood packet');
assert.equal(got[4].text, 'café is open 📡 (plain chat, 16+ bytes)');
assert.equal(parse(got[4].text), null);
assert.equal(parse(got[5].text).type, CQ.REPORT, 'a multi-block message');

// another team's key, a damaged MAC or ciphertext, or the wrong packet type: nothing comes out
const other = teamKey(crypto.randomBytes(16));
for (const r of rows) assert.equal(readTeamPacket(r.raw, other), null);
const flip = (hex, at) => hex.slice(0, at) + ((parseInt(hex[at], 16) ^ 1).toString(16)) + hex.slice(at + 1);
for (const r of rows) for (let at = r.raw.length - 40; at < r.raw.length; at += 7) assert.equal(readTeamPacket(flip(r.raw, at), tk), null, 'tampered');
assert.equal(readTeamPacket('11' + rows[0].raw.slice(2), tk), null, 'not group text');
for (const s of [null, '', 'zz', '15', '1500', rows[0].raw.slice(0, 20), rows[0].raw + '0', 'ab'.repeat(600)]) assert.equal(readTeamPacket(s, tk), null);
// random packets that claim to be group text: never throw, almost never match
let matched = 0;
for (let r = 0; r < 20000; r++) {
  const n = 2 + Math.floor(Math.random() * 120), b = crypto.randomBytes(n); b[0] = (b[0] & 0xC3) | (5 << 2);
  if (readTeamPacket(b.toString('hex'), tk)) matched++;
}
assert.ok(matched < 3, `random packets matched ${matched} times`);
console.log('chasqui packet tests passed');
