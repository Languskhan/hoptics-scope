// Hoptics Chasqui in Scope: the repeater as a team command post. The same rules as the P4 Console's chasqui.cpp.
//
// In: the team's channel messages are read two ways, and each message counts once:
//   - from the repeater's packet feed, with the team key (chq_crypto.js): no companion link needed, nothing sent;
//   - from the companion chat, while Scope holds the link and the companion has the team channel.
// Out: only when you tap something, through the companion chat (chat.sendChannel), so every line also shows in the
// team chat with Message Detective. Gaps, as on the console: at least 3 s between team lines and 10 a minute, one roll
// call a minute, a position share at most every 20 s. No beacon: the command post is the repeater, which doesn't
// move. Its position is the repeater's location from openHop.
// The gaps belong to the plugin as a whole, not to one page, like the advert cooldown (chat.js): the recent send times
// are kept in Scope's openHop settings (chasqui_air), which every tab, browser and session reads and which survives a
// refresh. A page claims its send there before anything goes out and reads the claim back; if the record can't be
// read or written, nothing is sent. Tabs in one browser also take turns (Web Locks where the page has them) and
// reserve the send in localStorage first, synchronously.
// The team (name, key, button names) is kept in Scope's plugin settings, so every Scope screen on this repeater is
// the same command post. Anyone signed in to the openHop dashboard can read those settings, and so the team code.
// Runners, markers and the ops log are kept in this browser.
import { emitter, feed, saveConfig, api, PLUGIN_ID, geo, hops as hopList, randomId } from './core.js';
import { chat } from './chat.js';
import * as F from './chq_fmt.js';
import { teamKey, readTeamPacket, readTeamPayloadHex } from './chq_crypto.js';

const { CQ, ST } = F;
export const RUNNERS = 24, MARKS = 32, LOG = 300;
const GAP_MS = 3000, ROLL_GAP_MS = 60000, POS_GAP_MS = 20000, PER_MIN = 10, MIN_MS = 60000;
export const LG = { POS: 'pos', STAT: 'stat', HELP: 'help', ROLL: 'roll', ANS: 'ans', MARK: 'mark', REPORT: 'report', TEAM: 'team', CHAT: 'chat' };

