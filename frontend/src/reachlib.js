// Hoptics Reach — the sums behind the Reach page: who carried a packet, how far it got and what a test means.
// No imports and no page code, so other Hoptics dashboards can use this file as it is. Tested by tests/test_reachlib.mjs.

const RAD = Math.PI / 180;
export const placed = (p) => !!p && p.lat != null && p.lon != null && isFinite(p.lat) && isFinite(p.lon) && Math.abs(p.lat) <= 85 && Math.abs(p.lon) <= 180 && !(Math.abs(p.lat) < 0.01 && Math.abs(p.lon) < 0.01);
export function kmBetween(a, b) {
  if (!placed(a) || !placed(b)) return null;
  const s = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(s)));
}
export function bearing(a, b) {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD);
  return (Math.atan2(y, Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD)) / RAD + 360) % 360;
}

// Which repeater a path code means. `list` is [{name, lat, lon}] of the ones it could be; with more than one, the
// nearest to where the packet just was is taken and marked as a guess.
export function choose(list, sure, near) {
  if (!list?.length) return { name: '', lat: null, lon: null, guess: true };
  const at = list.filter(placed);
  const best = list.length === 1 || !at.length ? list[0] : placed(near) ? at.map((n) => [kmBetween(near, n), n]).sort((a, b) => a[0] - b[0])[0][1] : at[0];
  return { name: best.name || '', lat: placed(best) ? best.lat : null, lon: placed(best) ? best.lon : null, guess: !(sure && list.length === 1) };
}

// A packet's reports -> the tree of repeaters that carried it and the observers at its ends.
//   reports  [{o: observer key, n: name, s: snr, p: [hop codes]}]
//   look     (code) -> { list: [{name, lat, lon}], sure } for a hop code
//   seen     (observer key) -> { lat, lon, region } or null
//   me       this repeater's key in hex (any length from 6 digits), at = its { lat, lon }
//   origin   { name, lat, lon } when the sender is known (adverts)
export function follow({ reports, look, seen, me = '', at = null, origin = null }) {
  const kids = new Map(), size = (reports.find((r) => r.p.length)?.p[0].length || 0) / 2;
  const mine = size && me.length >= size * 2 ? me.slice(0, size * 2).toUpperCase() : null;
  const link = (a, b) => { if (!kids.has(a)) kids.set(a, new Set()); kids.get(a).add(b); };
  for (const r of reports) r.p.forEach((h, i) => link(i ? r.p[i - 1] : '', h));
  // shortest way to each repeater; every step of it is one that a report really showed
  const hops = [], by = new Map(), queue = [['', 0, null]];
  while (queue.length) {
    const [code, d, up] = queue.shift();
    for (const k of kids.get(code) || []) {
      if (by.has(k)) continue;
      const from = up || origin, it = look(k) || {};
      const n = { code: k, d: d + 1, up, me: k === mine, ...choose(it.list, it.sure, placed(from) ? from : at) };
      if (n.me && placed(at)) Object.assign(n, { lat: at.lat, lon: at.lon, guess: false });
      by.set(k, n); hops.push(n); queue.push([k, d + 1, placed(n) || !up ? n : { ...n, lat: up.lat, lon: up.lon }]);
    }
  }
  for (const n of hops) if (n.up) n.up = by.get(n.up.code);
  const obs = new Map();
  for (const r of reports) {
    const i = mine ? r.p.indexOf(mine) : -1;
    let o = obs.get(r.o);
    if (!o) { const s = seen?.(r.o) || {}; o = { key: r.o, name: r.n || r.o, region: s.region || '', lat: s.lat ?? null, lon: s.lon ?? null, path: null, via: null, direct: false, snr: null, n: 0 }; obs.set(r.o, o); }
    o.n += 1;
    if (!o.path || r.p.length < o.path.length) o.path = r.p;
    if (i >= 0 && (!o.via || r.p.length < o.via.length)) o.via = r.p;
    if (!r.p.length) { o.direct = true; if (r.s != null) o.snr = Math.max(o.snr ?? -99, r.s); }
  }
  const observers = [...obs.values()], from = placed(origin) ? origin : null, ref = from || (placed(at) ? at : null);
  for (const o of observers) o.km = kmBetween(ref, o);
  const first = hops.filter((n) => n.d === 1);
  const direct = [...first.map((n) => ({ name: n.name || n.code, km: from ? kmBetween(from, n) : null, guess: n.guess, snr: null })),
    ...observers.filter((o) => o.direct && !first.some((n) => n.name && n.name === o.name)).map((o) => ({ name: o.name, km: from ? o.km : null, guess: false, snr: o.snr }))];
  const sureKm = [...observers.map((o) => o.km), ...hops.filter((n) => !n.guess).map((n) => kmBetween(ref, n))].filter((k) => k != null);
  return { hops, by, observers, direct, first, mine: mine && by.has(mine) ? by.get(mine) : null, size,
    regions: [...new Set(observers.map((o) => o.region).filter((x) => x && x !== '?'))],
    depth: Math.max(0, ...hops.map((n) => n.d)), via: observers.filter((o) => o.via).length, farKm: sureKm.length ? Math.max(...sureKm) : null };
}

