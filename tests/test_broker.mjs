// Make my own broker: the commands Scope shows must never carry anything the user typed except a checked user name.
// Run: node tests/test_broker.mjs
import assert from 'node:assert/strict';
globalThis.window = {}; globalThis.document = {}; globalThis.location = { hostname: '10.0.0.152' };
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
const b = await import('../frontend/src/broker.js');
for (const bad of ['', 'ab', 'x y', 'a;rm -rf /', 'u$(id)', 'u`id`', "it's", 'HOPTICS\nlistener 9', 'a'.repeat(33), 'naïve']) {
  assert.throws(() => b.settingsCmd(bad)); assert.throws(() => b.passwordCmd(bad));
}
const s = b.settingsCmd('hoptics');
assert.equal((s.match(/^HOPTICS$/gm) || []).length, 2, 'two closed heredocs');
assert.ok(s.includes("<<'HOPTICS'") && s.includes('allow_anonymous false') && s.includes('user hoptics'));
assert.ok(!/\$|`/.test(s), 'nothing for the shell to expand');
assert.ok(b.passwordCmd('hop_ti-cs1').includes('mosquitto_passwd -c /etc/mosquitto/hoptics.passwd hop_ti-cs1'));
for (let i = 0; i < 200; i++) { const p = b.makePassword(); assert.ok(/^[A-HJ-NP-Za-km-z2-9]{20}$/.test(p), p); }
console.log('broker tests passed');
process.exit(0);
