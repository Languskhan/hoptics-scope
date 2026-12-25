// Hoptics Scope — the facts about MeshCore and openHop that the pages explain things with, in one place so they are easy
// to check again. No page code. Tested by tests/test_facts.mjs.
import { SNR_LIMIT } from './reachlib.js';

export const CHECKED = 'MeshCore 1.19.0 and openHop 1.1.5, December 2026';

// How good a signal is, from how far it sits above the weakest one this spreading factor can read. The same SNR means
// different things on different settings: -5 dB is fine at SF9 and close to failing at SF7.
export const GOOD_DB = 10, FAIR_DB = 5;
export const snrLimit = (sf) => SNR_LIMIT[sf] ?? SNR_LIMIT[9];
export function signal(snr, sf) {
  if (snr == null || !isFinite(snr)) return { label: 'Unknown', tone: 'mute', pct: 0, spare: null };
  const spare = snr - snrLimit(sf), pct = Math.max(0, Math.min(1, spare / 20));
  if (spare >= 15) return { label: 'Excellent', tone: 'good', pct, spare };
  if (spare >= GOOD_DB) return { label: 'Good', tone: 'good', pct, spare };
  if (spare >= FAIR_DB) return { label: 'Fair', tone: 'warn', pct, spare };
  return { label: 'Weak', tone: 'bad', pct, spare };
}

// Why openHop didn't pass a packet on: every reason in its DropReason list (repeater/engine.py), in plain words.
// ok: normal on a healthy mesh. An owner's own policy rules can add other reasons, shown as they are.
const DROPS = [
  [/^duplicate/i, 'Already sent (a copy)', true, 'Normal. Several repeaters carry the same packet, and yours ignores copies of one it already handled. This saves airtime.'],
  [/^max flood hops/i, 'Reached your hop limit', true, 'The packet had already been through as many repeaters as your repeater allows (openHop\'s max flood hops). A higher limit carries packets farther and uses more airtime.'],
  [/^path hop count|^path would exceed|^path too long/i, 'Path is full', true, 'The packet has no room left to list another repeater. The most is 64 repeaters with 1-byte path codes, 32 with 2-byte and 21 with 3-byte.'],
  [/^direct: not for us/i, 'On a route that skips you', true, 'Normal. The packet is following a set route, and the next repeater on it isn\'t yours.'],
  [/^direct: no path/i, 'Route already finished', true, 'Normal. The packet was sent straight to its receiver, or had reached the end of its set route.'],
  [/^unscoped flood/i, 'No region on it', false, 'Your repeater is set to pass on only packets that carry a region, and this one had none. That is a setting in openHop.'],
  [/^transport code/i, "A region you don't carry", true, 'The packet belongs to a region your repeater isn\'t set to pass on.'],
  [/^flood loop/i, 'Going round in circles', true, 'Your repeater\'s code was already in the packet\'s path too many times, so it stopped a loop. With 1-byte path codes another repeater can share your code, so a few of these are normal.'],
  [/^marked do not/i, 'Not meant to be passed on', true, 'The packet was handled here, or was marked not to be repeated.'],
  [/^repeat disabled/i, 'Repeating is off', false, 'Your repeater hears packets but is set not to pass them on (monitor mode in openHop). Set its mode to forward to change that.'],
  [/^no tx mode/i, 'Transmitting is off', false, 'Your repeater is set not to transmit at all. Change its mode in openHop to pass packets on.'],
  [/^duty cycle/i, 'Airtime limit reached', false, 'Your repeater had used its share of airtime, so it held this one back. Many countries limit this by law. If it happens often, the mesh is very busy or the limit is set low.'],
  [/^empty payload|^invalid advert/i, 'Damaged or malformed', true, 'The packet had nothing usable in it. A few are normal, from collisions or faulty senders.'],
  [/^multipart/i, "Multipart, can't pass on", true, 'A packet sent in several parts that your repeater doesn\'t pass on.'],
];
export function dropInfo(reason) {
  const r = String(reason ?? ''), d = DROPS.find(([re]) => re.test(r));
  return d ? { label: d[1], ok: d[2], text: d[3] } : { label: r.replace(/_/g, ' ').slice(0, 40) || 'Not given', ok: true, text: 'Your openHop settings or policy rules stopped it.' };
}
// openHop's counts, with reasons that mean the same thing (like "Max flood hops limit reached (64/64)") added together
// Of the packets that were yours to pass on, how many weren't: copies, and packets on routes that skip you, left out.
export function notPassed(p) {
  const d = dropCounts(p?.drop_reasons), aside = d.filter((x) => /copy|skips you|already finished/.test(x.label)).reduce((a, x) => a + x.count, 0);
  const total = Math.max(0, (Number(p?.total_packets) || 0) - aside), lost = Math.max(0, Math.min(total, (Number(p?.dropped_packets) || 0) - aside));
  return { total, lost, look: d.find((x) => !x.ok && total && x.count / total > 0.05)?.label || '' };
}
export function dropCounts(list) {
  const by = new Map();
  for (const d of list || []) { const n = Number(d?.count) || 0, i = dropInfo(d?.reason); if (n > 0) { const o = by.get(i.label); if (o) o.count += n; else by.set(i.label, { ...i, count: n }); } }
  return [...by.values()].sort((a, b) => b.count - a.count);
}

