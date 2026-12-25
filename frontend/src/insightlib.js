// Hoptics Insights — the sums behind the Insights page: airtime by packet type, before and after a change, the channels
// heard, and reading a trace. No page code, so other Hoptics dashboards can use it. Tested by tests/test_insightlib.mjs.
import { sha256 } from '../node_modules/@noble/hashes/esm/sha256.js';
import { hmac } from '../node_modules/@noble/hashes/esm/hmac.js';

// ---------- airtime ----------
// How long one packet of `len` bytes holds the channel, in ms: the Semtech formula as RadioLib (and so MeshCore) uses it.
export function radioOf({ spreading_factor: sf = 9, bandwidth: bw = 62500, coding_rate: cr = 5, preamble_length: pre = 17 } = {}) {
  cr = +cr || 5;
  return [Math.max(5, Math.min(12, Math.trunc(+sf) || 9)), +bw || 62500, cr < 5 ? cr + 4 : cr, +pre || 8];
}
export function airtimeMs(len, radio) {
  const [sf, bw, cr, pre] = radioOf(radio);
  const sym = 2 ** sf / bw, low = sym * 1000 >= 16;
  const bits = 8 * len + 16 - 4 * sf + (sf <= 6 ? 0 : 8) + 20;
  return (pre + (sf <= 6 ? 6.25 : 4.25) + 8 + Math.ceil(Math.max(bits, 0) / (low ? 4 * (sf - 2) : 4 * sf)) * cr) * sym * 1000;
}
// A running total that rows are added to page by page, so a day of packets never sits in memory at once.
export function airTally(from, to, radio, slots = 24) {
  const types = new Map(), step = (to - from) / slots, bins = Array.from({ length: slots }, () => new Map()), memo = new Map();
  const T = { from, to, step, types, bins, n: 0, heard: 0, sent: 0, copies: 0, oldest: to };
  T.add = (rows) => {
    for (const p of rows || []) {
      const t = +p?.timestamp; if (!(t >= from && t <= to)) continue;
      const len = Math.max(1, Math.min(512, +p.length || 32));
      if (!memo.has(len)) memo.set(len, airtimeMs(len, radio));
      const ms = memo.get(len), k = Number.isInteger(p.type) ? p.type : -1;
      const rx = !p.transmitted || p.rx_radio_id != null || !!(p.rssi || p.snr), used = (rx ? ms : 0) + (p.transmitted ? ms : 0);
      const e = types.get(k) || { type: k, n: 0, heard: 0, sent: 0, ms: 0 };
      e.n += 1; e.ms += used; if (rx) { e.heard += ms; T.heard += ms; } if (p.transmitted) { e.sent += ms; T.sent += ms; }
      types.set(k, e); T.n += 1; if (p.is_duplicate && rx) T.copies += ms; if (t < T.oldest) T.oldest = t;
      const b = bins[Math.min(slots - 1, Math.floor((t - from) / step))]; b.set(k, (b.get(k) || 0) + used);
    }
  };
  return T;
}
// The same total from what Scope's service added up on the Pi: {copies, types: [[type, n, heard, sent, [ms in each slot]]]}.
export function airFrom({ copies, types }, from, to, oldest = from) {
  const T = airTally(from, to, undefined, types[0]?.[4].length || 24); T.copies = copies; T.oldest = Math.max(from, oldest);
  for (const [type, n, heard, sent, slots] of types) {
    T.types.set(type, { type, n, heard, sent, ms: heard + sent }); T.n += n; T.heard += heard; T.sent += sent;
    slots.forEach((ms, i) => { if (ms) T.bins[i].set(type, ms); });
  }
  return T;
}
// `whole` is false when only the newest part of the window could be read; shares are then of that part.
export function airSum(T, whole = true) {
  const span = Math.max(1, T.to - (whole ? T.from : T.oldest)) * 1000, all = T.heard + T.sent;
  return { span: span / 1000, all, busy: all / span, heard: T.heard / span, sent: T.sent / span, copies: T.heard ? T.copies / T.heard : 0,
    types: [...T.types.values()].sort((a, b) => b.ms - a.ms).map((e) => ({ ...e, share: all ? e.ms / all : 0, count: T.n ? e.n / T.n : 0 })) };
}

// ---------- before and after ----------
export const DAY = 86400;
// Whole days on both sides of a change, so the same hours are compared. 0 days: too soon to tell.
export const changeWindow = (t, now) => { const days = Math.max(0, Math.min(7, Math.floor((now - t) / DAY))); return { days, from: t - days * DAY, to: t + days * DAY }; };
export const median = (v) => { const a = v.filter((x) => Number.isFinite(x)).sort((x, y) => x - y), m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };
// hourly rows [{timestamp, n, snr}] -> readings and average signal either side of t. The hour holding t is left out.
export function sides(rows, { from, to }, t) {
  const S = { a: { n: 0, sum: 0 }, b: { n: 0, sum: 0 } };
  for (const r of rows || []) {
    const n = +r?.n, s = r?.snr == null ? NaN : +r.snr, at = +r?.timestamp;
    if (!(n > 0) || !Number.isFinite(s) || !(at >= from && at < to) || (at <= t && at + 3600 > t)) continue;
    const x = at < t ? S.b : S.a; x.n += n; x.sum += s * n;
  }
  const f = (x) => ({ n: x.n, snr: x.n ? x.sum / x.n : null });
  return { before: f(S.b), after: f(S.a) };
}
// One neighbour can show up under a short and a long path code: add its rows up, weighted by readings.
export function mergePeers(list) {
  const by = new Map(), add = (x, y) => { const n = x.n + y.n; return { n, snr: n ? ((x.snr ?? 0) * x.n + (y.snr ?? 0) * y.n) / n : null }; };
  for (const p of list) { const o = by.get(p.id); by.set(p.id, o ? { ...o, guess: o.guess && p.guess, before: add(o.before, p.before), after: add(o.after, p.after) } : p); }
  return [...by.values()];
}
export const ENOUGH = 20;                              // readings on each side before a neighbour counts
export function compare(peers, noise) {
  const rows = peers.map((p) => { const b = p.before, a = p.after, ok = b.n >= ENOUGH && a.n >= ENOUGH; return { ...p, d: ok ? a.snr - b.snr : null, state: ok ? 'both' : b.n >= ENOUGH && !a.n ? 'lost' : a.n >= ENOUGH && !b.n ? 'new' : 'few' }; });
  const both = rows.filter((r) => r.d != null), d = median(both.map((r) => r.d)), lost = rows.filter((r) => r.state === 'lost').length, fresh = rows.filter((r) => r.state === 'new').length;
  const noisier = noise?.before != null && noise?.after != null ? noise.after - noise.before : null;
  let tone = 'c1', title = 'Not enough to compare yet';
  if (both.length >= 2) {
    if (d >= 1.5) { tone = 'good'; title = 'You hear better now'; } else if (d <= -1.5) { tone = 'warn'; title = 'You hear worse now'; } else title = 'About the same';
  }
  return { rows, both: both.length, d, lost, fresh, noisier, tone, title };
}

