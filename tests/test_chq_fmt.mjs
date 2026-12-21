// Chasqui message format and team codes (frontend/src/chq_fmt.js): the same cases as the P4 Console's
// firmware/test/chq_test.cpp, so Scope reads and writes exactly what the console and the handhelds do.
// Run: node tests/test_chq_fmt.mjs
import assert from 'node:assert/strict';
import * as F from '../frontend/src/chq_fmt.js';
const { CQ, ST, parse } = F;

let b = F.makePos(38.678512, -121.225801, ST.MOVE); assert.equal(b, '^P 38.67851,-121.22580 MOVE');
let m = parse(b); assert.ok(m && m.type === CQ.POS && m.st === ST.MOVE && Math.abs(m.lat - 38.67851) < 1e-9 && Math.abs(m.lon + 121.2258) < 1e-9);
m = parse(F.makeStat(ST.RALLY, 'at the trailhead')); assert.ok(m && m.type === CQ.STAT && m.st === ST.RALLY && m.note === 'at the trailhead');
b = F.makeHelp(null, 'twisted ankle'); assert.equal(b, '^H - twisted ankle'); m = parse(b); assert.ok(m.type === CQ.HELP && !m.hasPos);
m = parse(F.makeHelp([38.7, -121.1], '')); assert.ok(m.hasPos && m.st === ST.HELP);
m = parse(F.makeRoll(42)); assert.ok(m.type === CQ.ROLL && m.seq === 42);
m = parse(F.makeAns(42, ST.OK, [38.6, -121.3])); assert.ok(m.type === CQ.ANS && m.seq === 42 && m.hasPos);
m = parse(F.makeAns(7, ST.OUT, null)); assert.ok(m.type === CQ.ANS && !m.hasPos && m.st === ST.OUT);
m = parse(F.makeMark('a1z', 2, 38.5, -121.5, 'Spring by the oak')); assert.ok(m.type === CQ.MARK && m.kind === 2 && m.id === 'a1z' && m.note === 'Spring by the oak');
m = parse(F.makeUnmark('a1z')); assert.ok(m.type === CQ.UNMARK && m.id === 'a1z');
m = parse(F.makeReport(2, '2 cases of water at CP')); assert.ok(m.type === CQ.REPORT && m.kind === 2);
const bad = ['hello', '^P', '^P 38.6,-121.2', '^P 38.6,-121.2 FINE', '^P 38.6,-121.2  OK', '^P 38.6, -121.2 OK', '^P 38.6,-121.2 OK x',
  '^P 1e1,2 OK', '^P 95,10 OK', '^P 38.6,-190 OK', '^P 0,0 OK', '^P 38.123456,-121.2 OK', '^P 38.,-121 OK', '^P .5,1 OK', '^P 38-1,2 OK', '^P 3888,2 OK',
  '^R 0', '^R 1000', '^R 12 x', '^R -1', '^A 5', '^A 5 OK 38', '^M A1Z WATER 38.5,-121.5', '^M ab WATER 38.5,-121.5', '^M abc BOMB 38.5,-121.5',
  '^M abc DEL x', '^T SPOT', '^T PARTY hello', '^X 1', '^Pq', '^S', '^S GOOD', '^H', '^H 38.5'];
for (const s of bad) assert.equal(parse(s), null, `accepted: ${s}`);
assert.equal(parse('^S OK a\x01b\uFFFD').note, 'a b');                 // control -> space, a broken character dropped
assert.equal(F.clean('a\uFFFD', 8), 'a');
const longnote = parse('^S OK ' + 'x'.repeat(120)); assert.equal(F.utf8len(longnote.note), F.CHQ_NOTE - 1);
// cut on a UTF-8 boundary: 46 x then a 2-byte character doesn't fit in 47 bytes
assert.equal(parse('^S OK ' + 'x'.repeat(46) + 'é').note, 'x'.repeat(46));
assert.equal(parse('^S OK ' + 'x'.repeat(45) + 'é').note, 'x'.repeat(45) + 'é');
assert.equal(parse('^S OK ' + 'é'.repeat(80)), null, 'longer than 150 bytes');