// Where a packet had been when it was heard. A flood lists the repeaters behind it. A direct packet lists the ones still
// ahead. A trace carries signal readings there instead. codes = the path as it arrived, before yours was added.
export function pathStory(p, codes) {
  const n = codes.length, s = n === 1 ? '' : 's';
  if (p.type === 9) return { kind: 'trace', text: 'It is a trace: it collects the signal at each step.' };
  if (p.route === 0 || p.route === 1) return { kind: 'flood', text: n ? `It had already been through ${n} repeater${s}.` : 'No repeater had passed it on yet: it came straight from the sender.' };
  return { kind: 'direct', text: n ? `It was following a set route, with ${n} repeater${s} still to go.` : 'It was on its last step, straight to its receiver.' };
}

// ---------- Help ----------
export const HELP = [
  ['Getting on the air', [
    ["I set up a node and nobody sees it", ["Frequency, bandwidth and spreading factor must match the mesh around you exactly. Pick the preset your local group uses, not just the one for your country: some areas use their own.", "Coding rate can differ. Radios read it from each packet.", "Check that the antenna is on tight and made for your band. Never transmit without one.", "Then send a flood advert. A phone node only announces itself when you tell it to.", "Test it on Reach > Test a node."]],
    ["What is an advert?", ["It is how a node says who it is: its name, its key and, if you choose, where it is.", "A zero-hop advert reaches only radios that hear you directly. A flood advert is passed on by repeaters.", "A repeater on current MeshCore firmware floods one about every 47 hours by itself, so a new one can take a day or two to show up everywhere unless you send one.", "Newer repeaters (1.16 and up) pass adverts on for 8 hops only, so far-away nodes may never see yours. Messages go farther."]],
    ["Which kind of node do I need?", ["Companion: the one you carry. It talks to your phone or computer, and does not pass on other people's packets.", "Repeater: passes packets on. Height matters more than power.", "Room server: keeps posts so people can read them later."]],
    ["A node I know stopped updating", ["Check its clock. MeshCore ignores an advert that isn't newer than the last one from that node, so a clock set to the past makes it look frozen.", "Phones set a companion's clock when they connect. A repeater needs its clock set after losing power, unless it has GPS or a clock chip."]],
  ]],
  ['Messages', [
    ["Did my message get there?", ["Direct messages get a receipt when the other radio has them. No receipt can also mean the receipt was lost on the way back.", "Channel messages never get receipts. The best signs are hearing a repeater pass it on, or observers reporting it."]],
    ['What does "no echo" mean?', ["Your repeater didn't hear another one pass its packet on. The packet may still have got through: the next repeater may hear you while you can't hear it.", "Follow the packet on Reach to see who really got it."]],
    ["Why did a direct message work before and not now?", ["The first message floods the mesh to find a way. After that it follows the saved route. If a repeater on it goes down, the message fails.", "By default the app tries again, then clears the route and floods to find a new one."]],
    ["My messages only go a short way", ["Ask your local group whether they use regions. Some repeaters only pass on packets that carry their region.", "If you use 2-byte or 3-byte path codes, repeaters older than MeshCore 1.14 drop your messages without a word. 1-byte codes work everywhere."]],
  ]],
  ['Reading the numbers', [
    ["Is a negative SNR bad?", ["No. LoRa can read signals weaker than the noise around them. What counts is how far you are above the limit for your spreading factor.", 'LIMITS', "Aim for 10 dB or more to spare, so rain, leaves or new noise don't cut the link."]],
    ["Why are so many packets dropped?", ["Most are copies. On a mesh with many repeaters you hear the same packet several times and pass it on once. That is how it should work.", "Worth a look: \"Airtime limit reached\", \"Repeating is off\" and \"No region on it\"."]],
    ["How many hops can a packet make?", ["Up to 64 with 1-byte path codes, 32 with 2-byte and 21 with 3-byte. Repeater owners can set lower limits."]],
    ["Why do some names have a question mark?", ["A packet lists repeaters by the first 1 to 3 bytes of their key. There are only 256 different 1-byte codes, so repeaters share them, and Scope marks its best guess."]],
    ["What do 1-byte, 2-byte and 3-byte path codes change?", ["Longer codes make routes clear, and leave room for fewer hops. The sender picks the size, not the repeater.", "Move up once most repeaters around you run MeshCore 1.14 or newer. Older ones drop packets with longer codes."]],
    ["The noise floor went up", ["Something nearby is making radio noise: a power supply, solar charger, LED light or another transmitter. Switch things off one at a time to find it.", "A filter helps when the noise comes from a strong transmitter on another frequency. It can't remove noise on your own frequency."]],
  ]],
];
