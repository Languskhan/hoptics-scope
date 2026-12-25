// Airtime, before/after, channels and trace sums. Run: node tests/test_insightlib.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { airtimeMs, airTally, airSum, changeWindow, sides, compare, mergePeers, median, channelsHeard, channelKey, tidyChannel, KNOWN, thereAndBack, traceBytes, traceLegs, DAY } from '../frontend/src/insightlib.js';

// same answers as openHop's own estimator (openhop_core 1.1.4 calculate_lora_airtime_ms)
for (const [l, sf, bw, cr, p, ms] of JSON.parse(readFileSync(new URL('./fixtures_airtime.json', import.meta.url)))) assert(Math.abs(airtimeMs(l, { spreading_factor: sf, bandwidth: bw, coding_rate: cr, preamble_length: p }) - ms) < 1e-6, `${l} ${sf} ${bw} ${cr}`);

const radio = { spreading_factor: 9, bandwidth: 62500, coding_rate: 5, preamble_length: 17 };
const T = airTally(0, 2400, radio, 24), a = airtimeMs(100, radio), b = airtimeMs(20, radio);
T.add([{ timestamp: 10, type: 4, length: 100, transmitted: 1, rx_radio_id: 'r' }, { timestamp: 2399, type: 5, length: 20, transmitted: 0, is_duplicate: 1, rssi: -90 }, { timestamp: 5, type: 5, length: 20, transmitted: 1, rx_radio_id: null, rssi: 0, snr: 0 }]);
T.add([{ timestamp: 9999, type: 4, length: 5 }, null, { timestamp: 'x' }, {}]); T.add(null);
const s = airSum(T); assert.equal(T.n, 3); assert.equal(s.types[0].type, 4);
assert(Math.abs(s.all - (2 * a + 2 * b)) < 1e-6, 'a relayed packet holds the air twice, one of our own once'); assert(Math.abs(s.busy - s.all / 2400000) < 1e-12);
assert(Math.abs(s.copies - b / (a + b)) < 1e-9); assert(Math.abs(s.types.reduce((x, t) => x + t.share, 0) - 1) < 1e-9);
assert(airSum(T, false).span === 2395); assert.equal(airSum(airTally(0, 10, radio)).busy, 0);

// before and after
assert.deepEqual(changeWindow(1000, 1000 + DAY - 1).days, 0); assert.deepEqual(changeWindow(10 * DAY, 13.5 * DAY), { days: 3, from: 7 * DAY, to: 13 * DAY }); assert.equal(changeWindow(0, 30 * DAY).days, 7);
const t = 10 * DAY + 600, w = { from: t - DAY, to: t + DAY }, H = (at, n, snr) => ({ timestamp: at, n, snr });
const sd = sides([H(t - 7200, 10, 2), H(t - 3600 * 3, 30, 6), H(10 * DAY, 99, -20), H(t + 3600, 20, 9), H(t + 5 * DAY, 50, 0), H(t + 7200, 5, null), null], w, t);
assert.deepEqual(sd, { before: { n: 40, snr: 5 }, after: { n: 20, snr: 9 } });
const P = (b1, a1, n = 50, m = 50) => ({ before: { n, snr: b1 }, after: { n: m, snr: a1 } });
let c = compare([P(1, 4), P(2, 4), P(0, 0.5), P(5, null, 50, 0), P(null, 3, 0, 50), P(1, 9, 5, 50)], { before: -110, after: -104 });
assert.equal(c.tone, 'good'); assert.equal(c.d, 2); assert.equal(c.both, 3); assert.equal(c.lost, 1); assert.equal(c.fresh, 1); assert.equal(c.noisier, 6);
assert.equal(compare([P(4, 1), P(4, 1)]).tone, 'warn'); assert.equal(compare([P(4, 4.2), P(4, 3.9)]).title, 'About the same'); assert.match(compare([P(1, 9)]).title, /Not enough/); assert.match(compare([]).title, /Not enough/);
const mg = mergePeers([{ id: 'a', name: 'A', guess: true, before: { n: 10, snr: 2 }, after: { n: 0, snr: null } }, { id: 'b', before: { n: 1, snr: 1 }, after: { n: 1, snr: 1 } }, { id: 'a', name: 'A', guess: false, before: { n: 30, snr: 6 }, after: { n: 5, snr: 4 } }]);
assert.equal(mg.length, 2); assert.deepEqual([mg[0].before, mg[0].after, mg[0].guess], [{ n: 40, snr: 5 }, { n: 5, snr: 4 }, false]);
assert.equal(median([3, 1, NaN, 2]), 2); assert.equal(median([]), null);

// channels: packets made with an independent AES/HMAC implementation
const G = { Public: '112bf9921f44c6cfdd089f67352929deb5eb2b', '#test': 'd9b4009e3cf004c20fd4d00af259a0c73a5dc22a647ac92e8817cdbc93815bad91e705', secret: '86a4cdbb4c4a9b0b21d6a78ff9af97d2210a8a' };
assert.equal(channelKey('Public').hash, 0x11);
const g = (payload, hash, ts = 1000, x = {}) => ({ type: 5, route: 1, timestamp: ts, payload, packet_hash: hash, ...x }), opt = { now: 2000, hours: 1, pathOf: () => ['AA', 'BB'] };
let L = channelsHeard([g(G.Public, 'a'), g(G.Public, 'a'), g(G['#test'], 'b', 1500), g(G.secret, 'c')], KNOWN, opt);
assert.deepEqual(L.map((x) => [x.id, x.n, x.copies]), [['#test', 1, 1], ['Public', 1, 2], ['?86', 1, 1]]); assert.equal(L[0].hops, 2);
assert.equal(channelsHeard([g(G.secret, 'c')], [...KNOWN, '#secretplace'], opt)[0].name, '#secretplace');
assert.equal(channelsHeard([g(G.Public.slice(0, -2) + '00', 'a')], KNOWN, opt)[0].id, '?11', 'a code that matches but a check that fails is not named');
assert.equal(channelsHeard([g('zz', 'a'), g(null, 'a'), g(G.Public + 'ff', 'q'), { ...g(G.Public, 'a'), type: 4 }, g(G.Public, ''), null, g(G.Public, 'o', -99999)], KNOWN, opt).length, 0);
assert.equal(tidyChannel(' Folsom-Mesh '), '#folsom-mesh'); assert.equal(tidyChannel('<b>'), ''); assert.equal(tidyChannel('#'), ''); assert.equal(tidyChannel('x'.repeat(40)), '');

// trace
assert.deepEqual(thereAndBack(['A']), ['A']); assert.deepEqual(thereAndBack(['A', 'B', 'C']), ['A', 'B', 'C', 'B', 'A']); assert.deepEqual([0, 1, 2, 7, undefined].map(traceBytes), [1, 2, 4, 1, 1]);
const legs = traceLegs({ path: ['0x5e29', '0xaaaa', '0xbbbb', '0xaaaa', '0x5e29'], path_snrs: [40, 236, 8], snr_db: 7.25 });
assert.deepEqual(legs.map((l) => l.snr), [10, -5, 2, 7.25]); assert.equal(legs[1].from, 'AAAA'); assert.equal(legs[3].to, '5E29');
assert.deepEqual(traceLegs({ path: ['0x5e', '0xaa', '0x5e'], path_snrs: [40, 29], snr_db: 7.25 }).map((l) => l.snr), [10, 7.25]); assert.deepEqual(traceLegs(null), []);
console.log('insight sums passed');
