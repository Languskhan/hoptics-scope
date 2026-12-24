// Hoptics Scope — companion chat over openHop's /ws/companion_frame, with Message Detective.
import Connection from '../node_modules/@liamcottle/meshcore.js/src/connection/connection.js';
import Constants from '../node_modules/@liamcottle/meshcore.js/src/constants.js';
import BufferWriter from '../node_modules/@liamcottle/meshcore.js/src/buffer_writer.js';
import { parse as chqParse, describe as chqDescribe } from './chq_fmt.js';
import { h, clear, icon, api, token, wsUrl, feed, hex, clock, emitter, prefs, service, saveConfig, randomId, PLUGIN_ID } from './core.js';

// Only these companion commands may leave the page. Key export/import, reboot,
// radio/tx changes, CLI and raw data are refused here, whatever code asks.
const ALLOWED = new Set([1, 2, 3, 4, 5, 7, 10, 13, 22, 31, 36, 56]);
// Writing a channel (32) is allowed for one thing only: adding or removing the Chasqui team channel. The exact frame
// is armed just before it is sent (armChannelWrite) and used once, so no other code can write any channel slot.
const CMD_SET_CHANNEL = 32;
const CHANNEL_TIMEOUT = 10000;
const MAX_TEXT = 160;          // MeshCore's text limit, in bytes; on a channel your name counts too
const MAX_MSGS = 300;          // per conversation, in memory only
const MAX_FRAME = 4096;
const HIST_PAGE = 500;         // openHop's largest page of message history
const HIST_PAGES = 40;         // how far back to look, newest first (40 pages = 20,000 messages)
const enc = new TextEncoder();
const ADVERT_WAIT = { zero: 10, flood: 60 };   // seconds before the next advert, so a busy finger can't spam the mesh
const ADVERT_TIMEOUT = 30000;                  // openHop answers once it has transmitted, which can wait on a busy channel

