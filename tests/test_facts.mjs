// What Scope says about MeshCore and openHop. Run: node tests/test_facts.mjs
import assert from 'node:assert/strict';
import { signal, snrLimit, dropInfo, whereWent, pathStory, HELP } from '../frontend/src/facts.js';
// openHop 1.1.5 repeater/engine.py DropReason, with the endings it adds
const ALL = ['Duplicate', 'Max flood hops limit reached (64/64)', 'Path hop count at maximum (63), cannot append', 'Path would exceed MAX_PATH_SIZE', 'Direct: no path', 'Direct: not for us', 'Unscoped flood policy disabled', 'Transport code not allowed to flood', 'FLOOD loop detected (minimal)', 'Marked do not retransmit', 'Repeat disabled', 'No TX mode', 'Duty cycle limit', 'Empty payload', 'Path too long', 'Invalid advert packet', 'Multipart: not direct-routed', 'trace_received', 'advert rate limit exceeded', 'advert penalty box active (12.3s remaining)', 'TX failed', 'TX failed (deferred)'];
for (const r of ALL) assert(!r.startsWith(dropInfo(r).label), `${r} has no plain wording`);
assert.deepEqual(ALL.filter((r) => !dropInfo(r).ok), ['Unscoped flood policy disabled', 'Repeat disabled', 'No TX mode', 'Duty cycle limit', 'TX failed', 'TX failed (deferred)']);
assert.equal(dropInfo('my_rule <b>').label, 'my rule <b>'); assert.equal(dropInfo(null).label, 'Not given');
const W = whereWent({ total_packets: 7254, transmitted_packets: 200, dropped_packets: 760, drop_reasons: [{ reason: 'Duplicate', count: 500 }, { reason: 'Direct: not for us', count: 100 }, { reason: 'Max flood hops limit reached (64/64)', count: 20 }, { reason: 'Max flood hops limit reached (12/12)', count: 30 }, { reason: 'Duty cycle limit', count: 50 }, { reason: 'x', count: 0 }, null] });
assert.equal(W.sent, 200); assert.equal(W.lost, 100); assert.equal(W.yours, 300); assert.equal(W.look, 'Airtime limit reached');
assert.deepEqual(W.reasons.map((d) => [d.label, d.count]), [['Already sent (a copy)', 500], ['On a route that skips you', 100], ['Meant for this repeater', 60], ['Reached your hop limit', 50], ['Airtime limit reached', 50]]);
assert.deepEqual(whereWent(null), { sent: 0, reasons: [], lost: 0, yours: 0, look: '' });
// the same reading means different things at different spreading factors
assert.equal(signal(-5, 9).tone, 'warn'); assert.equal(signal(-5, 7).tone, 'bad'); assert.equal(signal(-5, 12).label, 'Excellent'); assert.equal(signal(3, 9).label, 'Excellent'); assert.equal(signal(3, 7).label, 'Good');
assert.equal(signal(null, 9).tone, 'mute'); assert.equal(signal(NaN, 9).tone, 'mute'); assert.equal(snrLimit(99), -12.5);
for (let sf = 5; sf <= 12; sf++) for (let s = -30; s < 20; s++) assert(signal(s, sf).pct <= signal(s + 1, sf).pct);
assert.match(pathStory({ type: 5, route: 1 }, ['AA', 'BB']).text, /through 2 repeaters/); assert.match(pathStory({ type: 5, route: 1 }, []).text, /straight from the sender/);
assert.match(pathStory({ type: 2, route: 2 }, ['AA']).text, /1 repeater still to go/); assert.equal(pathStory({ type: 9, route: 2 }, ['11']).kind, 'trace');
for (const [t, qs] of HELP) { assert(t && qs.length); for (const [q, a] of qs) assert(q && a.length && a.every((x) => typeof x === 'string' && x.length < 330), q); }
console.log('facts tests passed');
