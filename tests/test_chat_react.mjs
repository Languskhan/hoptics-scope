// Reactions in MeshCore chat: which messages count as one, and what it is a reaction to.
// Run: node tests/test_chat_react.mjs   (after `npm ci` in frontend/)
import assert from 'node:assert/strict';
globalThis.window = {}; globalThis.document = { visibilityState: 'visible' };
globalThis.location = { protocol: 'http:', host: 'pi:8000', hostname: 'pi' };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.fetch = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) });
const { reactionOf, reactionTarget } = await import('../frontend/src/chat.js');

// ---- what a reaction looks like on a channel
assert.deepEqual(reactionOf('@[TX980]\u{1F44D}'), { to: 'TX980', emoji: '\u{1F44D}', code: '' });
assert.deepEqual(reactionOf('@[TX980] \u{1F44D}'), { to: 'TX980', emoji: '\u{1F44D}', code: '' });
// the MeshCore apps add their own code for the message on a second line; it can't be resolved
// here (nothing on the air carries a message id), but it must not stop the reaction being seen
assert.deepEqual(reactionOf('@[081AAF73]\u{1F44B}\n5cdqc71d'), { to: '081AAF73', emoji: '\u{1F44B}', code: '5cdqc71d' });
assert.equal(reactionOf('@[Matt]\u{1F44D}\u{1F44D}').emoji, '\u{1F44D}\u{1F44D}');
assert.equal(reactionOf('@[Matt]\u{1F3F4}\u200D\u2620\uFE0F').to, 'Matt', 'joined emoji');
assert.equal(reactionOf('@[Matt]\u{1F44D}\u{1F3FD}').to, 'Matt', 'skin tone');

// ---- what is a message, not a reaction
for (const t of ['', 'hi', '\u{1F44D}', '@[Matt] nice one', '@[Matt]\u{1F44D} nice', '@[Matt] 5', '@[Matt]',
  '@[Matt]\u{1F44D}\nsee you at 5', 'got it \u{1F44D}', '@[Matt]\u{1F44D}\n' + 'x'.repeat(40)]) {
  assert.equal(reactionOf(t), null, JSON.stringify(t));
}
assert.equal(reactionOf('@[Matt]' + '\u{1F44D}'.repeat(40)), null, 'a wall of emoji is not a reaction');

// ---- in a direct message there is only one other person, so a bare emoji counts
assert.deepEqual(reactionOf('\u{1F44D}', { dm: true }), { to: '', emoji: '\u{1F44D}', code: '' });
assert.equal(reactionOf('thanks \u{1F44D}', { dm: true }), null);
assert.equal(reactionOf('\u{1F44D}'), null, 'on a channel it has to say who it is for');

// ---- what it reacts to
const said = [
  { from: 'Matt', text: 'test' },
  { mine: true, text: 'mine, earlier' },
  { from: 'Matt', text: 'the one being reacted to' },
  { from: 'TX980', text: 'someone else' },
];
const of = (text, m = {}, dm = false) => {
  const r = reactionOf(text, { dm });
  return reactionTarget(said, { ...m }, r, 'Me');
};
assert.equal(of('@[Matt]\u{1F44D}').text, 'the one being reacted to', 'the last thing they said');
assert.equal(of('@[TX980]\u{1F44D}').text, 'someone else');
assert.equal(of('@[Nobody]\u{1F44D}'), null, 'nothing of theirs here');
assert.equal(of('@[Me]\u{1F44D}').text, 'mine, earlier', 'a reaction to something of mine');
// in a direct message it answers the other side: theirs reacts to mine, mine reacts to theirs
assert.equal(of('\u{1F44D}', {}, true).text, 'mine, earlier');
assert.equal(of('\u{1F44D}', { mine: true }, true).text, 'someone else');
assert.equal(reactionTarget([], { }, reactionOf('@[Matt]\u{1F44D}'), 'Me'), null, 'an empty thread');

console.log('react: ok');
process.exit(0);