class WsFrameConnection extends Connection {
  constructor(url) {
    super();
    this.chanWrite = null;
    this.buf = new Uint8Array(0);
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.onopen = () => this.onConnected();
    this.ws.onclose = (ev) => { this.closeCode = ev.code; this.closeReason = ev.reason; this.onDisconnected(); };
    this.ws.onerror = () => {};
    this.ws.onmessage = (ev) => { if (ev.data instanceof ArrayBuffer) this.onBytes(new Uint8Array(ev.data)); };
  }
  onBytes(chunk) {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf); merged.set(chunk, this.buf.length);
    let b = merged;
    while (b.length >= 3) {
      const type = b[0];
      if (type !== 0x3e && type !== 0x3c) { b = b.subarray(1); continue; }
      const len = b[1] | (b[2] << 8);
      if (!len || len > MAX_FRAME) { b = b.subarray(1); continue; }
      if (b.length < 3 + len) break;
      const frame = b.slice(3, 3 + len);
      b = b.subarray(3 + len);
      try { this.onFrameReceived(frame); } catch (e) { console.warn('frame', e); }
    }
    this.buf = b.length > 16384 ? new Uint8Array(0) : b.slice();
  }
  async sendToRadioFrame(data) {
    const u8 = Uint8Array.from(data);
    if (u8[0] === CMD_SET_CHANNEL) {
      const w = this.chanWrite; this.chanWrite = null;
      if (!w || w.length !== u8.length || w.some((b, i) => b !== u8[i])) throw new Error('Blocked companion command 32');
    } else if (!ALLOWED.has(u8[0])) throw new Error(`Blocked companion command ${u8[0]}`);
    if (this.ws.readyState !== 1) throw new Error('Companion link is not open');
    const out = new Uint8Array(3 + u8.length);
    out[0] = 0x3c; out[1] = u8.length & 0xff; out[2] = (u8.length >> 8) & 0xff; out.set(u8, 3);
    this.ws.send(out);
  }
  async close() { try { this.ws.close(1000, 'bye'); } catch { /* ignore */ } }
  // the one channel write that may follow (see CMD_SET_CHANNEL), built the way meshcore.js builds it
  armChannelWrite(idx, name, secret) {
    const d = new BufferWriter(); d.writeByte(CMD_SET_CHANNEL); d.writeByte(idx); d.writeCString(name, 32); d.writeBytes(secret);
    this.chanWrite = d.toBytes();
  }
}
const sameBytes = (a, b) => a && b && a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- chat model ----------
export const chat = (() => {
  const bus = emitter();
  const s = { status: 'off', error: '', companions: [], name: '', self: null, channels: [], contacts: [], convos: new Map(), active: null, unread: new Map(), hist: '', watching: 0, teamName: '' };
  // Each companion keeps its own conversations: channel 0 on one is not channel 0 on another.
  const stores = new Map();
  const store = (name) => { if (!stores.has(name)) stores.set(name, { convos: new Map(), unread: new Map(), top: null, low: 0, pages: 0, loading: null }); return stores.get(name); };
  let conn = null;
  const key = { ch: (i) => `c:${i}`, dm: (pk) => `d:${pk}` };

  function convo(k, st = store(s.name)) { if (!st.convos.has(k)) st.convos.set(k, []); return st.convos.get(k); }
  function add(k, m, st = store(s.name)) {
    const list = convo(k, st);
    // openHop's history may have delivered this one already: count it as new, but show it once
    const twin = m.mine ? null : list.find((x) => x.hid && !x.live && !x.mine && x.t === m.t && x.text === m.text);
    if (twin) twin.live = true;
    else { m.at = Date.now() / 1000; list.push(m); if (list.length > MAX_MSGS) list.shift(); }
    // read only if this conversation is open on a page someone is on
    if (!m.mine && (k !== s.active || !s.watching)) st.unread.set(k, (st.unread.get(k) || 0) + 1);
    if (!m.mine) bus.emit('incoming', { k, ...m });
    bus.emit('change');
  }
  const set = (st, err = '') => { s.status = st; s.error = err; bus.emit('change'); };

  async function loadCompanions() {
    try { const list = await api('/api/companion/'); s.companions = Array.isArray(list) ? list : []; }
    catch { s.companions = []; }
    bus.emit('change');
  }

  async function connect(name) {
    if (!token()) return set('error', 'Sign in to the openHop dashboard first.');
    disconnect();
    if (name !== s.name) { s.active = null; s.channels = []; s.contacts = []; }
    s.convos = store(name).convos; s.unread = store(name).unread; s.hist = '';
    s.name = name; set('connecting');
    const c = new WsFrameConnection(wsUrl('/ws/companion_frame', { token: token(), companion_name: name }));
    conn = c;
    c.on('connected', async () => {
      try {
        s.self = await c.getSelfInfo(5000).catch(() => null);
        const chans = await c.getChannels();
        s.channels = chans.filter((x) => x.name && x.name.trim()).map((x) => ({ idx: x.channelIdx, name: x.name.slice(0, 32) }));
        await refreshContacts();
        set('online');
        if (!s.active && s.channels.length) s.active = key.ch(s.channels[0].idx);
        drain();
        loadHistory(c, name);
      } catch (e) { set('error', 'Connected, but the companion did not answer. Try again.'); }
    });
    c.on('disconnected', () => {
      if (conn !== c) return;
      const why = c.closeCode === 1008 ? (c.closeReason || 'refused') : '';
      set(why ? 'error' : 'evicted', why === 'unauthorized' ? 'Your dashboard login expired. Sign in again.' : why ? `openHop refused the link: ${why}.` : '');
    });
    c.on(Constants.PushCodes.MsgWaiting, drain);
    c.on(Constants.PushCodes.SendConfirmed, (p) => onAck(p));
    c.on(Constants.PushCodes.Advert, () => refreshContacts().then(() => bus.emit('change')));
  }
  function disconnect() { if (conn) { const c = conn; conn = null; c.close(); } s.status = 'off'; bus.emit('change'); }

  async function refreshContacts() {
    if (!conn) return;
    const list = await conn.getContacts();
    s.contacts = list.map((c) => ({ pk: hex(c.publicKey), raw: c.publicKey, name: (c.advName || '').slice(0, 32) || hex(c.publicKey).slice(0, 8), type: c.type, outPathLen: c.outPathLen, last: c.lastAdvert }))
      .sort((a, b) => (b.last || 0) - (a.last || 0));
  }

  // A conversation key for whoever sent or got a direct message: the contact if there is one,
  // else a conversation already open under a longer or shorter form of the same key.
  function dmKey(pre, st = store(s.name)) {
    const who = s.contacts.find((c) => c.pk.startsWith(pre));
    if (who) return key.dm(who.pk);
    for (const k of st.convos.keys()) if (k[0] === 'd' && (k.slice(2).startsWith(pre) || pre.startsWith(k.slice(2)))) return k;
    return key.dm(pre);
  }
  // Channel text arrives as "Name: message"
  function named(text) {
    const cut = text.indexOf(': '), ok = cut > 0 && cut < 40;
    return { from: ok ? text.slice(0, cut) : 'Unknown', text: ok ? text.slice(cut + 2) : text };
  }
  const hopsOf = (n) => (n === 255 ? 'direct' : n & 0x3F);

  // ---------- history ----------
  // openHop keeps past messages for a companion that has message_history on (1.1.5 and later).
  // Read-only, newest first, one page at a time; anything it can't answer leaves chat as it was.
  async function loadHistory(link, name) {
    const st = store(name);
    const me = s.self?.publicKey ? hex(s.self.publicKey) : String(s.companions.find((c) => c.companion_name === name)?.public_key || '').replace(/^0x/, '').toLowerCase();
    if (st.loading === link || !/^[0-9a-f]{64}$/.test(me)) return;
    const here = () => conn === link;
    const show = (v) => { if (here()) { s.hist = v; bus.emit('change'); } };
    const page = async (since, limit) => {
      const rows = await api(`/api/companion/messages?${new URLSearchParams({ companion_name: name, since, limit })}`, { timeout: 20000 });
      if (!Array.isArray(rows)) throw new Error('no history');
      if (!here()) throw new Error('link changed');   // never file one companion's messages under another
      return rows.filter((x) => x && Number.isSafeInteger(x.id) && x.id > since);
    };
    st.loading = link; show('loading');   // a load left over from an earlier link stops by itself at its next page
    try {
      if (st.top == null) {
        // Pages only run oldest to newest, so find the newest id first: double the step, then halve the gap.
        let lo = 0, step = 1024, row;
        while (here() && (row = (await page(lo + step, 1))[0])) { lo = row.id; step *= 2; }
        let hi = lo + step;
        while (here() && hi - lo > HIST_PAGE) { const mid = Math.floor((lo + hi) / 2); row = (await page(mid, 1))[0]; if (row) lo = row.id; else hi = mid; }
        if (!here()) return;
        st.top = lo; st.low = lo;
      }
      for (let rows; here() && (rows = await page(st.top, HIST_PAGE)).length;) {   // what's new since last time
        merge(st, me, rows); st.top = rows.at(-1).id; bus.emit('change');
        if (rows.length < HIST_PAGE) break;
      }
      while (here() && st.low > 0 && st.pages < HIST_PAGES) {                       // then back in time
        const from = Math.max(0, st.low - HIST_PAGE);
        merge(st, me, (await page(from, HIST_PAGE)).filter((x) => x.id <= st.low));
        st.low = from; st.pages++; bus.emit('change');
        await new Promise((res) => setTimeout(res, 100));   // the Pi has a radio to run
      }
      show('on');
    } catch { show('off'); } finally { if (st.loading === link) st.loading = null; }
  }
  // openHop files channel messages by slot number. When the team channel takes or leaves a slot, what was said there
  // before belongs to another channel, so it isn't shown under the new one.
  const slot = (idx) => `${s.name}|${idx}`;
  function newSlot(idx) {
    prefs.set('chatFrom', { ...prefs.get('chatFrom'), [slot(idx)]: Date.now() / 1000 });
    s.convos.delete(key.ch(idx)); s.unread.delete(key.ch(idx));
  }
  function merge(st, me, rows) {
    const touched = new Set(), from = prefs.get('chatFrom') || {};
    for (const x of rows) {
      if (x.txt_type === 1 || x.txt_type === 3 || x.channel_data_type || typeof x.text !== 'string' || !x.text || !Number.isFinite(x.timestamp) || !Number.isFinite(x.created_at)) continue;
      const sender = String(x.sender_key || '').toLowerCase(), mine = sender === me;
      const other = String((mine ? x.recipient_key : sender) || '').toLowerCase();
      if (x.is_channel ? !Number.isInteger(x.channel_idx) || x.created_at < (from[slot(x.channel_idx)] || 0) : !/^[0-9a-f]{12,64}$/.test(other)) continue;
      const k = x.is_channel ? key.ch(x.channel_idx) : dmKey(other, st), list = convo(k, st), raw = x.text.slice(0, 400);
      const said = mine ? { from: s.self?.name || 'Me', text: raw } : x.is_channel ? named(raw) : { from: s.contacts.find((c) => key.dm(c.pk) === k)?.name || other.slice(0, 8), text: raw };
      // the same message seen live: keep that one, it knows more (receipt, repeats)
      const twin = list.find((m) => !m.hid && !!m.mine === mine && m.text === said.text && (mine ? m.stage !== 'failed' && Math.abs(m.t - x.timestamp) < 60 : m.t === x.timestamp));
      if (twin) { twin.hid = x.id; twin.live = true; twin.at = x.created_at; }
      else if (mine) list.push({ ...said, mine: true, t: x.timestamp, at: x.created_at, hid: x.id, kind: x.is_channel ? 'ch' : 'dm', stage: 'past', repeats: [], target: k.slice(2), companion: s.name });
      else list.push({ ...said, t: x.timestamp, at: x.created_at, hid: x.id, hops: Number.isInteger(x.path_len) ? hopsOf(x.path_len) : null, snr: Number.isFinite(x.snr) ? x.snr : null });
      touched.add(list);
    }
    for (const list of touched) { list.sort((a, b) => a.at - b.at); if (list.length > MAX_MSGS) list.splice(0, list.length - MAX_MSGS); }
  }

  let draining = false;
  async function drain() {
    if (!conn || draining) return; draining = true;
    try {
      for (let i = 0; i < 1000; i++) {
        const m = await conn.syncNextMessage();
        if (!m) break;
        if (m.channelMessage) {
          const cm = m.channelMessage;
          add(key.ch(cm.channelIdx), { ...named(String(cm.text || '').slice(0, 400)), t: cm.senderTimestamp, hops: hopsOf(cm.pathLen), snr: cm.snr });
        } else if (m.contactMessage) {
          const dm = m.contactMessage, pre = hex(dm.pubKeyPrefix);
          const who = s.contacts.find((c) => c.pk.startsWith(pre));
          add(dmKey(pre), { from: who ? who.name : pre.slice(0, 8), text: String(dm.text || '').slice(0, 400), t: dm.senderTimestamp, hops: hopsOf(dm.pathLen), snr: dm.snr });
        }
      }
    } catch { /* link dropped */ } finally { draining = false; }
  }

  // ---------- Message Detective ----------
  const pending = [];   // sent messages waiting to be seen on air / acked
  feed.on('packet', (p) => {
    const now = Date.now() / 1000;
    for (const m of pending) {
      if (m.hash && p.packet_hash === m.hash && p.is_duplicate) {
        m.repeats.push({ snr: p.snr, rssi: p.rssi, t: p.timestamp });
        m.stage = m.stage === 'delivered' ? 'delivered' : 'repeated';
        bus.emit('change');
      // Our own send: transmitted with no inbound path (forwards always carry original_path).
      // The window is wide because LBT retries and the TX delay can hold it for many seconds.
      } else if (!m.hash && p.transmitted && p.original_path == null && p.type === (m.kind === 'dm' ? 2 : 5)
        && p.timestamp >= m.t - 5 && p.timestamp - m.t < 60
        && (p.payload_length == null || p.payload_length >= new TextEncoder().encode(m.text).length) && !pending.some((o) => o !== m && o.hash === p.packet_hash)) {
        m.hash = p.packet_hash; m.airtime = p.airtime_ms; m.delay = p.tx_delay_ms; m.route = p.route;
        if (m.stage === 'sent') m.stage = 'on-air';
        bus.emit('change');
      }
    }
    while (pending.length && now - pending[0].t > 300) pending.shift();
  });
  // ---------- Verified: observers on Hoptics Network (e.g. SacMesh's CoreScope) heard it ----------
  // The service lists the text packets observers reported in the last 15 minutes, with how many
  // different observers heard each one (your own boards not counted). Counts only ever go up here,
  // so a message stays Verified after the feed forgets it.
  service.on('change', (snap) => {
    const seen = snap?.network?.msgs, src = snap?.network?.settings?.net_source;
    if (!seen || typeof seen !== 'object' || Array.isArray(seen) || !src || src === 'off') return;
    let changed = false;
    for (const list of s.convos.values()) {
      for (const m of list) {
        if (!m.mine || !m.hash) continue;
        const k = String(m.hash).toUpperCase().slice(0, 16), e = Object.hasOwn(seen, k) ? seen[k] : null;
        const n = Array.isArray(e) && Number.isInteger(e[0]) ? Math.min(Math.max(e[0], 0), 999) : 0;
        if (n > (m.obs || 0)) { m.obs = n; changed = true; }
      }
    }
    if (changed) bus.emit('change');
  });
  function onAck(p) {
    const m = pending.find((x) => x.ack === p.ackCode);
    if (!m) return;
    m.stage = 'delivered'; m.rtt = p.roundTrip; clearTimeout(m.timer); bus.emit('change');
  }

  // Commands answered with a plain OK or error (channel and direct sends, channel writes) take turns: meshcore.js
  // can't tell two such answers apart, so two at once could swap them.
  let okChain = Promise.resolve(), okBusy = 0;
  function okTurn() {
    let done; const mine = new Promise((r) => { done = r; }), before = okChain;
    okChain = before.then(() => mine); okBusy++;
    return before.then(() => () => { okBusy--; done(); });
  }

  // Every send is bound to one destination (kind + channel index or contact key) on one
  // companion link, fixed when the message is created. Nothing here reads s.active after
  // that, so switching conversations or companions mid-send can never redirect the text.
  async function sendTo(dest, text, link) {
    const k = dest.kind === 'ch' ? key.ch(dest.id) : key.dm(dest.id);
    const m = { mine: true, from: s.self?.name || 'Me', text, t: Date.now() / 1000, kind: dest.kind, stage: 'sending', repeats: [], target: dest.id, companion: dest.companion };
    add(k, m, store(dest.companion));   // shown with the companion it was written on
    pending.push(m);
    let turn = null;
    try {
      if (advertBusy && advertBusy.link === link) await advertBusy.done;   // both are answered with a plain OK: one at a time
      turn = await okTurn();
      if (!link || link !== conn || s.name !== dest.companion) throw new Error(`Not sent: the link to companion ${dest.companion} changed. Connect it again to send.`);
      if (dest.kind === 'ch') {
        await link.sendChannelTextMessage(Number(dest.id), text);
        m.stage = 'sent';
      } else {
        const c = s.contacts.find((x) => x.pk === dest.id);
        if (!c) throw new Error('Contact not found');
        const r = await link.sendTextMessage(c.raw, text);
        m.stage = 'sent'; m.ack = r.expectedAckCrc; m.flood = r.result === 1;
        m.timer = setTimeout(() => { if (m.stage !== 'delivered') { m.stage = 'unconfirmed'; bus.emit('change'); } }, Math.min(60000, (r.estTimeout || 15000) + 5000));
      }
    // meshcore.js rejects a refused command with no error object at all, so never assume one
    } catch (e) { m.stage = 'failed'; m.err = (e && e.message) || 'The companion refused it'; }
    finally { turn?.(); }
    bus.emit('change');
    return m;
  }
  // Bytes left for text in the open conversation. On a channel, "Name: " is sent with the message
  // and counts; openHop cuts whatever is over the limit off the end without saying so.
  const room = () => MAX_TEXT - (s.active?.[0] === 'c' ? enc.encode(`${s.self?.name || s.name}: `).length : 0);
  const size = (text) => enc.encode(text).length;
  async function send(text) {
    text = String(text || '').trim();
    if (!text || !conn || !s.active || size(text) > room()) return;
    return sendTo({ kind: s.active[0] === 'c' ? 'ch' : 'dm', id: s.active.slice(2), companion: s.name }, text, conn);
  }
  // A retry goes to the message's own recipient on the companion it was first sent
  // through, captured before any await, and is refused if that link is gone.
  async function retry(m, asFlood) {
    if (!m?.mine || m.retrying || !m.kind || m.target == null) return;
    const dest = { kind: m.kind, id: m.target, companion: m.companion };
    const link = conn;
    if (!link || s.status !== 'online' || s.name !== dest.companion) {
      m.err = `Retry needs companion ${dest.companion || 'that sent it'} connected.`; bus.emit('change'); return;
    }
    m.retrying = true; bus.emit('change');
    try {
      if (asFlood && dest.kind === 'dm') {
        const c = s.contacts.find((x) => x.pk === dest.id);
        if (!c) { m.err = 'Contact not found'; return; }
        await link.resetPath(c.raw).catch(() => {});
      }
      return await sendTo(dest, m.text, link);
    } finally { m.retrying = false; bus.emit('change'); }
  }
  // ---------- adverts ----------
  // Announces the linked companion: 'zero' reaches only radios that hear it directly, 'flood' is
  // passed on by repeaters. Only ever called from a button, never on a timer.
  //
  // The cooldown belongs to the plugin as a whole, not to one page: the next time an advert is
  // allowed is kept in Scope's openHop settings (advert_claim), which every tab, browser and session
  // reads, and which survives a refresh or a reboot. A page claims the slot before anything goes out,
  // under a Web Lock so tabs in one browser take turns, then reads the claim back so a page in
  // another browser that claimed at the same moment wins cleanly. If the shared record can't be read
  // or written, no advert is sent. Web Locks only exist on https pages and the openHop dashboard is
  // usually plain http, so tabs in one browser also reserve the slot in localStorage, synchronously,
  // before any of that starts.
  let advertBusy = null, advertNext = 0;
  const LOCAL_NEXT = 'hoptics.scope.advertNext';
  const localNext = () => { try { return Number(localStorage.getItem(LOCAL_NEXT)) || 0; } catch { return 0; } };
  const setLocal = (v) => { try { localStorage.setItem(LOCAL_NEXT, String(v)); } catch { /* storage may be blocked */ } };
  const setNext = (v) => { advertNext = v; setLocal(v); };
  const ADVERT_LOCK = 'hoptics.scope.advert';
  const withLock = (fn) => (globalThis.navigator?.locks?.request ? globalThis.navigator.locks.request(ADVERT_LOCK, fn) : fn());
  const claimOf = (cfg) => { const c = cfg?.advert_claim; return c && typeof c === 'object' && Number.isFinite(c.next) ? c : null; };
  const readClaim = async () => claimOf((await api(`/api/plugins/settings?id=${PLUGIN_ID}`))?.config);
  // whole seconds left; a clock running fast in another browser can't hold adverts off past the longest wait
  const secsLeft = (next, now = Date.now()) => Math.min(Math.ceil((next - now) / 1000), ADVERT_WAIT.flood);
  const NO_RECORD = "Scope couldn't check the shared advert cooldown with openHop, so nothing was sent. Try again in a moment.";

  function claim(kind, floor) {
    return withLock(async () => {
      await settling;
      let prev;
      try { prev = await readClaim(); } catch { return { text: NO_RECORD }; }
      const left = secsLeft(Math.max(floor, prev?.next || 0));
      if (left > 0) return { next: prev?.next, text: `Give the mesh a moment: you can advert again in ${left} s.` };
      const mine = { id: randomId(), kind, next: Date.now() + ADVERT_WAIT[kind] * 1000 };
      try {
        await saveConfig({ advert_claim: mine }, { restart: false });
        const back = await readClaim();
        if (back?.id !== mine.id) {
          return { next: back?.next, text: `Another Scope page just sent an advert. You can advert again in ${Math.max(1, secsLeft(back?.next || 0))} s.` };
        }
      } catch { return { text: NO_RECORD }; }
      setNext(mine.next);
      return { mine, prev };
    });
  }
  // Rewrites the claim only if it is still this page's, so a newer claim is never overwritten.
  // The next claim waits for it, so it never reads the record half-way through a change.
  let settling = Promise.resolve();
  const reclaim = (c, next) => (settling = saveConfig((cur) => (claimOf(cur)?.id === c.mine.id ? { advert_claim: next } : {}), { restart: false }).catch(() => {}));

  async function advert(kind) {
    const flood = kind === 'flood', link = conn;
    if (!flood && kind !== 'zero') return { ok: false, text: 'Unknown advert type.' };
    if (!link || s.status !== 'online') return { ok: false, text: 'Connect your companion first.' };
    if (advertBusy?.link === link) return { ok: false, text: 'An advert is already going out.' };
    const was = localNext(), left = secsLeft(Math.max(advertNext, was));
    if (left > 0) return { ok: false, text: `Give the mesh a moment: you can advert again in ${left} s.` };
    if (okBusy || pending.some((m) => m.stage === 'sending' && Date.now() / 1000 - m.t < 30)) return { ok: false, text: 'A message is still being sent. Try again in a moment.' };
    setLocal(Date.now() + ADVERT_WAIT[kind] * 1000);   // other tabs in this browser are held from here on
    let finish, timer, off;
    const mine = advertBusy = { link, done: new Promise((res) => { finish = res; }) };
    // the wait counts from when openHop answers (or gives up), since that is when it went out
    const hold = (c) => { setNext(Date.now() + ADVERT_WAIT[kind] * 1000); reclaim(c, { ...c.mine, next: advertNext }); };
    try {
      const c = await claim(kind, Math.max(advertNext, was));
      if (!c.mine) {
        if (Number.isFinite(c.next) && c.next > Date.now()) setNext(Math.min(c.next, Date.now() + ADVERT_WAIT.flood * 1000)); else setLocal(was);
        return { ok: false, text: c.text };
      }
      if (link !== conn || s.status !== 'online') { setNext(0); reclaim(c, c.prev); return { ok: false, text: 'The companion link changed before the advert went out. Nothing was sent.' }; }
      try {
        const lost = new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error('timeout')), ADVERT_TIMEOUT);
          off = () => rej(new Error('closed')); link.on('disconnected', off);
        });
        await Promise.race([flood ? link.sendFloodAdvert() : link.sendZeroHopAdvert(), lost]);
        hold(c);
        return { ok: true, text: flood ? 'Flood advert sent. Repeaters will pass it on.' : 'Zero-hop advert sent to radios in direct range.' };
      } catch (e) {
        if (e?.message === 'timeout') {
          hold(c);
          // openHop may still answer this advert later, and meshcore.js would hand that answer to
          // whatever command is waiting then. The link can't be trusted, so close it now (before
          // anything queued behind the advert is let through) and have the user connect again.
          if (conn === link) {
            conn = null; link.close();
            set('error', 'openHop did not confirm the advert within 30 seconds, so Scope closed the companion link to keep a late reply from being mixed up with your next message. The advert may still go out. Connect again to carry on.');
          }
          return { ok: false, text: 'openHop did not answer in time. The advert may still go out, so Scope closed the link. Connect again, and wait a minute before another advert.' };
        }
        if (e?.message === 'closed') { hold(c); return { ok: false, text: 'The companion link closed before openHop confirmed the advert.' }; }
        // refused: nothing went out, so the cooldown is handed back
        setNext(0); reclaim(c, c.prev);
        return { ok: false, text: e?.message || 'openHop did not send it. Check that the repeater is not set to No TX, then try again.' };
      }
    } finally {
      clearTimeout(timer); if (off) link.off('disconnected', off);
      if (advertBusy === mine) advertBusy = null;
      finish();
    }
  }
  // ---------- the Chasqui team channel (chasqui.js) ----------
  // A channel command the companion doesn't answer would leave meshcore.js listening for its reply, and a late reply
  // would then be taken for the next command's: as with an advert, the link is closed and the user connects again.
  function dropLink(link, why) {
    if (conn !== link) return;
    conn = null; link.close();
    set('error', `${why} Scope closed the companion link so a late reply can't be mixed up with your next message. Connect again to carry on.`);
  }
  async function timed(link, p, why) {
    let t;
    try { return await Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), CHANNEL_TIMEOUT); })]); }
    catch (e) { if (e?.message === 'timeout') { dropLink(link, why); throw new Error('The companion did not answer.'); } throw e; }
    finally { clearTimeout(t); }
  }
  async function reloadChannels(link) {
    // the list ends with a plain error reply, which a send waiting for its answer could take for its own: one at a time
    const turn = await okTurn();
    let chans;
    try { chans = await timed(link, link.getChannels(), "The companion didn't list its channels."); } finally { turn(); }
    if (link !== conn) throw new Error('The companion link changed.');
    s.channels = chans.filter((x) => x.name && x.name.trim()).map((x) => ({ idx: x.channelIdx, name: x.name.slice(0, 32) }));
    bus.emit('change');
    return chans;
  }
  // the slot holding this team (same name and key), adding it to an empty slot if asked. Never touches another channel.
  async function teamChannel(name, key16, { add = false } = {}) {
    const link = conn;
    if (!link || s.status !== 'online') throw new Error('Connect the companion first (Chat).');
    if (advertBusy?.link === link) await advertBusy.done;
    if (link !== conn) throw new Error('The companion link changed.');
    const chans = await reloadChannels(link);
    const named = chans.find((x) => x.name === name);
    if (named) {
      if (sameBytes(Uint8Array.from(named.secret || []), key16)) return named.channelIdx;
      throw new Error(`The companion already has a channel called "${name}" with another key. Remove it in the MeshCore app, or use another team name.`);
    }
    if (!add) return -1;
    return addTeamChannel(link, chans, name, key16);
  }
  async function addTeamChannel(link, chans, name, key16) {
    const free = chans.find((x) => !x.name || !x.name.trim());
    if (!free) throw new Error('All of the companion\'s channel slots are in use. Remove one in the MeshCore app first.');
    const turn = await okTurn();
    try {
      if (link !== conn) throw new Error('The companion link changed.');
      link.armChannelWrite(free.channelIdx, name, key16);
      await timed(link, link.setChannel(free.channelIdx, name, key16), "The companion didn't confirm the team channel.");
    } catch (e) { link.chanWrite = null; throw new Error((e && e.message) || 'The companion refused the team channel.'); }
    finally { turn(); }
    const again = await reloadChannels(link);
    const ok = again.find((x) => x.channelIdx === free.channelIdx && x.name === name && sameBytes(Uint8Array.from(x.secret || []), key16));
    if (!ok) throw new Error('The companion did not keep the team channel.');
    newSlot(free.channelIdx);
    return free.channelIdx;
  }
  // remove the team's channel (only a slot with this exact name and key)
  async function dropTeamChannel(name, key16) {
    const idx = await teamChannel(name, key16);
    if (idx < 0) return false;
    const link = conn, zero = new Uint8Array(16), turn = await okTurn();
    try {
      if (!link || link !== conn) throw new Error('The companion link changed.');
      link.armChannelWrite(idx, '', zero);
      await timed(link, link.setChannel(idx, '', zero), "The companion didn't confirm removing the team channel.");
    } catch (e) { if (link) link.chanWrite = null; throw new Error((e && e.message) || 'The companion refused to remove the team channel.'); }
    finally { turn(); }
    newSlot(idx);
    await reloadChannels(link);
    if (s.active === key.ch(idx)) s.active = s.channels.length ? key.ch(s.channels[0].idx) : null;
    return true;
  }
  // a line on a channel through the normal send path: it shows in that chat, with Message Detective
  function sendChannel(idx, text) {
    const link = conn;
    if (!link || s.status !== 'online') return Promise.resolve(null);
    return sendTo({ kind: 'ch', id: String(idx), companion: s.name }, String(text).slice(0, MAX_TEXT), link);
  }
  function open(k) { s.active = k; s.unread.delete(k); bus.emit('change'); }

  // A page showing chat calls this, and the function it returns when it closes.
  function watch() { s.watching++; if (s.active) s.unread.delete(s.active); return () => { s.watching--; }; }

  return { s, on: bus.on, loadCompanions, connect, disconnect, send, retry, advert, open, key, room, size, watch, teamChannel, dropTeamChannel, sendChannel };
})();