export const chq = (() => {
  const bus = emitter();
  const s = {
    loaded: false, on: false, team: '', created: false, labels: Array(F.CHQ_LABELS).fill(''), rollSeq: 0, rollT: 0, mySt: ST.OK,
    chan: -1, chanErr: '', runners: [], marks: [], log: [], helpN: 0, helpAck: 0, home: null, ver: 0,
  };
  let key = null, tk = null, storeKey = '';
  const seen = new Map();                  // ts|from|text -> ms: each message counts once, whichever way it came
  const sent = [];                         // our own recent lines, so their echo from the feed isn't counted again
  let labelsDue = 0;
  const now = () => Math.floor(Date.now() / 1000);
  const bump = () => { s.ver++; bus.emit('change', s); persistSoon(); };
  const myName = () => chat.s.self?.name || chat.s.name || 'Scope';

  // ---------- this browser's copy of the picture ----------
  let persistT = 0;
  // saved at most 800 ms after a change (a busy team can't keep putting it off), and when the page goes away
  function persistSoon() { if (!persistT) persistT = setTimeout(() => { persistT = 0; persist(); }, 800); }
  addEventListener('pagehide', () => persist());
  function persist() {
    if (!storeKey) return;
    try { localStorage.setItem(storeKey, JSON.stringify({ v: 1, runners: s.runners, marks: s.marks, log: s.log.slice(0, LOG), helpAck: s.helpAck, helpN: s.helpN, seen: [...seen.keys()].slice(-400) })); } catch { /* full or blocked */ }
  }
  function restore() {
    s.runners = []; s.marks = []; s.log = []; s.helpAck = 0; s.helpN = 0;
    if (!storeKey) return;
    try {
      const j = JSON.parse(localStorage.getItem(storeKey) || 'null');
      if (!j || j.v !== 1) return;
      const str = (x, n) => F.clean(typeof x === 'string' ? x : '', n);
      const coord = (la, lo) => Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180;
      for (const r of (Array.isArray(j.runners) ? j.runners : []).slice(0, RUNNERS)) {
        if (!r || !str(r.name, 32)) continue;
        s.runners.push({ name: str(r.name, 32), st: Number.isInteger(r.st) && r.st >= 0 && r.st < 8 ? r.st : 0, help: !!r.help, me: !!r.me,
          hasPos: !!r.hasPos && coord(r.lat, r.lon), lat: +r.lat || 0, lon: +r.lon || 0, tPos: +r.tPos || 0, tSeen: +r.tSeen || 0,
          ansSeq: +r.ansSeq || 0, post: !!r.post, hops: +r.hops || 0, snr: Number.isFinite(r.snr) ? r.snr : null, note: str(r.note, F.CHQ_NOTE), via: str(r.via, 12) });
      }
      for (const m of (Array.isArray(j.marks) ? j.marks : []).slice(0, MARKS)) {
        if (!m || !F.idOk(m.id) || !(m.kind >= 0 && m.kind < F.CHQ_MK.length) || !coord(m.lat, m.lon)) continue;
        s.marks.push({ owner: str(m.owner, 32), id: m.id, kind: m.kind, lat: m.lat, lon: m.lon, label: str(m.label, 25), t: +m.t || 0, mine: !!m.mine });
      }
      for (const e of (Array.isArray(j.log) ? j.log : []).slice(0, LOG)) {
        if (!e || !Object.values(LG).includes(e.kind)) continue;
        s.log.push({ t: +e.t || 0, kind: e.kind, who: str(e.who, 32), text: str(e.text, 160), via: str(e.via, 12), hops: +e.hops || 0, snr: Number.isFinite(e.snr) ? e.snr : null });
      }
      s.helpAck = +j.helpAck || 0; s.helpN = Math.max(+j.helpN || 0, s.helpAck);
      // what was already counted: a reload reads the same recent packets again, and must not count them twice
      for (const k of (Array.isArray(j.seen) ? j.seen : []).slice(-400)) if (typeof k === 'string' && k.length < 400) seen.set(k, Date.now());
    } catch { /* damaged: start clean */ }
  }

  // ---------- the team, from the plugin settings ----------
  function applyTeam(c) {
    const k = c && typeof c === 'object' ? F.fromHex(c.key) : null, t = c ? F.teamName(c.team) : null;
    if (!k || k.length !== 16 || !t) {
      if (s.on) { s.on = false; s.team = ''; key = tk = null; storeKey = ''; s.chan = -1; s.runners = []; s.marks = []; s.log = []; }
      s.loaded = true; bump(); return;
    }
    const same = s.on && s.team === t && key && F.toHex(key) === F.toHex(k);
    s.on = true; s.team = t; s.created = !!c.created;
    const lab = F.parse(F.makeLabels(Array.isArray(c.labels) ? c.labels.map((x) => (typeof x === 'string' ? x : '')) : []));   // checked as if from the air
    s.labels = lab ? lab.labels : Array(F.CHQ_LABELS).fill('');
    s.rollSeq = Number.isInteger(c.roll_seq) && c.roll_seq >= 0 && c.roll_seq <= 999 ? c.roll_seq : 0;
    s.rollT = Number.isInteger(c.roll_t) ? c.roll_t : 0;
    s.mySt = Number.isInteger(c.my_st) && (c.my_st === ST.HELP || F.stOffered(s.labels, c.my_st)) ? c.my_st : ST.OK;
    if (!same) {
      key = k; tk = teamKey(k); storeKey = `hoptics.scope.chq.${F.toHex(tk.key.slice(0, 4))}.${tk.hash}`;
      seen.clear(); restore(); s.chan = -1; catchUp();
    }
    s.loaded = true; bump(); findChan();
  }
  async function load() {
    try { const r = await api(`/api/plugins/settings?id=${PLUGIN_ID}`); applyTeam(r?.config?.chasqui); } catch { s.loaded = true; bump(); }
  }
  function saveTeam(patch = {}) {
    const c = s.on ? { team: s.team, key: F.toHex(key), created: s.created, labels: s.labels, roll_seq: s.rollSeq, roll_t: s.rollT, my_st: s.mySt, ...patch } : null;
    return saveConfig({ chasqui: c }, { restart: false });
  }

  // ---------- the team channel on the companion ----------
  let finding = false;
  async function findChan(add = false) {
    if (!s.on || chat.s.status !== 'online' || finding) { if (chat.s.status !== 'online') s.chan = -1; return s.chan; }
    finding = true;
    try { const i = await chat.teamChannel(s.team, key, { add }); s.chan = i; s.chanErr = ''; chat.s.teamName = i >= 0 ? s.team : ''; }
    catch (e) { s.chan = -1; s.chanErr = e?.message || String(e); }
    finally { finding = false; bump(); }
    return s.chan;
  }
  // looked up once per companion connection; it's only added when you ask (create, join, or the Add button)
  let checked = false;
  chat.on('change', () => {
    if (!s.on) return;
    if (chat.s.status !== 'online') { checked = false; if (s.chan >= 0 || s.chanErr) { s.chan = -1; s.chanErr = ''; bump(); } return; }
    if (!checked && !finding && chat.s.channels.length) { checked = true; findChan(); }
    else if (s.chan >= 0 && !finding && !chat.s.channels.some((c) => c.idx === s.chan && c.name === s.team)) { s.chan = -1; bump(); }
  });

  // ---------- log, roster, markers ----------
  function log(kind, who, text, extra = {}) {
    s.log.unshift({ t: extra.t || now(), kind, who: F.clean(who, 32), text: F.clean(text, 160), via: extra.via || '', hops: extra.hops || 0, snr: extra.snr ?? null });
    if (s.log.length > LOG) s.log.length = LOG;
  }
  function runner(name, make = true) {
    let r = s.runners.find((x) => x.name === name);
    if (r || !make || !name) return r || null;
    if (s.runners.length >= RUNNERS) {                                 // full: the longest-silent runner who isn't calling for help goes
      let k = -1, old = Infinity;
      s.runners.forEach((x, i) => { if (!x.help && !x.me && x.tSeen < old) { old = x.tSeen; k = i; } });
      if (k < 0) return null;
      s.runners.splice(k, 1);
    }
    r = { name, st: ST.OK, help: false, me: false, hasPos: false, lat: 0, lon: 0, tPos: 0, tSeen: 0, ansSeq: 0, hops: 0, snr: null, note: '', via: '' };
    s.runners.push(r);
    return r;
  }
  function me() { const r = runner(myName()); if (r) r.me = true; return r; }
  function markPut(owner, id, kind, lat, lon, label, mine) {
    let i = s.marks.findIndex((m) => m.owner === owner && m.id === id);
    if (i < 0) {
      if (s.marks.length >= MARKS) { let old = Infinity; s.marks.forEach((m, j) => { if (m.t < old) { old = m.t; i = j; } }); s.marks.splice(i, 1); }
      i = s.marks.length; s.marks.push(null);
    }
    s.marks[i] = { owner, id, kind, lat, lon, label: F.clean(label, 25), t: now(), mine };
  }
  function markDel(owner, id) { const i = s.marks.findIndex((m) => m.owner === owner && m.id === id); if (i >= 0) s.marks.splice(i, 1); }

  // ---------- incoming ----------
  // ts: the sender's clock (only to tell repeats apart: a radio without GPS time can be hours off). heard: when this
  // repeater received it (the feed's own time), or now. Ages and the log use `heard`, as the console uses its own clock.
  function ingest({ ts, from, text, hops = 0, snr = null, via, heard = 0 }) {
    if (!s.on || !from || typeof text !== 'string') return;
    from = F.clean(from, 32); if (!from) return;
    const k = `${ts}|${from}|${text}`, t = Date.now();
    if (seen.has(k)) return;
    seen.set(k, t);
    if (seen.size > 2000) for (const [x, at] of seen) if (t - at > 3600e3 || seen.size > 1500) seen.delete(x); else break;
    // our own line coming back (from the feed, when the companion sends through this repeater)
    const mine = from === myName() && sent.findIndex((x) => x.text === text && t - x.at < 180e3);
    if (mine !== false && mine >= 0) { sent.splice(mine, 1); return; }
    const m = F.parse(text), at = heard > 0 && heard <= now() + 60 ? Math.floor(heard) : now(), x = { t: at, via, hops, snr };
    if (!m) { log(LG.CHAT, from, text, x); bump(); return; }
    const r = runner(from);
    if (!r) return;
    r.tSeen = at; r.hops = hops; r.snr = snr; r.via = via;
    if (m.hasPos && m.type !== CQ.MARK) { r.hasPos = true; r.lat = m.lat; r.lon = m.lon; r.tPos = at; }
    const p = m.hasPos ? F.ll(m.lat, m.lon) : '';
    const name = (st) => F.stName(s.labels, st);
    switch (m.type) {
      case CQ.POS: r.st = m.st; r.help = m.st === ST.HELP; log(LG.POS, from, `Position ${p}, ${name(m.st)}`, x); break;
      case CQ.STAT: r.st = m.st; r.help = m.st === ST.HELP; r.note = m.note; log(LG.STAT, from, `Status ${name(m.st)}${m.note ? `: ${m.note}` : ''}`, x); break;
      case CQ.HELP:
        r.st = ST.HELP; r.help = true; r.note = m.note; s.helpN++;
        log(LG.HELP, from, `NEEDS HELP${p ? ` at ${p}` : ' (no position)'}${m.note ? `: ${m.note}` : ''}`, x);
        if (now() - at < 600) bus.emit('help', { name: from, note: m.note, hasPos: m.hasPos, lat: m.lat, lon: m.lon });   // an old call read again: no alarm
        break;
      case CQ.ROLL:                                                    // another command post (a console, another Scope): its roll call
        r.post = true;                                                 // a command post: not counted as a runner who didn't answer
        if (m.seq !== s.rollSeq) { s.rollSeq = m.seq; s.rollT = at; saveTeam().catch(() => {}); }   // is the one runners answer now; ours go on from it
        log(LG.ROLL, from, `Roll call #${m.seq}`, x); break;
      case CQ.ANS: r.st = m.st; r.help = m.st === ST.HELP; r.ansSeq = m.seq; log(LG.ANS, from, `Answered roll call #${m.seq}: ${name(m.st)}`, x); break;
      case CQ.MARK: markPut(from, m.id, m.kind, m.lat, m.lon, m.note, false); log(LG.MARK, from, `Marker ${F.CHQ_MK[m.kind]} ${p}${m.note ? ` ${m.note}` : ''}`, x); break;
      case CQ.UNMARK: markDel(from, m.id); log(LG.MARK, from, 'Removed a marker', x); break;
      case CQ.REPORT: log(LG.REPORT, from, `${F.CHQ_RP[m.kind]} report: ${m.note}`, x); break;
      case CQ.LABELS:                                                  // only the team's creator sets them, as on the console
        if (s.created) log(LG.TEAM, from, 'Sent status button names: ignored (this command post sets them)', x);
        else { s.labels = m.labels; if (!F.stOffered(s.labels, s.mySt) && s.mySt !== ST.HELP) s.mySt = ST.OK; saveTeam().catch(() => {}); log(LG.TEAM, from, `Status button names: ${F.describe(m).replace('[Chasqui] Status buttons: ', '')}`, x); }
        break;
    }
    bump();
  }
  // openHop's live feed carries the whole packet (raw_packet) and its payload; its packet history only the payload.
  // The payload is all that's needed; the hop count then comes from openHop's own path list.
  function fromPacket(p) {
    if (!tk || p?.type !== 5) return;
    let g = typeof p.payload === 'string' ? readTeamPayloadHex(p.payload, tk) : null;
    if (g) { const n = hopList(p.original_path, p.path_hash_size).length; g.hops = p.route === 1 || p.route === 0 ? n : 0; }
    else if (p.raw_packet) g = readTeamPacket(String(p.raw_packet), tk);
    if (g) ingest({ ts: g.ts, from: g.from, text: g.text, hops: g.hops, snr: Number.isFinite(p.snr) ? p.snr : null, via: 'repeater', heard: Number(p.timestamp) || 0 });
  }
  function catchUp() { for (const p of [...(feed.state.packets || [])].reverse()) fromPacket(p); }   // the feed keeps the last few hundred
  feed.on('packet', fromPacket);
  feed.on('seed', catchUp);                                            // the packets the repeater heard before this page opened
  chat.on('incoming', (m) => {
    if (s.chan < 0 || m.k !== chat.key.ch(s.chan)) return;
    ingest({ ts: m.t, from: m.from, text: m.text, hops: typeof m.hops === 'number' ? m.hops : 0, snr: Number.isFinite(m.snr) ? m.snr : null, via: 'companion' });
  });

  // ---------- outgoing: one send budget for the whole plugin ----------
  // { id, times: the last sends (ms, at most PER_MIN), roll: last roll call, pos: last position share }
  const AIR_KEY = 'hoptics.scope.chq.air', AIR_LOCK = 'hoptics.scope.chasqui';
  const EMPTY = Object.freeze({ id: '', times: [], roll: 0, pos: 0 });
  const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
  const airOf = (x) => (x && typeof x === 'object'
    ? { id: typeof x.id === 'string' ? x.id : '', times: (Array.isArray(x.times) ? x.times.map(num).filter(Boolean) : []).sort((a, b) => a - b).slice(-PER_MIN), roll: num(x.roll), pos: num(x.pos) }
    : null);
  const localAir = () => { try { return airOf(JSON.parse(localStorage.getItem(AIR_KEY) || 'null')) || EMPTY; } catch { return EMPTY; } };
  const setLocalAir = (a) => { try { localStorage.setItem(AIR_KEY, JSON.stringify(a)); } catch { /* storage may be blocked */ } };
  const readAir = async () => airOf((await api(`/api/plugins/settings?id=${PLUGIN_ID}`))?.config?.chasqui_air) || EMPTY;
  const withLock = (fn) => (globalThis.navigator?.locks?.request ? globalThis.navigator.locks.request(AIR_LOCK, fn) : fn());
  let air = EMPTY;                                                     // the shared record as this page last saw it
  const merge = (...xs) => ({ id: '', times: [...new Set(xs.flatMap((a) => a.times))].sort((a, b) => a - b).slice(-PER_MIN), roll: Math.max(...xs.map((a) => a.roll)), pos: Math.max(...xs.map((a) => a.pos)) });
  // ms to wait before a line of this kind ('line', 'roll' or 'pos'), and why. A time from a clock a little fast in
  // another browser counts as now; one more than a minute ahead can't be real and is ignored, so a wrong clock can't
  // hold the team off for longer than the gaps themselves.
  const live = (x, t) => (x > t + MIN_MS ? 0 : Math.min(x, t));
  function waitOf(a, kind, t = Date.now()) {
    const c = (x) => live(x, t), times = a.times.map(c).filter((x) => x && t - x < MIN_MS).sort((x, y) => x - y);
    let w = times.length ? GAP_MS - (t - times.at(-1)) : 0, why = 'Slow down';
    if (times.length >= PER_MIN) w = Math.max(w, MIN_MS - (t - times[times.length - PER_MIN]));
    if (kind === 'roll' && c(a.roll) && ROLL_GAP_MS - (t - c(a.roll)) > w) { w = ROLL_GAP_MS - (t - c(a.roll)); why = 'One roll call a minute'; }
    if (kind === 'pos' && c(a.pos) && POS_GAP_MS - (t - c(a.pos)) > w) { w = POS_GAP_MS - (t - c(a.pos)); why = 'Position sent a moment ago'; }
    return { w: Math.max(0, w), why };
  }
  const NO_RECORD = "Scope couldn't check the team's send limits with openHop, so nothing was sent. Try again in a moment.";
  const slow = ({ w, why }) => `${why}: ${Math.ceil(w / 1000)} s`;
  const after = (a, kind, t) => ({ id: randomId(), times: [...a.times.map((x) => live(x, t)).filter((x) => x && t - x < MIN_MS), t].sort((x, y) => x - y).slice(-PER_MIN),
    roll: kind === 'roll' ? t : live(a.roll, t), pos: kind === 'pos' ? t : live(a.pos, t) });
  function claim(kind) {
    // this browser first, synchronously, so two tabs can't both start
    const t0 = Date.now(), before = localAir(), here = waitOf(merge(before, air), kind, t0);
    if (here.w) return Promise.resolve({ text: slow(here) });
    const held = after(merge(before, air), kind, t0);
    setLocalAir(held);
    const undo = () => { if (localAir().id === held.id) setLocalAir(before); };
    return withLock(async () => {
      let shared;
      try { shared = await readAir(); } catch { undo(); return { text: NO_RECORD }; }
      air = shared;
      const t = Date.now(), all = merge(shared, before), wt = waitOf(all, kind, t);
      if (wt.w) { undo(); return { text: slow(wt) }; }
      const mine = after(all, kind, t);
      try {
        await saveConfig({ chasqui_air: mine }, { restart: false });
        const back = await readAir();
        air = back;
        if (back.id !== mine.id) { undo(); return { text: 'Another Scope screen just sent to the team. Try again in a moment.' }; }
      } catch { undo(); return { text: NO_RECORD }; }
      setLocalAir(mine);
      return { ok: true };
    });
  }
  function linkWhy() {
    if (!s.on) return 'Join or create a team first.';
    if (chat.s.status !== 'online') return 'Connect the companion to send (Chat). Listening works without it.';
    if (s.chan < 0) return s.chanErr || 'The team channel is being set up on the companion. Try again in a moment.';
    return '';
  }
  function canSend(kind = 'line') {
    const link = linkWhy();
    if (link) return link;
    const wt = waitOf(merge(air, localAir()), kind);
    return wt.w ? slow(wt) : '';
  }
  // every team line goes through here: limits claimed plugin-wide first, then one channel send, never retried
  async function send(text, kind = 'line') {
    const why = canSend(kind);
    if (why) return { ok: false, text: why };
    const c = await claim(kind);
    if (!c.ok) return { ok: false, text: c.text };
    const again = linkWhy();                                           // the link may have changed while claiming
    if (again) return { ok: false, text: again };
    sent.push({ text, at: Date.now() }); if (sent.length > 30) sent.shift();
    const m = await chat.sendChannel(s.chan, text);
    if (!m || m.stage === 'failed') return { ok: false, text: m?.err ? `Not sent: ${m.err}.` : 'Not sent: the companion link closed.' };
    return { ok: true };
  }
  const home = () => (s.home && Number.isFinite(s.home.lat) && Number.isFinite(s.home.lon) && (s.home.lat || s.home.lon) ? [s.home.lat, s.home.lon] : null);
  async function setStatus(st, note = '') {
    if (st !== ST.HELP && !F.stOffered(s.labels, st)) return { ok: false, text: 'Not a status.' };
    const r = await send(F.makeStat(st, note));
    if (!r.ok) return r;
    s.mySt = st; saveTeam().catch(() => {});
    const m = me(); if (m) { m.st = st; m.help = st === ST.HELP; m.tSeen = now(); }
    log(LG.STAT, 'You', `Status ${F.stName(s.labels, st)}`); bump(); return r;
  }
  async function help(note = '') {
    const r = await send(F.makeHelp(home(), note));
    if (!r.ok) return r;
    s.mySt = ST.HELP; saveTeam().catch(() => {});
    const m = me(); if (m) { m.st = ST.HELP; m.help = true; m.tSeen = now(); }
    log(LG.HELP, 'You', 'Sent NEED HELP'); bump(); return r;
  }
  async function sharePos() {
    const h = home();
    if (!h) return { ok: false, text: 'Set the repeater location in openHop first.' };
    const r = await send(F.makePos(h[0], h[1], s.mySt), 'pos');
    if (!r.ok) return r;
    const m = me(); if (m) { Object.assign(m, { hasPos: true, lat: h[0], lon: h[1], tPos: now(), tSeen: now(), st: s.mySt }); }
    log(LG.POS, 'You', 'Shared the repeater position'); bump(); return r;
  }
  async function roll() {
    const seq = (s.rollSeq % 999) + 1;
    const r = await send(F.makeRoll(seq), 'roll');
    if (!r.ok) return r;
    s.rollSeq = seq; s.rollT = now();
    if (s.labels.some(Boolean)) labelsDue = Date.now();                // the names follow, 3 s later, for late joiners
    saveTeam().catch(() => {});
    log(LG.ROLL, 'You', `Roll call #${seq}`); bump(); return r;
  }
  async function setLabels(labels) {
    if (!s.created) return { ok: false, text: 'The command post that created the team sets the button names.' };
    const line = F.makeLabels(labels), m = F.parse(line);
    if (!m) return { ok: false, text: 'Names: up to 10 letters, numbers or spaces each, no |, no space at the ends.' };
    const r = await send(line);
    if (!r.ok) return r;
    s.labels = m.labels; labelsDue = 0;
    if (!F.stOffered(s.labels, s.mySt) && s.mySt !== ST.HELP) s.mySt = ST.OK;
    saveTeam().catch(() => {});
    log(LG.TEAM, 'You', 'Sent the status button names'); bump(); return r;
  }
  async function mark(kind, lat, lon, label = '') {
    if (!(kind >= 0 && kind < F.CHQ_MK.length) || !(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return { ok: false, text: 'Bad marker.' };
    const A = '0123456789abcdefghijklmnopqrstuvwxyz'; let id = '';
    for (let tries = 0; tries < 25; tries++) {
      const b = crypto.getRandomValues(new Uint8Array(3)); id = Array.from(b, (x) => A[x % 36]).join('');
      if (!s.marks.some((m) => m.mine && m.id === id)) break;
    }
    const r = await send(F.makeMark(id, kind, lat, lon, label));
    if (!r.ok) return r;
    markPut(myName(), id, kind, lat, lon, label, true);
    log(LG.MARK, 'You', `Marker ${F.CHQ_MK[kind]}${label ? ` ${F.clean(label, 25)}` : ''}`); bump(); return r;
  }
  async function unmark(id) {
    const m = s.marks.find((x) => x.mine && x.id === id);
    if (!m) return { ok: false, text: 'Only markers you placed can be removed.' };
    const r = await send(F.makeUnmark(id));
    if (!r.ok) return r;
    markDel(m.owner, id); log(LG.MARK, 'You', 'Removed a marker'); bump(); return r;
  }
  // plain chat to the team (not a Chasqui line), with the same gaps
  async function chatTo(text) {
    const t = String(text || '').trim();
    if (!t || t[0] === '^') return { ok: false, text: 'Type a message (not starting with ^).' };
    const r = await send(F.clean(t, 141));
    if (r.ok) { log(LG.CHAT, 'You', t); bump(); }
    return r;
  }
  async function report(kind, text) {
    if (!(kind >= 0 && kind < F.CHQ_RP.length) || !String(text || '').trim()) return { ok: false, text: 'Type the report first.' };
    const r = await send(F.makeReport(kind, text));
    if (!r.ok) return r;
    log(LG.REPORT, 'You', `${F.CHQ_RP[kind]} report sent`); bump(); return r;
  }
  setInterval(() => { if (!document.hidden) load(); }, 60000);        // a team made or left on another Scope screen
  setInterval(() => {                                                  // the names after a roll call, once the 3 s gap allows
    if (labelsDue && Date.now() - labelsDue >= GAP_MS && !canSend()) {
      labelsDue = 0;
      send(F.makeLabels(s.labels)).then((r) => { if (r.ok) { log(LG.TEAM, 'You', 'Sent the status button names again'); bump(); } });
    }
  }, 1000);

  // ---------- team: create, join, leave ----------
  async function begin(team, k, created) {
    const t = F.teamName(team);
    if (!t) return { ok: false, text: 'Team name: 1 to 23 characters, not starting with #.' };
    if (s.on) return { ok: false, text: 'Leave the current team first.' };
    try { await saveConfig({ chasqui: { team: t, key: F.toHex(k), created, labels: Array(F.CHQ_LABELS).fill(''), roll_seq: 0, roll_t: 0, my_st: ST.OK } }, { restart: false }); }
    catch (e) { return { ok: false, text: `Could not save the team: ${e?.message || e}` }; }
    applyTeam({ team: t, key: F.toHex(k), created, labels: [], roll_seq: 0, my_st: ST.OK });   // catches up on what the feed already heard
    log(LG.TEAM, 'You', `${created ? 'Created' : 'Joined'} team "${t}" on this repeater`); bump();
    if (chat.s.status === 'online') findChan(true);
    return { ok: true };
  }
  const create = (team) => begin(team, crypto.getRandomValues(new Uint8Array(16)), true);
  function join(team, code) {
    const k = F.codeParse(code);
    if (!k) return Promise.resolve({ ok: false, text: "That isn't a team code (26 characters, like 7QK2-...)." });
    return begin(team, k, false);
  }
  async function addToCompanion() { const i = await findChan(true); return i >= 0 ? { ok: true } : { ok: false, text: s.chanErr || 'Could not add the team channel.' }; }
  async function leave({ fromCompanion = true } = {}) {
    if (!s.on) return { ok: true };
    let note = '';
    if (fromCompanion && chat.s.status === 'online') {
      try { await chat.dropTeamChannel(s.team, key); } catch (e) { note = ` The companion kept its team channel: ${e?.message || e}`; }
    }
    try { await saveConfig({ chasqui: null }, { restart: false }); } catch (e) { return { ok: false, text: `Could not leave: ${e?.message || e}` }; }
    try { localStorage.removeItem(storeKey); } catch { /* ignore */ }
    chat.s.teamName = '';
    applyTeam(null);
    return { ok: true, text: note };
  }
  function code() { return s.on ? { code: F.codeMake(key), hex: F.toHex(key), name: s.team } : null; }
  function ackHelp() { s.helpAck = s.helpN; bump(); persist(); }
  function setHome(lat, lon) { if (Number.isFinite(lat) && Number.isFinite(lon)) s.home = { lat, lon }; }
  function distTo(r) { const h = home(); return h && r.hasPos ? geo(h[0], h[1], r.lat, r.lon) : null; }
  function runners() {
    return [...s.runners].sort((a, b) => (b.help - a.help) || (b.tSeen - a.tSeen));
  }
  function exportLog() {
    // quoted, and a cell that a spreadsheet would run as a formula (= + - @, tab, return) gets a leading ' (CSV injection)
    const q = (x) => { let v = String(x ?? ''); if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`; return `"${v.replace(/"/g, '""')}"`; };
    const rows = [['time_utc', 'who', 'kind', 'text', 'heard_by', 'hops', 'snr_db'].join(',')];
    for (const e of [...s.log].reverse()) rows.push([new Date(e.t * 1000).toISOString(), q(e.who), e.kind, q(e.text), e.via, e.hops || '', e.snr ?? ''].join(','));
    return rows.join('\n') + '\n';
  }
  const wait_ = (kind = 'line') => Math.ceil(waitOf(merge(air, localAir()), kind).w / 1000);

  return { s, on: bus.on, load, create, join, leave, code, addToCompanion, setStatus, help, sharePos, roll, setLabels, mark, unmark, report, chat: chatTo,
    canSend, wait: wait_, ackHelp, setHome, distTo, runners, exportLog, ingest, findChan };
})();