// team codes
for (let r = 0; r < 3000; r++) {
  const k = Uint8Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  const code = F.codeMake(k); assert.equal(code.length, 32);
  assert.deepEqual(F.codeParse(code), k); assert.deepEqual(F.codeParse(code.toLowerCase()), k);
  assert.deepEqual(F.codeParse(code.replace(/-/g, ' ')), k);
}
assert.equal(F.codeParse('ABCD'), null);
assert.equal(F.codeMake(new Uint8Array(16)), '0000-0000-0000-0000-0000-0000-00');
assert.equal(F.codeParse('0000-0000-0000-0000-0000-0000-01'), null, 'spare bits set');
assert.equal(F.codeParse('0000-0000-0000-0000-0000-0000-0U'), null);
assert.deepEqual(F.codeParse('oooo-0000-iiii-llll-0000-0000-00'), F.codeParse('0000-0000-1111-1111-0000-0000-00'));
// the same key gives the same code as the console (key bytes i*37+11, as in the console's host test)
const k1 = Uint8Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 255);
assert.deepEqual(F.codeParse(F.codeMake(k1)), k1);

// ^L: the team's names for its status buttons; S1-S3 are statuses like any other
assert.equal(parse('^S S2').st, ST.S2);
assert.equal(parse('^A 4 S3 1.5,2.5').st, ST.S3);
m = parse('^L SAFE|EN ROUTE|AT CP|OUT|STAGING||RTB');
assert.ok(m.type === CQ.LABELS && m.labels[1] === 'EN ROUTE' && !m.labels[5] && m.labels[6] === 'RTB');
assert.equal(F.stName(m.labels, ST.MOVE), 'EN ROUTE'); assert.equal(F.stName(m.labels, ST.HELP), 'HELP'); assert.equal(F.stName(m.labels, ST.S2), 'S2');
assert.equal(F.stName(null, ST.S1), 'S1'); assert.equal(F.stName(m.labels, 99), '?');
assert.equal(F.makeLabels(m.labels), '^L SAFE|EN ROUTE|AT CP|OUT|STAGING||RTB');
assert.equal(F.describe(m), '[Chasqui] Status buttons: OK=SAFE MOVE=EN ROUTE RALLY=AT CP OUT=OUT S1=STAGING S3=RTB');
assert.ok(F.stOffered(m.labels, ST.S1) && !F.stOffered(m.labels, ST.S2) && F.stOffered(m.labels, ST.S3) && !F.stOffered(m.labels, ST.HELP));
assert.ok(!F.stOffered(null, ST.S1) && F.stOffered(null, ST.OK));
assert.ok(parse('^L ||||||').type === CQ.LABELS);
for (const s of ['^L a|b|c|d|e|f', '^L a|b|c|d|e|f|g|h', '^L ABCDEFGHIJK|b|c|d|e|f|g', '^L  A|b|c|d|e|f|g', '^L A |b|c|d|e|f|g',
  '^L A\x01|b|c|d|e|f|g', '^L é|b|c|d|e|f|g', '^L ', '^L']) assert.equal(parse(s), null, s);

// describe(): word for word as on the radios
assert.equal(F.describe(parse('^P 38.70120,-121.18050 OK')), '[Chasqui] Position 38.70120,-121.18050 · OK');
assert.equal(F.describe(parse('^H - fell at the ford')), '[Chasqui] NEEDS HELP: fell at the ford');
assert.equal(F.describe(parse('^R 3')), '[Chasqui] Roll call #3: answer with your status');

// team names (console and handheld rules)
assert.equal(F.teamName('  SMF Ops '), 'SMF Ops');
for (const t of ['', '   ', '#ops', 'x'.repeat(24), 'a\x01b']) assert.equal(F.teamName(t), null, t);
assert.equal(F.teamName('x'.repeat(23)), 'x'.repeat(23));

// junk never throws, and whatever parses describes
const chars = 'PSHRAMTXL';
for (let r = 0; r < 100000; r++) {
  let j = ''; const n = Math.floor(Math.random() * 159);
  for (let i = 0; i < n; i++) j += String.fromCharCode(1 + Math.floor(Math.random() * (r % 3 ? 126 : 0x2FF)));
  if (n > 2 && r % 2) j = '^' + chars[r % 9] + ' ' + j.slice(3);
  const x = parse(j);
  if (x) { assert.notEqual(x.type, CQ.NONE); assert.ok(F.utf8len(x.note) < 80); assert.equal(typeof F.describe(x), 'string'); }
}
console.log('chasqui format tests passed');