// In the Chasqui team channel, Chasqui lines read as words, as on the console and the handhelds.
const chqLine = (t) => { const m = chqParse(t); return m ? chqDescribe(m) : t; };

// A contact's saved route. The byte packs two things: the top two bits are how long each hop's
// code is, the low six are the number of hops. 0xFF (-1 here) means no route is known.
export function routeText(len) {
  if (len == null || len === -1 || len === 255) return 'no route yet · flood';
  const n = len & 0x3F;
  return n ? `${n} hop route` : 'direct';
}
// Everyone you have direct messages with, newest first.
export function dmList(s) {
  const by = new Map(s.contacts.map((c) => [`d:${c.pk}`, c])), out = [];
  const keys = new Set([...s.convos].filter(([k, l]) => k[0] === 'd' && l.length).map(([k]) => k));
  if (s.active?.[0] === 'd') keys.add(s.active);
  for (const k of keys) {
    const l = s.convos.get(k) || [], last = l.at(-1);
    out.push({ k, name: by.get(k)?.name || l.findLast?.((m) => !m.mine)?.from || k.slice(2, 10), last, at: last ? last.at ?? last.t : Infinity });
  }
  return out.sort((a, b) => b.at - a.at);
}

// Plain-language explanation for a sent message.
export function explain(m) {
  const n = m.repeats.length;
  const best = n ? Math.max(...m.repeats.map((r) => r.snr ?? -99)) : null;
  switch (m.stage) {
    case 'sending': return { tone: 'mute', title: 'Sending', text: 'Handing the message to the companion.' };
    case 'failed': return { tone: 'bad', title: 'Not sent', text: `${m.err || 'The companion refused it'}. Check the link and try again.` };
    case 'sent': return { tone: 'mute', title: 'Queued', text: 'The companion accepted it. Waiting to hear it go out on the air.' };
    case 'on-air': return { tone: 'c1', title: 'On the air', text: `Your repeater transmitted it${m.airtime ? ` (${Math.round(m.airtime)} ms of airtime)` : ''}. Listening for other repeaters passing it on.` };
    case 'repeated': return { tone: 'good', title: `Heard ${n} repeat${n === 1 ? '' : 's'}`, text: `${n} other repeater${n === 1 ? '' : 's'} passed it on${best != null ? `; the strongest came back at ${best} dB SNR` : ''}. ${m.kind === 'ch' ? 'Channel messages have no delivery receipt, but it is spreading.' : 'Waiting for the delivery receipt.'}` };
    case 'delivered': return { tone: 'good', title: 'Delivered', text: `The other radio confirmed it${m.rtt ? ` in ${(m.rtt / 1000).toFixed(1)} s` : ''}${n ? `, after ${n} repeat${n === 1 ? '' : 's'} were heard` : ''}.` };
    case 'unconfirmed': return {
      tone: 'warn', title: 'No receipt', text: n
        ? 'Repeaters carried it, but no receipt came back. The other radio may be off or out of range, or its saved route is stale. Try again as flood to find a fresh route.'
        : m.hash ? 'It went out, but no other repeater was heard passing it on. Nobody nearby may be listening right now, or your route is stale. Retry as flood.'
          : 'No sign of it on the air and no receipt. The companion may be busy; try again.',
    };
    case 'past': return { tone: 'mute', title: 'Sent', text: "From openHop's message history. It keeps the message, but not whether a receipt came back." };
    default: return { tone: 'mute', title: '', text: '' };
  }
}

