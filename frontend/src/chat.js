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
const MAX_TEXT = 160;          // MeshCore practical text limit
const MAX_MSGS = 300;          // per conversation, in memory only
const MAX_FRAME = 4096;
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
  const s = { status: 'off', error: '', companions: [], name: '', self: null, channels: [], contacts: [], convos: new Map(), active: null, unread: new Map(), teamName: '' };
  let conn = null;
  const key = { ch: (i) => `c:${i}`, dm: (pk) => `d:${pk}` };

  function convo(k) { if (!s.convos.has(k)) s.convos.set(k, []); return s.convos.get(k); }
  function add(k, m) {
    const list = convo(k); list.push(m); if (list.length > MAX_MSGS) list.shift();
    if (k !== s.active && !m.mine) s.unread.set(k, (s.unread.get(k) || 0) + 1);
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

  let draining = false;
  async function drain() {
    if (!conn || draining) return; draining = true;
    try {
      for (let i = 0; i < 1000; i++) {
        const m = await conn.syncNextMessage();
        if (!m) break;
        if (m.channelMessage) {
          const cm = m.channelMessage, text = String(cm.text || '').slice(0, 400);
          const cut = text.indexOf(': ');
          add(key.ch(cm.channelIdx), { from: cut > 0 && cut < 40 ? text.slice(0, cut) : 'Unknown', text: cut > 0 && cut < 40 ? text.slice(cut + 2) : text, t: cm.senderTimestamp, hops: cm.pathLen === 255 ? 'direct' : (cm.pathLen & 0x3F), snr: cm.snr });
        } else if (m.contactMessage) {
          const dm = m.contactMessage, pre = hex(dm.pubKeyPrefix);
          const who = s.contacts.find((c) => c.pk.startsWith(pre));
          add(key.dm(who ? who.pk : pre), { from: who ? who.name : pre, text: String(dm.text || '').slice(0, 400), t: dm.senderTimestamp, hops: dm.pathLen === 255 ? 'direct' : (dm.pathLen & 0x3F), snr: dm.snr });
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
    add(k, m);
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
  async function send(text) {
    text = String(text || '').trim().slice(0, MAX_TEXT);
    if (!text || !conn || !s.active) return;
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

  return { s, on: bus.on, loadCompanions, connect, disconnect, send, retry, advert, open, key, teamChannel, dropTeamChannel, sendChannel };
})();

// In the Chasqui team channel, Chasqui lines read as words, as on the console and the handhelds.
const chqLine = (t) => { const m = chqParse(t); return m ? chqDescribe(m) : t; };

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
  chat.loadCompanions();
  const input = h('textarea', { class: 'composer-in', rows: 1, maxlength: MAX_TEXT, placeholder: 'Message on MeshCore', 'aria-label': 'MeshCore message' });
  const counter = h('span', { class: 'composer-n', text: `0/${MAX_TEXT}` });
  const count = () => { counter.textContent = `${input.value.length}/${MAX_TEXT}`; };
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
    if (next.length > MAX_TEXT) { counter.textContent = 'No room'; return; }   // never cut a message to fit a name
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
  function doSend() { const v = input.value; closeMenu(); input.value = ''; counter.textContent = `0/${MAX_TEXT}`; chat.send(v); }
  // MeshCore has no reply field, so a reply starts with @[Name], the mention the MeshCore app uses
  function reply(m) {
    const tag = `@[${mentionName(m.from)}] `;
    input.value = (tag + input.value.replace(/^@\[[^\]]*\]\s*/, '')).slice(0, MAX_TEXT);
    counter.textContent = `${input.value.length}/${MAX_TEXT}`;
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  let filter = '';
  // The layout is built once per status; updates only refresh the list, header and thread,
  // so the composer is never detached and typing is never interrupted.
  let shell = null, shellFor = '', listSig = '', threadSig = '', shownKey = null, frame = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
  const f = (n) => !filter || n.toLowerCase().includes(filter);
  const item = (k, label, sub, badge) => h('button', { class: `conv${chat.s.active === k ? ' on' : ''}`, type: 'button', onclick: () => chat.open(k) },
    h('span', { class: 'conv-av', text: label.replace(/[^\p{L}\p{N}#]/gu, '').slice(0, 2).toUpperCase() || '··' }),
    h('span', { class: 'conv-t' }, h('b', { text: label }), h('small', { text: sub })),
    badge ? h('span', { class: 'badge', text: badge }) : null);

  function build() {
    const search = h('input', { class: 'search', placeholder: 'Find a channel or contact', value: filter, 'aria-label': 'Search' });
    search.addEventListener('input', () => { filter = search.value.toLowerCase(); render(); });
    const items = h('div', { class: 'conv-items' });
    const head = h('div', { class: 'conv-head' });
    const thread = h('div', { class: 'thread' });
    const pane = h('section', { class: 'conv-pane glass' },
      h('header', { class: 'conv-top' }, head,
        h('button', { class: 'btn ghost sm', type: 'button', title: 'Announce your companion to the mesh', onclick: advertPanel }, icon('network', 14), 'Advert'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => chat.disconnect(), text: 'Release link' })),
      thread,
      h('footer', { class: 'composer' }, menu, input, counter, h('button', { class: 'btn primary', type: 'button', onclick: doSend, 'aria-label': 'Send' }, icon('send'))));
    clear(root).append(compact ? h('div', { class: 'chat-grid compact' }, pane) : h('div', { class: 'chat-grid' }, h('aside', { class: 'conv-list glass' }, search, items), pane));
    return { items, head, thread };
  }

  function render() {
    const s = chat.s;
    if (s.status !== 'online') {
      const sig = `${s.status}|${s.error}|${s.companions.map((c) => c.companion_name).join()}`;
      if (shellFor !== sig) { shellFor = sig; shell = null; clear(root).append(gate(s)); }
      return;
    }
    if (shellFor !== 'online' || !shell) { shellFor = 'online'; shell = build(); listSig = threadSig = ''; shownKey = null; }
    const unread = (k) => s.unread.get(k) || 0;
    // conversation list / picker: rebuilt only when something it shows changed
    const lsig = [filter, s.active, s.self?.name, s.channels.map((c) => `${c.idx}:${c.name}:${unread(chat.key.ch(c.idx))}:${lastText(chat.key.ch(c.idx))}`).join('|'),
      s.contacts.slice(0, 200).map((c) => `${c.pk}:${c.name}:${c.outPathLen}:${unread(chat.key.dm(c.pk))}`).join('|')].join('#');
    if (lsig !== listSig) {
      listSig = lsig;
      const title = s.active?.[0] === 'c' ? s.channels.find((c) => chat.key.ch(c.idx) === s.active)?.name : s.contacts.find((c) => chat.key.dm(c.pk) === s.active)?.name;
      const pill = h('span', { class: 'pill good' }, h('i', { class: 'dot' }), `${compact ? 'MeshCore' : 'Linked'} · ${s.self?.name || s.name}`);
      if (compact) {
        if (document.activeElement?.classList.contains('conv-select') && shell.head.contains(document.activeElement)) { listSig = ''; return paintThread(s); } // don't yank an open picker; it refreshes on the next update
        const picker = h('select', { class: 'select conv-select', 'aria-label': 'Conversation', onchange: (e) => chat.open(e.target.value) },
          h('optgroup', { label: 'Channels' }, s.channels.map((c) => { const k = chat.key.ch(c.idx); return h('option', { value: k, selected: k === s.active, text: `${c.name}${unread(k) ? ` (${unread(k)})` : ''}` }); })),
          h('optgroup', { label: 'Contacts' }, s.contacts.slice(0, 200).map((c) => { const k = chat.key.dm(c.pk); return h('option', { value: k, selected: k === s.active, text: `${c.name}${unread(k) ? ` (${unread(k)})` : ''}` }); })));
        clear(shell.head).append(picker, pill);
      } else {
        clear(shell.head).append(h('b', { text: title || 'Pick a conversation' }), pill);
        clear(shell.items).append(
          h('div', { class: 'conv-h', text: 'Channels' }),
          ...s.channels.filter((c) => f(c.name)).map((c) => item(chat.key.ch(c.idx), c.name, lastText(chat.key.ch(c.idx)), unread(chat.key.ch(c.idx)))),
          h('div', { class: 'conv-h', text: `Contacts · ${s.contacts.length}` }),
          ...s.contacts.filter((c) => f(c.name)).slice(0, 200).map((c) => item(chat.key.dm(c.pk), c.name, c.outPathLen < 0 ? 'no route yet · flood' : c.outPathLen === 0 ? 'direct' : `${c.outPathLen} hop route`, unread(chat.key.dm(c.pk)))));
      }
    }
    paintThread(s);
  }
  function paintThread(s) {
    const msgs = s.convos.get(s.active) || [];
    const tsig = `${s.active}|${verifyInfo().need}|${verifyInfo().feedOn}|` + msgs.map((m) => `${m.t}:${m.stage || ''}:${m.repeats?.length || 0}:${m.hops ?? ''}:${m.obs || 0}`).join('|');
    if (tsig === threadSig) return;
    threadSig = tsig;
    const t = shell.thread, switched = shownKey !== s.active;
    const atBottom = switched || t.scrollHeight - t.scrollTop - t.clientHeight < 60;
    shownKey = s.active;
    clear(t).append(...(msgs.length ? msgs.map(bubble) : [h('div', { class: 'empty big', text: 'No messages yet in this session. New ones appear here live.' })]));
    if (atBottom) t.scrollTop = t.scrollHeight;
  }
  function lastText(k) { const l = chat.s.convos.get(k); return l?.length ? l.at(-1).text.slice(0, 40) : ''; }
  function bubble(m) {
    const ex = m.mine ? explain(m) : null, v = m.mine ? verifyInfo(m) : null;
    const inTeam = !!chat.s.teamName && chat.s.active?.[0] === 'c' && chat.s.channels.some((c) => chat.key.ch(c.idx) === chat.s.active && c.name === chat.s.teamName);
    return h('div', { class: `msg${m.mine ? ' mine' : ''}` },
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
    const v = verifyInfo(m);
    if (v.on) steps.push([`Verified: ${v.need}+ ${v.where} observer${v.need === 1 ? '' : 's'} heard it`, v.ok]);
    drawer(`Message Detective`, h('div', null,
      h('div', { class: `verdict t-${ex.tone}` }, h('b', { text: ex.title }), h('p', { text: ex.text })),
      h('blockquote', { class: 'quote', text: m.text }),
      h('ol', { class: 'steps' }, steps.map(([l, ok]) => h('li', { class: ok ? 'ok' : '' }, h('i'), h('span', { text: l })))),
      h('dl', { class: 'kv' },
        kv('Sent', clock(m.t)), kv('Kind', m.kind === 'ch' ? 'Channel' : 'Direct message'),
        kv('Packet', m.hash ? m.hash.slice(0, 16) : 'not heard yet'), kv('Airtime', m.airtime ? `${Math.round(m.airtime)} ms` : '—'),
        kv('Repeats heard', String(m.repeats.length)), kv('Round trip', m.rtt ? `${(m.rtt / 1000).toFixed(1)} s` : '—'),
        v.on && v.feedOn ? kv('Observers heard it', `${v.n} (Verified at ${v.need})`) : null),
      v.on && !v.feedOn ? h('p', { class: 'fine', text: 'To verify messages, turn on Hoptics Network (Network page, CoreScope feed such as SacMesh).' }) : null,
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
  return () => { unsub(); unquick(); cancelAnimationFrame(frame); };
}
