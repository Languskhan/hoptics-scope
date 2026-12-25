// The Reach sums: routes, distances, guesses, the sent log and the new-node verdicts. Run: node tests/test_reachlib.mjs
import assert from 'node:assert/strict';
import { follow, sentLog, testVerdict, kmBetween, bearing, choose, pathOf } from '../frontend/src/reachlib.js';

// Sacramento to San Francisco is about 121 km, bearing south-west
const sac = { lat: 38.5816, lon: -121.4944 }, sf = { lat: 37.7749, lon: -122.4194 };
assert(Math.abs(kmBetween(sac, sf) - 121) < 2); assert(Math.abs(bearing(sac, sf) - 222) < 3);
assert.equal(kmBetween(sac, { lat: 0, lon: 0 }), null); assert.equal(kmBetween(null, sac), null);

const at = { lat: 38, lon: -121 };
const where = { AAAA: [{ name: 'A', lat: 38.1, lon: -121 }], '94D1': [{ name: 'Me', lat: 38, lon: -121 }], BBBB: [{ name: 'far B', lat: 50, lon: 5 }, { name: 'near B', lat: 38.2, lon: -121 }], CCCC: [{ name: 'C', lat: null, lon: null }], DDDD: [{ name: 'D', lat: 37, lon: -121 }] };
const look = (h) => ({ list: where[h], sure: where[h]?.length === 1 });
const R = [
  { o: 'O1', n: 'Obs 1', s: 5, p: ['AAAA', '94D1', 'BBBB'] }, { o: 'O1', n: 'Obs 1', s: 1, p: ['AAAA'] },
  { o: 'O2', n: 'Obs 2', s: null, p: ['AAAA', '94D1', 'CCCC', 'DDDD'] }, { o: 'O3', n: 'Obs 3', s: 9, p: [] }];
const f = follow({ reports: R, look, seen: (o) => ({ O2: { lat: 36, lon: -121, region: 'FAT' }, O3: { lat: 0, lon: 0, region: '?' } }[o]), me: '94d1f45e', at });
assert.equal(f.hops.length, 5); assert.equal(f.depth, 4); assert.equal(f.mine.d, 2); assert.equal(f.via, 2);
assert.deepEqual(f.regions, ['FAT']);
assert.equal(f.by.get('BBBB').name, 'near B'); assert.equal(f.by.get('BBBB').guess, true);
assert.equal(f.by.get('DDDD').up.code, 'CCCC'); assert.equal(f.by.get('CCCC').lat, null);
const o1 = f.observers.find((o) => o.key === 'O1');
assert.deepEqual(o1.path, ['AAAA']); assert.deepEqual(o1.via, ['AAAA', '94D1', 'BBBB']);   // real routes, never pieced together
assert(Math.abs(f.farKm - 222) < 1);          // Obs 2, two degrees south
assert.equal(f.observers.find((o) => o.key === 'O3').km, null);
// loops in hostile or odd routes end
assert.equal(follow({ reports: [{ o: 'X', n: '', s: 0, p: ['AA', 'BB', 'AA', 'BB'] }], look: () => null, at }).hops.length, 2);
assert.equal(follow({ reports: [], look, at }).hops.length, 0);
assert.equal(choose([], true).guess, true); assert.equal(choose([{ name: 'x', lat: 1, lon: 1 }], false).guess, true);

// the sent log: only floods this repeater sent; the next code after ours is who picked it up
const P = [
  { packet_hash: 'AA11', timestamp: 100, type: 5, route: 1, transmitted: 1, original_path: '["AAAA"]' },
  { packet_hash: 'aa11', timestamp: 101, type: 5, route: 1, transmitted: 0, snr: 4, original_path: '["AAAA","94D1","BBBB"]' },
  { packet_hash: 'AA11', timestamp: 102, type: 5, route: 1, transmitted: 0, snr: -3, original_path: ['AAAA', '94D1', 'CCCC', 'DDDD'] },
  { packet_hash: 'AA11', timestamp: 103, type: 5, route: 1, transmitted: 0, snr: 9, original_path: '["AAAA","94D1"]' },
  { packet_hash: 'BB22', timestamp: 90, type: 2, route: 2, transmitted: 1, original_path: '["94D1"]' },
  { packet_hash: 'CC33', timestamp: 95, type: 4, route: 1, transmitted: 1, original_path: null }];
const s = sentLog(P, '94d1f45e');
assert.deepEqual(s.map((x) => x.hash), ['AA11', 'CC33']);
assert.deepEqual(s[0].next, [{ code: 'BBBB', snr: 4 }, { code: 'CCCC', snr: null }]); assert.equal(s[0].copies, 2); assert.equal(s[1].next.length, 0);
assert.deepEqual(pathOf('{"a":1}'), []); assert.deepEqual(pathOf('[1,"zz","<b>"]'), []); assert.equal(sentLog(P, '').length, 2);

// verdicts
assert.equal(testVerdict(null).title, 'Nobody heard it');
{ const d3 = { observers: [{}, {}, {}], hops: [], direct: [{ snr: 9 }, { snr: 9 }, { snr: 9 }] };      // your own boards next to it prove nothing
  assert.equal(testVerdict(d3).title, 'Working well'); assert.equal(testVerdict(d3, { beside: 3 }).title, 'Only heard right next to it'); assert.equal(testVerdict(d3, { beside: 2 }).title, 'Getting out, barely'); }
assert.equal(testVerdict({ observers: [], hops: [{}, {}], direct: [{ snr: null }, { snr: null }] }, { server: false }).title, 'Getting out', 'echoes count without any observer');
const mk = (direct, size = 2) => ({ direct, observers: [{}], size });
assert.equal(testVerdict(mk([{ snr: 5 }, { snr: 1 }, { snr: null }])).title, 'Working well');
assert.equal(testVerdict(mk([{ snr: 5 }, { snr: 1 }])).title, 'Getting out');
assert.equal(testVerdict(mk([{ snr: 5 }])).title, 'Getting out, barely');
const weak = testVerdict(mk([{ snr: -11 }, { snr: -12 }, { snr: -11.5 }]), { sf: 9 });
assert.equal(weak.tone, 'warn'); assert(weak.tips[0].includes('-11.0 dB'));
assert.equal(testVerdict(mk([{ snr: -11 }, { snr: -12 }, { snr: -11.5 }]), { sf: 12 }).title, 'Working well');
assert(testVerdict(mk([{ snr: 5 }], 1)).tips.some((t) => t.includes('1-byte')));
assert.equal(testVerdict(null, { local: { snr: 6, hops: 0 } }).title, 'Getting out, barely');
console.log('reach sums tests passed');