// Verified mark: on/off and how many observers it takes (Settings > Chat), and whether a feed is on.
export function verifyInfo(m) {
  const net = service.st.snap?.network?.settings;
  const need = [1, 2, 3, 5].includes(Number(prefs.get('verifyN'))) ? Number(prefs.get('verifyN')) : 2;
  const feedOn = !!net && net.net_source && net.net_source !== 'off';
  let host = '';
  try { host = new URL(String(net?.net_url || '')).hostname.toLowerCase(); } catch { /* not a URL */ }
  const where = feedOn && net.net_source === 'corescope' && (host === 'sacmesh.org' || host.endsWith('.sacmesh.org')) ? 'SacMesh' : 'Hoptics Network';
  const n = m?.obs || 0;
  return { on: prefs.get('verify') !== false, feedOn, need, n, where, ok: prefs.get('verify') !== false && feedOn && n >= need };
}

// ---------- @ mentions ----------
// A name as it goes inside @[Name]: no brackets or control characters, 32 characters at most.
export const mentionName = (n) => String(n ?? '').replace(/[\[\]\p{Cc}]/gu, '').trim().slice(0, 32).trim();
// The mention being typed at the caret: { at, q }, or null. "@" must start a word, and a space
// straight after it ("meet @ 5") means it isn't a mention.
export function mentionQuery(text, caret) {
  const m = /(?:^|\s)@(\[?)([^\s\[\]@][^\[\]@\n]{0,31})?$/u.exec(text.slice(0, caret));
  return m ? { at: caret - 1 - m[1].length - (m[2] || '').length, q: (m[2] || '').toLowerCase() } : null;
}
// Who can be mentioned: people heard in this conversation (newest first), then contacts that are
// chat nodes (type 1), never repeaters, rooms or sensors. Names that start with the query, or have
// a word that does, come first.
export function mentionList(s, q, max = 30) {
  const seen = new Set([mentionName(s.self?.name)]), all = [];
  const put = (n, sub) => { const name = mentionName(n); if (name && !seen.has(name)) { seen.add(name); all.push({ name, sub }); } };
  const msgs = s.convos.get(s.active) || [];
  for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i].mine && msgs[i].from !== 'Unknown') put(msgs[i].from, 'in this chat');
  for (const c of s.contacts) if (c.type === 1) put(c.name, 'contact');
  const rank = (n) => { const l = n.toLowerCase(); return l.startsWith(q) ? 0 : l.split(/[^\p{L}\p{N}]+/u).some((w) => w && w.startsWith(q)) ? 1 : l.includes(q) ? 2 : 3; };
  return all.map((x) => ({ ...x, r: q ? rank(x.name) : 0 })).filter((x) => x.r < 3).sort((a, b) => a.r - b.r).slice(0, max);
}