// Who picked up your own transmissions, from your repeater's packet log alone: it hears the next repeater pass the
// packet on, with your code in the path followed by theirs. Flood packets only (a direct one doesn't list who carried it).
export const pathOf = (v) => { let p = v; if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return []; } } return Array.isArray(p) ? p.map((x) => String(x).toUpperCase()).filter((x) => /^([0-9A-F]{2}){1,3}$/.test(x)).slice(0, 64) : []; };
// Did this packet start here? Something you wrote has no path in or out; one passed on for another node leaves with your
// code in its path. openHop stores no path in for either when the sender was heard directly.
export const sentHere = (p) => !!p.transmitted && !pathOf(p.original_path).length && !pathOf(p.forwarded_path).length;

export function sentLog(packets, me) {
  const out = new Map(), key = (p) => String(p.packet_hash || '').toUpperCase().slice(0, 16), flood = (p) => (p.route === 0 || p.route === 1) && p.type !== 9;
  const ME = String(me || '').toUpperCase();
  for (const p of packets) if (p.transmitted && flood(p) && key(p)) { const o = out.get(key(p)); if (!o || p.timestamp < o.t) out.set(key(p), { hash: key(p), t: p.timestamp, type: p.type, hopsIn: pathOf(p.original_path).length, own: sentHere(p), next: new Map(), copies: 0 }); }
  if (ME.length >= 2) for (const p of packets) {
    const e = !p.transmitted && out.get(key(p));
    if (!e) continue;
    const path = pathOf(p.original_path), at = path.findIndex((h) => ME.startsWith(h)), i = e.own ? -1 : at;   // yours starts here, so the first code picked it up from you
    if ((e.own ? at === 0 : i < 0) || i === path.length - 1) continue;
    e.copies += 1;
    const n = path[i + 1], was = e.next.get(n);
    e.next.set(n, { code: n, snr: i + 2 === path.length ? Math.max(was?.snr ?? -99, p.snr ?? -99) : was?.snr ?? null });
  }
  return [...out.values()].map((e) => ({ ...e, next: [...e.next.values()] })).sort((a, b) => b.t - a.t);
}