// ---------- channels ----------
const enc = new TextEncoder();
const PUBLIC = Uint8Array.from('8b3387e9c5cdea6ac9e5edbaa115cd72'.match(/../g), (x) => parseInt(x, 16));   // MeshCore's well-known Public channel
export const tidyChannel = (s) => { const n = String(s || '').trim().toLowerCase().replace(/^#/, ''); return /^[a-z0-9][a-z0-9-]{0,29}$/.test(n) ? `#${n}` : ''; };
// A hashtag channel's key is the start of the hash of its name, so knowing the name is enough to recognise it.
export function channelKey(name) {
  const secret = name === 'Public' ? PUBLIC : sha256(enc.encode(name)).slice(0, 16), pad = new Uint8Array(32);
  pad.set(secret); return { name, hash: sha256(secret)[0], pad };
}
export const KNOWN = ['Public', '#test', '#testing', '#bot', '#bots', '#ping', '#echo', '#chat', '#general', '#local', '#random', '#hello', '#mesh', '#meshcore', '#meshtastic', '#wardriving', '#ham', '#hamradio', '#aprs', '#emergency', '#sos', '#alert', '#alerts', '#weather', '#wx', '#news', '#repeater', '#repeaters', '#tech', '#dev', '#games', '#jokes', '#openbot', '#porchlight', '#noise', '#music', '#space', '#bikes', '#hiking', '#offgrid'];
// Group-text packets -> the channels they were on. Only the 2-byte check is tested; no message is ever decrypted.
export function channelsHeard(rows, names, { now, hours, pathOf = () => [] }) {
  const keys = names.map(channelKey), by = new Map(), seen = new Map(), from = now - hours * 3600;
  for (const p of rows || []) {
    const pl = typeof p?.payload === 'string' ? p.payload : '', t = +p?.timestamp, H = String(p?.packet_hash || '');
    if (p?.type !== 5 || !(t >= from) || pl.length < 38 || pl.length > 512 || pl.length % 2 || !/^[0-9a-f]+$/i.test(pl) || !H) continue;
    const old = seen.get(H);
    if (old) { old.copies += 1; continue; }
    const b = Uint8Array.from(pl.match(/../g), (x) => parseInt(x, 16)); if ((b.length - 3) % 16) continue;
    const k = keys.find((c) => { if (c.hash !== b[0]) return false; const m = hmac(sha256, c.pad, b.subarray(3)); return m[0] === b[1] && m[1] === b[2]; });
    const id = k ? k.name : `?${pl.slice(0, 2).toUpperCase()}`;
    const c = by.get(id) || { id, name: k?.name || '', code: pl.slice(0, 2).toUpperCase(), n: 0, copies: 0, last: 0, hops: [], slots: new Array(24).fill(0) };
    if (!by.has(id)) by.set(id, c);
    seen.set(H, c); c.n += 1; c.copies += 1; c.last = Math.max(c.last, t); c.hops.push((p.route === 0 || p.route === 1 ? pathOf(p.original_path) : []).length);
    c.slots[Math.min(23, Math.max(0, Math.floor(((t - from) / (now - from)) * 24)))] += 1;
  }
  return [...by.values()].map(({ hops, ...c }) => ({ ...c, hops: median(hops) })).sort((a, b) => b.n - a.n || b.last - a.last);
}

// ---------- trace ----------
export const traceBytes = (mode) => 1 << (mode === 1 || mode === 2 ? mode : 0);     // a trace names repeaters with 1, 2 or 4 bytes
export const thereAndBack = (codes) => [...codes, ...codes.slice(0, -1).reverse()];
// openHop's answer -> every radio step with the signal it arrived at. Middle steps come as signed bytes, in quarter dB.
export function traceLegs(r) {
  const path = (Array.isArray(r?.path) ? r.path : []).map((x) => String(x).replace(/^0x/i, '').toUpperCase()), raw = Array.isArray(r?.path_snrs) ? r.path_snrs : [];
  const db = (v) => { v = Number(v); return Number.isFinite(v) ? (v > 127 ? v - 256 : v) / 4 : null; };
  return path.slice(1).map((to, i) => ({ from: path[i], to, snr: i === path.length - 2 ? (Number.isFinite(r.snr_db) ? r.snr_db : db(raw[i])) : raw[i] == null ? null : db(raw[i]) }));
}