// ---------- view ----------
export function chatView(root, { drawer, compact = false }) {
  let unsub = chat.on('change', () => schedule());
  const unquick = prefs.get('verify') !== false ? service.quick(true) : () => {};   // fresher observer counts while chat is open
  const unwatch = chat.watch();
  chat.loadCompanions();
  const input = h('textarea', { class: 'composer-in', rows: 1, placeholder: 'Message on MeshCore', 'aria-label': 'MeshCore message' });
  const counter = h('span', { class: 'composer-n', text: `0/${MAX_TEXT}` });
  const over = () => chat.size(input.value.trim()) > chat.room();
  const count = () => {
    counter.textContent = `${chat.size(input.value.trim())}/${chat.room()}`;
    counter.classList.toggle('over', over());
    counter.title = chat.s.active?.[0] === 'c' ? 'Bytes. Your name is sent with a channel message and counts towards the 160.' : 'Bytes';
  };
  // @ picker: opens above the box while a mention is being typed
  const menuId = `mention-${compact ? 'c' : 'f'}`;
  const menu = h('div', { class: 'mention', id: menuId, role: 'listbox', 'aria-label': 'People to mention', hidden: true });
  let found = [], sel = 0, menuFor = null;
  input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', menuId);
  function closeMenu() { if (menu.hidden) return; menu.hidden = true; found = []; input.removeAttribute('aria-activedescendant'); }
  function mark(i) {
    sel = i;
    [...menu.children].forEach((el, n) => { el.classList.toggle('on', n === i); el.setAttribute('aria-selected', String(n === i)); });
    menu.children[i].scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', `${menuId}-${i}`);
  }
  function suggest() {
    const q = input.selectionStart === input.selectionEnd ? mentionQuery(input.value, input.selectionStart) : null;
    const list = q ? mentionList(chat.s, q.q) : [];
    if (!list.length) return closeMenu();
    found = list; menuFor = chat.s.active;
    clear(menu).append(...found.map((x, i) => h('div', { class: 'mention-i', role: 'option', id: `${menuId}-${i}`, onclick: () => pick(i) }, h('b', { text: x.name }), h('small', { text: x.sub }))));
    menu.hidden = false;
    menu.style.maxHeight = `${Math.max(90, Math.min(260, (menu.parentElement?.offsetTop || 270) - 10))}px`;
    mark(0);
  }
  function pick(i) {
    const q = mentionQuery(input.value, input.selectionStart), x = found[i];
    closeMenu();
    if (!q || !x) return;
    const tag = `@[${x.name}] `, rest = input.value.slice(input.selectionStart).replace(/^ /, '');
    const next = input.value.slice(0, q.at) + tag + rest;
    if (chat.size(next.trim()) > chat.room()) { counter.textContent = 'No room'; return; }   // never cut a message to fit a name
    input.value = next; count();
    input.focus(); input.setSelectionRange(q.at + tag.length, q.at + tag.length);
  }
  menu.addEventListener('pointerdown', (e) => e.preventDefault());   // keep typing focus in the box
  input.addEventListener('input', () => { count(); suggest(); });
  input.addEventListener('click', suggest);
  input.addEventListener('blur', closeMenu);
  input.addEventListener('keydown', (e) => {
    if (menu.hidden || e.isComposing) return;
    if (menuFor !== chat.s.active) return closeMenu();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') mark((sel + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length);
    else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) pick(sel);
    else if (e.key === 'Escape') closeMenu();
    else { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) closeMenu(); return; }
    e.preventDefault(); e.stopImmediatePropagation();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(); } });
  function doSend() {
    const v = input.value; closeMenu();
    if (over()) { counter.textContent = `${chat.size(v.trim()) - chat.room()} too long`; return; }   // keep the text, never send half of it
    input.value = ''; count(); chat.send(v);
  }
  // MeshCore has no reply field, so a reply starts with @[Name], the mention the MeshCore app uses
  function reply(m) {
    const tag = `@[${mentionName(m.from)}] `;
    input.value = tag + input.value.replace(/^@\[[^\]]*\]\s*/, ''); count();
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  let filter = '';
  let tab = chat.s.active?.[0] === 'd' ? 'dm' : ['dm', 'ch', 'ct'].includes(prefs.get('chatTab')) ? prefs.get('chatTab') : 'ch';
  const drafts = new Map(); let draftFor = null;   // unsent text stays with its own conversation
  const painted = new WeakSet();                   // messages already shown, so they don't animate in again
  // The layout is built once per status; updates only refresh the list, header and thread,
  // so the composer is never detached and typing is never interrupted.
  let shell = null, shellFor = '', listSig = '', threadSig = '', shownKey = null, shownLast = null, frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
  const f = (n) => !filter || n.toLowerCase().includes(filter);
  const item = (x) => h('button', { class: `conv${chat.s.active === x.k ? ' on' : ''}`, type: 'button', onclick: () => chat.open(x.k) },
    h('span', { class: 'conv-av', text: [...x.name.replace(/[^\p{L}\p{N}#]/gu, '')].slice(0, 2).join('').toUpperCase() || '··' }),
    h('span', { class: 'conv-t' }, h('b', { text: x.name }), h('small', { text: x.sub })),
    x.when || x.n ? h('span', { class: 'conv-r' }, x.when ? h('small', { text: x.when }) : null, x.n ? h('span', { class: 'badge', text: x.n }) : null) : null);

  function build() {
    const search = h('input', { class: 'search', placeholder: 'Find a channel or contact', value: filter, 'aria-label': 'Search' });
    search.addEventListener('input', () => { filter = search.value.toLowerCase(); render(); });
    const tabs = h('div', { class: 'seg conv-tabs' });
    const items = h('div', { class: 'conv-items' });
    const head = h('div', { class: 'conv-head' });
    const thread = h('div', { class: 'thread' });
    const pane = h('section', { class: 'conv-pane glass' },
      h('header', { class: 'conv-top' }, head,
        h('button', { class: 'btn ghost sm', type: 'button', title: 'Announce your companion to the mesh', onclick: advertPanel }, icon('network', 14), 'Advert'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => chat.disconnect(), text: 'Release link' })),
      thread,
      h('footer', { class: 'composer' }, menu, input, counter, h('button', { class: 'btn primary', type: 'button', onclick: doSend, 'aria-label': 'Send' }, icon('send'))));
    clear(root).append(compact ? h('div', { class: 'chat-grid compact' }, pane) : h('div', { class: 'chat-grid' }, h('aside', { class: 'conv-list tabbed glass' }, search, tabs, items), pane));
    return { search, tabs, items, head, thread };
  }

  function render() {
    const s = chat.s;
    if (s.status !== 'online') {
      const sig = `${s.status}|${s.error}|${s.companions.map((c) => c.companion_name).join()}`;
      if (shellFor !== sig) { shellFor = sig; shell = null; clear(root).append(gate(s)); }
      return;
    }
    if (shellFor !== 'online' || !shell) { shellFor = 'online'; shell = build(); listSig = threadSig = ''; shownKey = null; }
    if (draftFor !== s.active) {
      if (draftFor) drafts.set(draftFor, input.value);
      input.value = drafts.get(s.active) || ''; draftFor = s.active; closeMenu(); count();
    }
    // conversation list / picker: rebuilt only when something it shows changed
    const lists = groups(s), title = lists.dm.concat(lists.ch, lists.people, lists.infra).find((x) => x.k === s.active)?.name;
    const sum = (l) => l.reduce((a, x) => a + (x.n || 0), 0);
    const lsig = JSON.stringify([tab, filter, s.active, title, s.self?.name, s.hist, lists]);
    if (lsig !== listSig) {
      listSig = lsig;
      const me = s.self?.name || s.name;
      if (compact) {
        if (document.activeElement?.classList.contains('conv-select') && shell.head.contains(document.activeElement)) { listSig = ''; return paintThread(s); } // don't yank an open picker; it refreshes on the next update
        const inDm = new Set(lists.dm.map((x) => x.k));
        const group = (label, l) => (l.length ? h('optgroup', { label }, l.map((x) => h('option', { value: x.k, selected: x.k === s.active, text: `${x.name}${x.n ? ` (${x.n})` : ''}` }))) : null);
        const picker = h('select', { class: 'select conv-select', 'aria-label': 'Conversation', onchange: (e) => { chat.open(e.target.value); e.target.blur(); } },
          group('Direct messages', lists.dm), group('Channels', lists.ch), group('Contacts', lists.people.filter((x) => !inDm.has(x.k))), group('Repeaters, rooms and sensors', lists.infra.filter((x) => !inDm.has(x.k))));
        clear(shell.head).append(picker, h('span', { class: 'pill good' }, h('i', { class: 'dot' }), `MeshCore · ${me}`));
      } else {
        clear(shell.head).append(h('span', { class: 'conv-who' }, h('b', { text: title || 'Pick a conversation', title: title || '' }), h('small', { text: `as ${me}` })), h('span', { class: 'pill good' }, h('i', { class: 'dot' }), 'Linked'));
        clear(shell.tabs).append(...[['dm', 'Direct', sum(lists.dm)], ['ch', 'Channels', sum(lists.ch)], ['ct', 'Contacts', 0]].map(([v, l, n]) =>
          h('button', { type: 'button', class: tab === v && !filter ? 'on' : '', 'aria-pressed': String(tab === v && !filter), onclick: () => { tab = v; prefs.set('chatTab', v); filter = ''; shell.search.value = ''; shell.items.scrollTop = 0; render(); } }, l, n ? h('span', { class: 'badge', text: n > 99 ? '99+' : n }) : null)));
        const at = shell.items.scrollTop, hit = (l) => l.filter((x) => f(x.name)), out = [];
        const sect = (label, l) => { if (l.length) out.push(h('div', { class: 'conv-h', text: `${label} · ${l.length}` }), ...l.map(item)); };
        if (filter) {      // a search looks everywhere
          sect('Direct messages', hit(lists.dm)); sect('Channels', hit(lists.ch)); sect('People', hit(lists.people)); sect('Repeaters, rooms and sensors', hit(lists.infra));
          if (!out.length) out.push(h('div', { class: 'empty', text: 'Nothing matches.' }));
        } else if (tab === 'dm') {
          out.push(...lists.dm.map(item));
          if (!out.length) out.push(h('div', { class: 'empty', text: s.hist === 'loading' ? 'Looking for your direct messages…' : 'No direct messages yet. Pick someone under Contacts to start one.' }));
        } else if (tab === 'ch') out.push(...lists.ch.map(item));
        else { sect('People', lists.people); sect('Repeaters, rooms and sensors', lists.infra); }
        clear(shell.items).append(...out);
        shell.items.scrollTop = at;
      }
    }
    paintThread(s);
  }
  // What the list shows, as plain data
  function groups(s) {
    const n = (k) => s.unread.get(k) || 0, line = (m) => (m ? `${m.mine ? 'You: ' : ''}${m.text.slice(0, 60)}` : '');
    const same = new Map(); for (const c of s.contacts) same.set(c.name, (same.get(c.name) || 0) + 1);
    const contact = (c) => ({ k: chat.key.dm(c.pk), name: c.name, sub: `${routeText(c.outPathLen)}${same.get(c.name) > 1 ? ` · ${c.pk.slice(0, 6)}` : ''}`, n: n(chat.key.dm(c.pk)) });
    return {
      dm: dmList(s).map((x) => ({ k: x.k, name: x.name, sub: line(x.last) || 'New conversation', when: x.last ? stamp(x.at) : '', n: n(x.k) })),
      ch: s.channels.map((c) => { const k = chat.key.ch(c.idx), m = s.convos.get(k)?.at(-1); return { k, name: c.name, sub: m ? `${m.mine ? 'You' : m.from}: ${(c.name === s.teamName ? chqLine(m.text) : m.text).slice(0, 60)}` : '', when: m ? stamp(m.at ?? m.t) : '', n: n(k) }; }),
      people: s.contacts.filter((c) => c.type === 1).map(contact),
      infra: s.contacts.filter((c) => c.type !== 1).map(contact),
    };
  }
  const day = (t) => new Date(t * 1000).toDateString();
  const today = (t) => day(t) === day(Date.now() / 1000);
  const date = (t) => new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const stamp = (t) => (today(t) ? clock(t, false) : date(t));   // short, for the list
  function paintThread(s) {
    const msgs = s.convos.get(s.active) || [];
    const tsig = `${s.active}|${s.hist}|${verifyInfo().need}|${verifyInfo().feedOn}|` + msgs.map((m) => `${m.at}:${m.t}:${m.stage || ''}:${m.repeats?.length || 0}:${m.hops ?? ''}:${m.obs || 0}`).join('|');
    if (tsig === threadSig) return;
    threadSig = tsig;
    const t = shell.thread, switched = shownKey !== s.active;
    const top = t.scrollTop, below = t.scrollHeight - top - t.clientHeight, atBottom = switched || below < 60;
    const last = msgs.at(-1), older = !switched && last === shownLast;   // only the past changed: hold the place from the bottom
    shownKey = s.active; shownLast = last;
    const out = [];
    msgs.forEach((m, i) => {
      const at = m.at ?? m.t;
      if (i ? day(at) !== day(msgs[i - 1].at ?? msgs[i - 1].t) : !today(at)) out.push(h('div', { class: 'day', text: today(at) ? 'Today' : date(at) }));
      out.push(bubble(m, switched || painted.has(m) || (m.hid && !m.live))); painted.add(m);
    });
    const none = s.hist === 'loading' ? 'Loading earlier messages…' : s.hist === 'on' ? 'No messages here yet. New ones appear live.'
      : 'No messages yet in this session. New ones appear here live. To keep them after a refresh, turn on message history for this companion in openHop.';
    clear(t).append(...(out.length ? out : [h('div', { class: 'empty big', text: none })]));
    t.scrollTop = atBottom ? t.scrollHeight : older ? t.scrollHeight - t.clientHeight - below : top;
  }
  function bubble(m, old) {
    const ex = m.mine ? explain(m) : null, v = m.mine ? verifyInfo(m) : null;
    const inTeam = !!chat.s.teamName && chat.s.active?.[0] === 'c' && chat.s.channels.some((c) => chat.key.ch(c.idx) === chat.s.active && c.name === chat.s.teamName);
    return h('div', { class: `msg${m.mine ? ' mine' : ''}${old ? ' seen' : ''}` },
      !m.mine ? h('div', { class: 'msg-from', text: m.from }) : null,
      h('div', { class: 'msg-b', text: inTeam ? chqLine(m.text) : m.text }),
      h('div', { class: 'msg-meta' },
        h('span', { text: clock(m.t) }),
        m.mine ? h('button', { class: `det t-${ex.tone}`, type: 'button', onclick: () => detective(m) }, h('i', { class: 'dot' }), ex.title, ' ', icon('arrow', 12))
          : h('span', { text: `${m.hops === 'direct' ? 'direct' : m.hops != null ? `${m.hops} hop${m.hops === 1 ? '' : 's'}` : ''}${m.snr != null ? ` · ${m.snr} dB` : ''}` }),
        v?.ok ? h('span', { class: 'verified', title: `Heard by ${v.n} ${v.where} observer${v.n === 1 ? '' : 's'}` }, icon('check', 13), 'Verified') : null,
        !m.mine && chat.s.active?.[0] === 'c' && m.from !== 'Unknown' ? h('button', { class: 'reply-btn', type: 'button', 'aria-label': `Reply to ${m.from}`, onclick: () => reply(m) }, icon('reply', 12), 'Reply') : null));
  }
  function detective(m) {
    const ex = explain(m);
    const steps = [['Sent to companion', m.stage !== 'sending' && m.stage !== 'failed'], ['Heard on the air', !!m.hash], ['Repeated by others', m.repeats.length > 0], ['Receipt', m.stage === 'delivered']];
    if (m.kind === 'ch') steps.pop();
    const v = verifyInfo(m), past = m.stage === 'past';
    if (past) steps.length = 0;                 // from history: what happened on the air isn't known
    if (v.on && !past) steps.push([`Verified: ${v.need}+ ${v.where} observer${v.need === 1 ? '' : 's'} heard it`, v.ok]);
    drawer(`Message Detective`, h('div', { class: 'stack' },
      h('div', { class: `verdict t-${ex.tone}` }, h('b', { text: ex.title }), h('p', { text: ex.text })),
      h('blockquote', { class: 'quote', text: m.text }),
      past ? null : h('ol', { class: 'steps' }, steps.map(([l, ok]) => h('li', { class: ok ? 'ok' : '' }, h('i'), h('span', { text: l })))),
      h('dl', { class: 'kv' },
        kv('Sent', `${today(m.t) ? '' : `${date(m.t)}, `}${clock(m.t)}`), kv('Kind', m.kind === 'ch' ? 'Channel' : 'Direct message'),
        past ? null : [kv('Packet', m.hash ? m.hash.slice(0, 16) : 'not heard yet'), kv('Airtime', m.airtime ? `${Math.round(m.airtime)} ms` : '—'),
        kv('Repeats heard', String(m.repeats.length)), kv('Round trip', m.rtt ? `${(m.rtt / 1000).toFixed(1)} s` : '—'),
        v.on && v.feedOn ? kv('Observers heard it', `${v.n} (Verified at ${v.need})`) : null]),
      v.on && !v.feedOn && !past ? h('p', { class: 'fine', text: 'To verify messages, turn on Hoptics Network (Network page, CoreScope feed such as SacMesh).' }) : null,
      v.on && v.feedOn && !v.ok && m.hash ? h('p', { class: 'fine', text: `Not verified yet. Observer reports can take a few seconds to arrive; Scope keeps checking for 15 minutes. Your own boards don't count.` }) : null,
      m.repeats.length ? h('div', { class: 'sub' }, h('h4', { text: 'Echoes heard' }), h('div', { class: 'chips' }, m.repeats.map((r) => h('span', { class: 'chip', text: `${r.snr} dB · ${r.rssi} dBm` })))) : null,
      (m.stage === 'unconfirmed' || m.stage === 'failed') ? retryRow(m) : null));
  }
  function advertPanel() {
    const note = h('p', { class: 'advert-note', role: 'status' });
    const buttons = [];
    const option = (kind, label, text) => {
      const b = h('button', { class: 'btn', type: 'button', onclick: async () => {
        buttons.forEach((x) => { x.disabled = true; });
        note.className = 'advert-note'; note.textContent = 'Sending…';
        const r = await chat.advert(kind);
        note.className = `advert-note t-${r.ok ? 'good' : 'warn'}`; note.textContent = r.text;
        buttons.forEach((x) => { x.disabled = false; });
      } }, icon(kind === 'flood' ? 'network' : 'send', 16), label);
      buttons.push(b);
      return h('div', { class: 'advert-opt' }, b, h('p', { class: 'muted', text }));
    };
    drawer('Send an advert', h('div', null,
      h('p', { text: `An advert announces ${chat.s.self?.name || chat.s.name || 'your companion'} so other people can add it as a contact.` }),
      option('zero', 'Zero-hop', 'Only radios that hear you directly. Uses the least airtime.'),
      option('flood', 'Flood', 'Repeaters pass it on across the mesh. Use it sparingly: every repeater that carries it spends airtime.'),
      note,
      h('p', { class: 'fine', text: 'This adverts your companion, not your repeater. For the repeater, use Send Advert in the openHop dashboard. Your location goes out only if the companion is set to share it.' })));
  }
  // Retry buttons: disabled while a retry runs; the result (or why it was refused) is shown under them.
  function retryRow(m) {
    const note = h('p', { class: 'sub', role: 'status' });
    const row = h('div', { class: 'row gap' });
    const go = (flood) => async () => {
      row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      const r = await chat.retry(m, flood);
      note.textContent = r ? (r.stage === 'failed' ? r.err : `Sent again to the same ${m.kind === 'ch' ? 'channel' : 'contact'}.`) : (m.err || '');
      row.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    };
    row.append(h('button', { class: 'btn', type: 'button', onclick: go(false) }, icon('retry'), 'Retry'),
      m.kind === 'dm' ? h('button', { class: 'btn primary', type: 'button', onclick: go(true) }, icon('retry'), 'Retry as flood') : '');
    return h('div', null, row, note);
  }
  function gate(s) {
    const sel = h('select', { class: 'select', 'aria-label': 'Companion' }, s.companions.map((c) => h('option', { value: c.companion_name, text: c.node_name || c.companion_name })));
    const msg = { off: 'The companion link carries your chat. openHop lets one app hold it at a time, so connecting here will sign out the MeshCore app or another console using it.', connecting: 'Opening the companion link…', evicted: 'Another app took the companion link. That is normal when you open the MeshCore app or another console.', error: s.error }[s.status];
    return h('div', { class: 'gate glass' }, h('div', { class: 'gate-ic' }, icon('link', 30)),
      h('h2', { text: s.status === 'evicted' ? 'Link taken by another app' : 'Connect your companion' }), h('p', { text: msg }),
      s.companions.length ? h('div', { class: 'row gap center' }, sel, h('button', { class: 'btn primary', type: 'button', disabled: s.status === 'connecting', onclick: () => chat.connect(sel.value), text: s.status === 'evicted' ? 'Take it back' : 'Connect' }))
        : h('p', { class: 'muted', text: 'No companion found on this repeater. Add one in the openHop dashboard under Configuration → Companions.' }),
      h('p', { class: 'fine' }, icon('shield', 14), ' Scope can only chat, read contacts and channels, advert and trace. It cannot export keys, reboot, or change radio settings.'));
  }
  const kv = (k, v) => [h('dt', { text: k }), h('dd', { text: v })];
  render();
  return () => { unsub(); unwatch(); unquick(); cancelAnimationFrame(frame); };
}