// The right-hand side of a sent packet's row: what your repeater heard back, then what the server knows.
//   names  who was heard passing it on    seen  { hops, obs, all } or null; all = the full lookup, not just the live count
export function sentWords(names, seen, canAsk) {
  const n = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`, far = !!seen && (seen.obs > 0 || seen.hops > 0);
  const known = !far ? '' : seen.all ? `${n(seen.hops, 'repeater')} carried it, ${n(seen.obs, 'observer')} heard it` : `${n(seen.obs, 'observer')} heard it so far`;
  if (names.length) return { main: names.join(', '), sub: known, ok: true };
  return far ? { main: 'Reached others, not heard back', sub: known, ok: true } : { main: 'Not heard back', sub: seen?.all ? 'no reports from observers' : canAsk ? 'tap to see who got it' : '', ok: false };
}

// The weakest signal LoRa can still read, in dB SNR, by spreading factor (Semtech SX1276/SX1262 datasheets).
export const SNR_LIMIT = { 5: -2.5, 6: -5, 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 };

// What a new-node test means, in plain words. f = follow(...) or null; local = { snr, hops } if this repeater heard it.
// beside = how many of those that heard it sit right next to it (your own other boards): they prove nothing about its reach.
export function testVerdict(f, { sf = 9, local = null, server = true, beside = 0 } = {}) {
  const tips = [], n = Math.max(0, (f?.direct.length || 0) - beside), limit = SNR_LIMIT[sf] ?? -12.5;
  const heard = n + (local && local.hops === 0 ? 1 : 0);
  if (!heard && !beside && !f?.observers.length && !f?.hops?.length && !local) {
    return { tone: 'bad', title: 'Nobody heard it', tips: ['Check that its frequency, bandwidth and spreading factor match your mesh exactly. (Coding rate can differ.)', 'Make sure the antenna is on tight, and is made for your band.', 'Send a flood advert, not a zero-hop one, then test again.',
      server ? 'It may still be getting out: only repeaters, and observers on your chosen server, can show up here.' : 'No server is set, so only your own repeater could show up here.'] };
  }
  const best = Math.max(-99, local?.hops === 0 && local.snr != null ? local.snr : -99, ...(f?.direct || []).map((d) => d.snr ?? -99));
  const near = best > -99 && best < limit + 3;
  if (near) tips.push(`The best direct signal was ${best.toFixed(1)} dB. SF${sf} stops working near ${limit} dB, so there is little to spare. Move the antenna higher or outside.`);
  if (beside && !heard) tips.push('Only radios right next to it heard it directly. Test it from where it will live, or raise the antenna.');
  if (heard === 1) tips.push('Only one radio heard it directly. If that one goes down, this node is cut off. A higher or clearer antenna spot usually finds a second.');
  if (f && f.size === 1) tips.push('It uses 1-byte path codes, which many repeaters share, so some names here are guesses. 2-byte codes make its routes clear (on a repeater: set path.hash.mode 1, MeshCore 1.14 or newer), but repeaters older than 1.14 drop them, so check with your local group first.');
  const tone = heard >= 3 && !near ? 'good' : 'warn';
  return { tone, title: heard >= 3 && !near ? 'Working well' : heard >= 2 && !near ? 'Getting out' : heard ? 'Getting out, barely' : beside ? 'Only heard right next to it' : 'Heard, but not directly by anyone we can name', tips };
}
// The one-line summary kept for comparing tests.
export const testLine = (f, local, beside = 0) => ({ direct: Math.max(0, (f?.direct.length || 0) - beside) + (local && local.hops === 0 ? 1 : 0), repeats: f?.hops.length || 0, observers: f?.observers.length || 0, km: f?.farKm ?? null });

// Who an advert is from, out of its payload (MeshCore's AdvertDataHelpers: key 32, time 4, signature 64, flags, fields, name).
export function readAdvert(hexs) {
  if (typeof hexs !== 'string' || hexs.length < 202 || hexs.length > 512 || hexs.length % 2 || !/^[0-9a-f]+$/i.test(hexs)) return null;
  const b = Uint8Array.from(hexs.match(/../g), (x) => parseInt(x, 16)), v = new DataView(b.buffer), fl = b[100];
  let i = 101, lat = null, lon = null;
  if (fl & 0x10) { if (b.length < i + 8) return null; lat = v.getInt32(i, true) / 1e6; lon = v.getInt32(i + 4, true) / 1e6; i += 8; }
  if (fl & 0x20) i += 2;
  if (fl & 0x40) i += 2;
  const name = fl & 0x80 && i < b.length ? new TextDecoder().decode(b.slice(i)).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 32) : '';
  return { key: hexs.slice(0, 64).toLowerCase(), name, lat, lon };
}
