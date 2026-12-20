// @ picker in MeshCore chat: when it opens, who it lists and in what order.
// Run: node tests/test_chat_mention.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) });
const { mentionQuery, mentionList, mentionName } = await import('../frontend/src/chat.js');
const q = (t, c = t.length) => mentionQuery(t, c);

assert.deepEqual(q('@'), { at: 0, q: '' });
assert.deepEqual(q('hey @Tow'), { at: 4, q: 'tow' });
assert.deepEqual(q('@[Tow'), { at: 0, q: 'tow' });
assert.deepEqual(q('@1 adam'), { at: 0, q: '1 adam' });
assert.deepEqual(q('@to later', 3), { at: 0, q: 'to' });
for (const t of ['', 'hello', 'meet @ 5', 'me@site', '@[Towdog] ', '@[Towdog] hi']) assert.equal(q(t), null, t);

const s = { self: { name: 'Me' }, active: 'c:0', convos: new Map([['c:0', [
  { from: 'Towdog' }, { from: 'D Money' }, { from: 'Unknown' }, { mine: true, from: 'Me' }, { from: 'Towdog' }]], ['c:1', [{ from: 'Elsewhere' }]]]),
  contacts: [{ name: 'Pine Hill', type: 2 }, { name: 'Room', type: 3 }, { name: 'Matt', type: 1 }, { name: 'Towdog', type: 1 }, { name: 'Me', type: 1 }, { name: 'Bad Money', type: 1 }] };
const names = (x) => mentionList(s, x).map((p) => p.name);
assert.deepEqual(names(''), ['Towdog', 'D Money', 'Matt', 'Bad Money'], 'chat first, people only, no repeats, not me');
assert.deepEqual(names('m'), ['Matt', 'D Money', 'Bad Money'], 'name start, then word start');
assert.deepEqual(names('dog'), ['Towdog']);
assert.deepEqual(names('zzz'), []);
assert.equal(mentionList({ ...s, contacts: Array.from({ length: 500 }, (_, i) => ({ name: `n${i}`, type: 1 })) }, '').length, 30);
assert.equal(mentionName('a]b[\n\u0000c'), 'abc');
assert.equal(mentionName('x'.repeat(99)).length, 32);
console.log('mention: ok');
process.exit(0);
