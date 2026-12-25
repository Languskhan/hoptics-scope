// Packets per minute, counted from stored packets. Run: node tests/test_counts.mjs
import assert from 'node:assert/strict';
import { Minutes } from '../frontend/src/counts.js';
const now = 1798165860 + 25, rows = []; let calls = [], cut = 0;
for (let t = now - 9 * 86400; t < now; t += 11.7) rows.push({ timestamp: t, transmitted: Math.floor(t) % 4 === 0 ? 1 : 0 });
const get = async (a, b, limit) => { calls.push([a, b]); const r = rows.filter((x) => x.timestamp >= a && x.timestamp <= b).reverse(); if (cut && r.length > cut) return Object.assign(r.slice(0, cut), { length: Math.min(limit, cut) }); return r; };
const truth = (a, b) => rows.filter((x) => x.timestamp >= a && x.timestamp < b);
const end = Math.floor(now / 60) * 60, M = new Minutes(get);
for (const h of [1, 6, 24, 168]) {
  const r = await M.last(h, now), w = truth(end - h * 3600, end);
  assert.equal(r.n, w.length, `${h}h total`); assert.equal(r.tx, w.filter((x) => x.transmitted).length);
  assert(Math.abs(r.rx.reduce((s, p) => s + p[1] * r.step, 0) - r.n) < 1e-6, 'the chart adds up to the total'); r.rx.forEach((p, i) => assert(Math.abs(p[1] - r.sent[i][1] - r.rest[i][1]) < 1e-9));
}
// asked again: only the newest minutes are read, and nothing is counted twice
calls = []; const n0 = (await M.last(168, now)).n; assert.equal(calls.length, 1); assert(calls[0][1] - calls[0][0] <= 240); assert.equal(n0, truth(end - 168 * 3600, end).length);
// packets stored late, and a page left asleep for 3 hours
rows.push({ timestamp: end - 70, transmitted: 0 }); for (let t = now; t < now + 10800; t += 30) rows.push({ timestamp: t, transmitted: 0 });
const later = now + 10800, e2 = Math.floor(later / 60) * 60; assert.equal((await M.last(24, later)).n, truth(e2 - 86400, e2).length);
// two asks at once
const [x, y] = await Promise.all([M.last(6, later), M.last(168, later)]); assert.equal(x.n, truth(e2 - 21600, e2).length); assert.equal(y.n, truth(e2 - 168 * 3600, e2).length);
// a failed read isn't taken for "no packets"
{ let bad = true; const F = new Minutes(async (a, b) => { if (bad) throw new Error('offline'); return get(a, b, 5e4); }); await assert.rejects(F.last(1, now)); bad = false; assert.equal((await F.last(1, now)).n, truth(end - 3600, end).length); }
// before openHop's first packet there is no data, not zero
{ const Y = new Minutes(async (a, b) => truth(a, b + 1).filter((r) => r.timestamp > end - 7200)); const r = await Y.last(24, now); assert.equal(r.rx[0][1], null); assert(r.rx.at(-1)[1] > 0); }
// more than the limit in one read: split until it all fits
{ const big = []; for (let i = 0; i < 120000; i++) big.push({ timestamp: end - 3600 + i * 0.03, transmitted: 0 }); const B = new Minutes(async (a, b, l) => big.filter((r) => r.timestamp >= a && r.timestamp <= b).reverse().slice(0, l)); assert.equal((await B.last(1, now)).n, 120000); }
await assert.rejects(new Minutes(async () => ({ error: 'x' })).last(1, now));
console.log('counts tests passed');
