// Hoptics Scope — Meshtastic: the node (its own Wi-Fi, a Hoptics MT radio's signed-in dashboard, a computer running Hoptics Link, or the Pi's USB), its mesh, and Meshtastic chat.
// Data comes from the Scope service (runtime.json); messages go out through the plugin settings,
// saved without a restart. Nothing here talks to the node directly.
import { h, clear, swap, icon, saveConfig, service, randomId, num, ago, dur, clock, prefs, geo, dist, compass, linkQuality, emitter } from './core.js';
import { HW } from './hw.js';
import { timeChart, ring, spark } from './charts.js';
import { dopplerMap } from './map.js';

export const MT_MAX_BYTES = 200;
const BROADCAST = 0xffffffff;
// LoRa settings behind each Meshtastic preset (spreading factor, bandwidth Hz, coding rate 4/x), for the map's chirps
const PRESET_RADIO = { LongFast: [11, 250000, 5], LongSlow: [12, 125000, 8], VeryLongSlow: [12, 62500, 8], MediumSlow: [10, 250000, 5], MediumFast: [9, 250000, 5], ShortSlow: [8, 250000, 5], ShortFast: [7, 250000, 5], LongModerate: [11, 125000, 8], ShortTurbo: [7, 500000, 5], LongTurbo: [11, 500000, 5] };
function mtRadio(l) {
  const p = l && (PRESET_RADIO[l.preset] || (l.sf && l.bw ? [l.sf, l.bw * 1000, l.cr || 5] : null));
  return p ? { spreading_factor: p[0], bandwidth: p[1], coding_rate: p[2] } : null;
}
export const mtSf = () => mtRadio(mt.snap()?.lora)?.spreading_factor || 11;   // LongFast unless the node says otherwise
const enc = new TextEncoder();
export const hwName = (n) => (n == null ? '—' : HW[n] ? HW[n].replace(/\b(\w)(\w*)/g, (_, a, b) => a + b.toLowerCase()).replace(/\bV(\d)/g, 'V$1').replace(/\bRak/g, 'RAK').replace(/\bTbeam/g, 'T-Beam').replace(/\bTlora/g, 'T-LoRa') : `Model ${n}`);
export const nodeName = (n) => (n ? n.long || n.short || n.id : '');
const statusTone = (s) => ({ live: 'good', connecting: 'warn', failed: 'bad' }[s] || 'mute');
const statusText = (m) => (!m || m.settings?.mt_mode === 'off' ? 'Off' : { live: 'Connected', connecting: 'Connecting…', failed: 'Not connected' }[m.state] || m.state);

// ---------- model ----------
export const mt = (() => {
  const bus = emitter();
  const local = new Map();      // messages the page queued, until the service reports them
  const unread = new Map();
  let lastSeen = 0, active = null, primed = false;
  const snap = () => service.st.snap?.meshtastic || null;
  service.on('change', () => {
    const m = snap();
    if (!m) return;
    for (const id of m.done || []) local.delete(id);
    for (const x of m.msgs || []) if (local.has(x.id)) local.delete(x.id);
    for (const l of local.values()) {          // never handed over (e.g. two tabs saved at once): say so instead of waiting forever
      if (l.st === 'queued' && Date.now() / 1000 - l.t > 30) { l.st = 'failed'; l.err = "it didn't reach the Scope service. Send it again"; }
    }
    for (const x of m.msgs || []) {
      if (primed && !x.mine && x.t > lastSeen) {
        if (x.k !== active) unread.set(x.k, (unread.get(x.k) || 0) + 1);
        bus.emit('incoming', x);
      }
    }
    lastSeen = Math.max(lastSeen, ...(m.msgs || []).map((x) => x.t || 0));
    primed = true;                 // what was already there when Scope opened is not "new"
    bus.emit('change');
  });
  function msgs() {
    const m = snap();
    return [...(m?.msgs || []), ...local.values()];
  }
  async function send(text, k, reply) {
    text = String(text || '').trim();
    while (enc.encode(text).length > MT_MAX_BYTES) text = text.slice(0, -1);
    if (!text || !k) return;
    const id = randomId();
    const dm = k.startsWith('d:');
    const item = { id, to: dm ? Number(k.slice(2)) : BROADCAST, ch: dm ? 0 : Number(k.slice(2)), text, ts: Date.now() };
    if (typeof reply === 'string' && /^[0-9a-f]{8}$/.test(reply)) item.reply = reply;    // Meshtastic's own reply link: other apps thread it
    local.set(id, { k, id, t: Date.now() / 1000, text, mine: true, st: 'queued', to: item.to, ch: item.ch, reply: item.reply });
    bus.emit('change');
    try {
      const done = new Set(snap()?.done || []);
      await saveConfig((cur) => ({ mt_outbox: [...(Array.isArray(cur.mt_outbox) ? cur.mt_outbox : []).filter((o) => o && !done.has(o.id)), item].slice(-20) }), { restart: false });
      service.load();
    } catch (e) {
      const l = local.get(id); if (l) { l.st = 'failed'; l.err = `couldn't hand it to the Scope service: ${e.message}`; }
      bus.emit('change');
    }
  }
  function open(k) { if (k === active && !unread.has(k)) return; active = k; unread.delete(k); bus.emit('change'); }
  return { snap, msgs, send, open, get active() { return active; }, unread, on: bus.on };
})();

// Plain-language status for a message you sent on Meshtastic.
export function mtExplain(m) {
  const dm = m.to !== BROADCAST;
  switch (m.st) {
    case 'queued': return { tone: 'mute', title: 'Queued', text: 'Handing it to the Scope service on the Pi.' };
    case 'sending': return { tone: 'mute', title: 'Sending', text: 'The service has it and is passing it to the node.' };
    case 'sent': return { tone: 'c1', title: 'Sent', text: dm ? 'The node transmitted it. Waiting for the other node to confirm.' : 'The node transmitted it. Listening for a neighbour passing it on.' };
    case 'heard': return { tone: 'good', title: dm ? 'Relayed' : 'Heard relayed', text: `A neighbour was heard passing it on${m.rtt ? ` after ${m.rtt} s` : ''}. ${dm ? 'Still waiting for the other node to confirm it arrived.' : 'Channel messages have no read receipt, but it is spreading.'}` };
    case 'delivered': return { tone: 'good', title: 'Delivered', text: `The other node confirmed it${m.rtt ? ` in ${m.rtt} s` : ''}.` };
    case 'failed': return { tone: 'bad', title: 'Not delivered', text: `${m.err ? m.err[0].toUpperCase() + m.err.slice(1) : 'It failed'}.` };
    case 'quiet': return { tone: 'warn', title: dm ? 'No receipt' : 'No echo heard', text: dm ? 'It went out, but no receipt came back. The other node may be off, out of range, or not have your key yet.' : 'It went out, but no neighbour was heard passing it on. Nobody nearby may be listening right now.' };
    case 'unknown': return { tone: 'mute', title: 'Unknown', text: 'Scope restarted before the node answered.' };
    default: return { tone: 'mute', title: '', text: '' };
  }
}

function myPos(m, home) {
  const me = (m?.nodes || []).find((n) => n.n === m?.my?.num);
  if (me?.lat && me?.lon) return { lat: me.lat, lon: me.lon };
  if (home?.latitude && home?.longitude) return { lat: home.latitude, lon: home.longitude };
  return null;
}
function nodesWithGeo(m, home) {
  const at = myPos(m, home);
  return (m?.nodes || []).filter((n) => n.n !== m.my?.num).map((n) => {
    const g = at && n.lat && n.lon ? geo(at.lat, at.lon, n.lat, n.lon) : null;
    return { ...n, km: g?.km ?? null, deg: g?.deg ?? null };
  });
}
export function mtMapNodes(m) {
  return (m?.nodes || []).filter((n) => n.n !== m?.my?.num && n.lat && n.lon).map((n) => ({ pk: `mt:${n.id}`, mt: true, name: nodeName(n), lat: n.lat, lon: n.lon, snr: n.snr, zero: n.hops === 0, repeater: /Router|Repeater/.test(n.role || ''), raw: n }));
}

// ---------- the Meshtastic page ----------
export function meshtasticView(root, { drawer, closeDrawer, home, goChat }) {
  const stopQuick = service.quick(true);
  let mapEl = null, mapCard = null, mapKey = -1, sort = 'last', q = '', editing = false, formDirty = false, lastDraw = 0, pending = 0;
  const body = h('div', { class: 'cards' });
  root.append(body);

  function connectCard(m) {
    const st = m?.settings || {};
    let mode = st.mt_mode === 'tcp' && st.mt_via === 'pc' ? 'pc' : (st.mt_mode || 'off');
    const host = h('input', { class: 'search', value: st.mt_host || '', placeholder: 'e.g. 10.0.0.42 or mynode.local', maxlength: 120, autocomplete: 'off', 'aria-label': "Node's Wi-Fi address" });
    const port = h('input', { class: 'search', value: st.mt_mode === 'hoptics' ? 443 : (st.mt_port || 4403), inputmode: 'numeric', maxlength: 5, 'aria-label': 'Port' });
    const pin = h('input', { class: 'search', type: 'password', value: '', inputmode: 'numeric', maxlength: 6, autocomplete: 'off', placeholder: st.mt_pin_set ? 'saved (type a new one to change it)' : '6 digits from the radio', 'aria-label': "Radio's web PIN" });
    let dev = st.mt_serial || '';
    const msg = h('p', { class: 'fine', 'aria-live': 'polite' });
    const fieldsBox = h('div');
    const seg = h('div', { class: 'seg' });
    const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => save() });
    host.addEventListener('input', () => { formDirty = true; });
    port.addEventListener('input', () => { formDirty = true; });
    pin.addEventListener('input', () => { formDirty = true; });
    function paint() {
      saveBtn.textContent = mode === 'off' ? 'Save' : 'Save and connect';
      clear(seg).append(...[['off', 'Off', null], ['tcp', 'Node Wi-Fi', 'wifi'], ['hoptics', 'Hoptics MT', 'shield'], ['pc', 'My computer', 'laptop'], ['serial', 'Pi USB', 'usb']].map(([v, l, ic]) => h('button', { type: 'button', class: mode === v ? 'on' : '', onclick: () => { mode = v; formDirty = true; paint(); } }, ic ? icon(ic, 14) : null, l)));
      host.placeholder = mode === 'pc' ? "your computer's address, e.g. 10.0.0.23" : 'e.g. 10.0.0.42 or mynode.local';
      host.setAttribute('aria-label', mode === 'pc' ? "Computer's address" : mode === 'hoptics' ? "Radio's address" : "Node's Wi-Fi address");
      const ports = m?.serial_ports || [];
      if (mode === 'hoptics' && port.value === '4403') port.value = 443;
      if (mode === 'tcp' && port.value === '443') port.value = 4403;
      clear(fieldsBox).append(...(mode === 'hoptics' ? [
        h('p', { class: 'fine', text: "For a radio running Hoptics MT with Wi-Fi on (colour-screen boards like the Heltec V4 kits, T-Deck Plus and ThinkNode M9 have no Meshtastic Wi-Fi API, so Node Wi-Fi can't reach them). Scope signs in to the radio's own dashboard with its web PIN, over HTTPS, and every phone, tablet or computer that opens Scope sees it. You can keep using the radio's dashboard and the phone app at the same time." }),
        h('ol', { class: 'howto fine' },
          h('li', { text: "On the radio: Settings > Connect > Web page shows its address and 6-digit PIN." }),
          h('li', { text: 'To see and send channel messages from Scope, turn on Web chat on the radio (Settings > Connect). Direct messages stay on the radio.' }),
          h('li', { text: 'Enter the address and PIN below, then Save and connect.' })),
        h('div', { class: 'form' }, h('label', null, "Radio's address", host), h('label', null, 'Web PIN', pin), h('label', null, 'Port (usually 443)', port)),
        h('p', { class: 'fine', text: "Scope trusts the radio's HTTPS certificate the first time it connects after each Save and refuses a different one after that. A wrong PIN stops Scope trying until you save again, so it can't lock you out. If you make a new PIN on the radio, enter it here. The PIN is kept in Scope's settings on the Pi (signed-in openHop users only) and never shown on this page." })]
        : mode === 'tcp' ? [
        h('p', { class: 'fine', text: 'For an ESP32 node (Heltec, T-Deck, Station G2 and similar) with Wi-Fi turned on in the Meshtastic app (Network, Wi-Fi). It can sit anywhere on the same network as this repeater, and every phone, tablet or computer that opens Scope sees it. Turning on Wi-Fi turns off the node\'s Bluetooth, and over Wi-Fi it talks to one app at a time, so while Scope is connected the Meshtastic phone app can\'t connect to this node. nRF52 nodes (RAK, T-Echo, T1000-E) have no Wi-Fi: use USB.' }),
        h('div', { class: 'form' }, h('label', null, "Node's address", host), h('label', null, 'Port (usually 4403)', port))]
        : mode === 'pc' ? [
          h('p', { class: 'fine', text: 'For a node plugged into a computer (Windows, Mac, Linux, or a Linux handheld like the Cardputer Zero) instead of the Pi. Works with any Meshtastic node, nRF52 included. A small program on that computer, Hoptics Link, passes the node\'s data to Scope over your network, and every phone, tablet or computer that opens Scope sees it. The computer has to stay on with Hoptics Link running. Phones and tablets can\'t share a plugged-in node this way.' }),
          h('ol', { class: 'howto fine' },
            h('li', null, 'Get Hoptics Link and set it up: ', h('a', { class: 'linkish', href: 'https://github.com/Languskhan/hoptics-scope#hoptics-link-a-node-plugged-into-your-computer', target: '_blank', rel: 'noopener noreferrer', text: 'how-to on GitHub' }), '.'),
            h('li', { text: `Plug the node into the computer with a data cable and close the Meshtastic app or anything else using it.` }),
            h('li', null, 'Run ', h('code', { text: `python hoptics_link.py --allow ${location.hostname || 'this-repeater'}` }), ` (${location.hostname ? "that's this repeater's address" : "your repeater's address"}).`),
            h('li', { text: "Enter that computer's address below, then Save and connect." })),
          h('div', { class: 'form' }, h('label', null, "Computer's address", host), h('label', null, 'Port (usually 4403)', port))]
        : mode === 'serial' ? [
          h('p', { class: 'fine', text: 'Plug the node into one of the Pi\'s USB ports with a data cable, then pick it here. Works with any Meshtastic node, and the phone app can still use the node over Bluetooth.' }),
          ports.length ? h('div', { class: 'portlist' }, ports.map((p) => h('button', { type: 'button', class: `portrow${dev === p.path || dev === p.dev ? ' on' : ''}`, disabled: p.busy && dev !== p.path && dev !== p.dev, onclick: () => { dev = p.path; formDirty = true; paint(); } },
            icon('usb', 16), h('span', null, h('b', { text: p.name }), h('small', { class: 'mono', text: p.dev })), p.busy ? h('span', { class: 'pill warn sm', text: `in use by ${p.by}` }) : null)))
            : h('div', { class: 'empty', text: 'No USB serial devices found on the Pi. Plug the node in; this list refreshes about every 30 seconds.' }),
          h('p', { class: 'fine', text: 'Ports another program already has open are greyed out, so Scope can never take your repeater\'s own radio.' })]
          : [h('p', { class: 'fine', text: 'Meshtastic is off. Turn it on to see a Meshtastic node\'s mesh and chat on it from Scope.' })]));
    }
    paint();
    const save = async () => {
      const patch = { mt_mode: mode === 'pc' ? 'tcp' : mode, mt_via: mode === 'pc' ? 'pc' : 'node' };
      if (mode === 'tcp' || mode === 'pc' || mode === 'hoptics') {
        const p = parseInt(port.value, 10);
        const hv = host.value.trim().toLowerCase();
        if (!/^[a-z0-9.:-]{1,120}$/.test(hv) || !(p > 0 && p < 65536)) { msg.textContent = `Enter the ${mode === 'pc' ? 'computer' : mode === 'hoptics' ? 'radio' : 'node'}'s address on your network and a port from 1 to 65535.`; return; }
        Object.assign(patch, { mt_host: hv, mt_port: p });
      }
      if (mode === 'hoptics') {
        const pv = pin.value.trim();
        if (pv && !/^\d{6}$/.test(pv)) { msg.textContent = 'The PIN is the 6 digits on the radio (Settings > Connect > Web page).'; return; }
        if (!pv && !st.mt_pin_set) { msg.textContent = "Enter the radio's 6-digit web PIN."; return; }
        if (pv) patch.mt_pin = pv;
        patch.mt_trust = randomId();          // a Save means: trust the certificate this radio shows next
      }
      if (mode === 'serial') {
        if (!dev) { msg.textContent = 'Pick the USB port the node is plugged into.'; return; }
        patch.mt_serial = dev;
      }
      msg.textContent = 'Saving…';
      try { await saveConfig(patch); pin.value = ''; msg.textContent = mode === 'off' ? 'Saved. Meshtastic is off.' : 'Saved. The service restarts and connects to the node within a few seconds.'; editing = false; formDirty = false; setTimeout(() => service.load(), 4000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
    };
    return h('section', { class: 'card glass span2' },
      h('header', { class: 'card-h' }, h('h3', { text: 'Connect a Meshtastic node' }), h('span', { class: `pill ${statusTone(m?.state)}` }, h('i', { class: 'dot' }), statusText(m))),
      h('div', { class: 'setting' }, h('span', { text: 'How it connects' }), seg), fieldsBox,
      h('div', { class: 'row gap' }, saveBtn, m && m.settings?.mt_mode !== 'off' && editing ? h('button', { class: 'btn ghost', type: 'button', onclick: () => { editing = false; formDirty = false; draw(); }, text: 'Cancel' }) : null),
      msg,
      h('ul', { class: 'checks' }, ['Scope only sends the text messages you send from its chat: no settings changes, no admin commands', 'Wi-Fi nodes, Hoptics MT radios and computers must be on your own network; nothing is reached over the internet', 'Messages stay on the Pi (last 200), readable only by signed-in openHop users'].map((t) => h('li', { text: t }))));
  }

  function draw() {
    const m = mt.snap();
    const on = m && m.settings?.mt_mode !== 'off';
    const out = [];
    if (service.st.err && !m) out.push(h('div', { class: 'verdict t-warn span2' }, h('b', { text: 'Service' }), h('p', { text: service.st.err })));
    if (!on || editing || m.state !== 'live') {
      out.push(connectCard(m));
      if (on && m.error) out.push(h('div', { class: 'verdict t-bad span2' }, h('b', { text: m.state === 'failed' ? 'Not connected' : 'Connecting' }), h('p', { text: m.error })));
      if (!on || m.state !== 'live') { put(out); return; }
    }
    if (m.settings?.mt_mode === 'hoptics' && m.hx && !m.hx.chat) out.push(h('div', { class: 'verdict t-warn span2' }, h('b', { text: 'Web chat is off on the radio' }), h('p', { text: 'Turn on Web chat on the radio (Settings > Connect) to see and send its channel messages here. Direct messages always stay on the radio.' })));
    const me = (m.nodes || []).find((n) => n.n === m.my?.num) || {};
    const loc = m.local || {};
    const others = nodesWithGeo(m, home());
    const heardHour = others.filter((n) => n.last && Date.now() / 1000 - n.last < 3600).length;
    const hero = h('section', { class: 'hero glass span2 mt-hero' },
      h('div', { class: 'hero-l' },
        h('div', { class: 'eyebrow', text: 'Meshtastic node' }),
        h('h1', { class: 'hero-name', text: m.my.long || m.my.id || '—' }),
        h('div', { class: 'chips' },
          h('span', { class: 'chip c3', text: m.my.short || '—' }), h('span', { class: 'chip mono', text: m.my.id }),
          h('span', { class: 'chip', text: m.my.board || hwName(m.my.hw) }), m.my.fw ? h('span', { class: 'chip', text: `fw ${m.my.fw}` }) : null,
          m.my.role ? h('span', { class: 'chip', text: m.my.role }) : null,
          m.lora?.region ? h('span', { class: 'chip', text: `${m.lora.region} · ${m.lora.preset || '—'} · ${m.lora.hop || '?'} hops` }) : null,
          m.my.hoptics ? h('span', { class: 'chip c1', text: m.hx?.ui || 'Hoptics MT' }) : null),
        h('div', { class: 'hero-stats' }, hs('Nodes known', num((m.nodes || []).length)), hs('Heard this hour', num(heardHour)), hs('Online (node says)', num(loc.online)), hs('Connected', ago(m.since).replace(' ago', ''))),
        h('p', { class: 'hero-note' }, h('i', { class: 'dot t-good' }), ` Linked ${m.settings.mt_mode === 'hoptics' ? `to the Hoptics MT radio at ${m.settings.mt_host}, signed in over HTTPS` : m.settings.mt_mode === 'tcp' ? (m.settings.mt_via === 'pc' ? `through Hoptics Link on ${m.settings.mt_host}` : `over Wi-Fi to ${m.settings.mt_host}`) : `over USB (${m.settings.mt_serial.split('/').pop()})`}. `,
          h('button', { class: 'linkish', type: 'button', onclick: () => { editing = true; draw(); }, text: 'Change' }),
          m.settings.mt_mode === 'hoptics' ? [' · ', h('a', { class: 'linkish', href: `https://${m.settings.mt_host}${m.settings.mt_port && m.settings.mt_port !== 443 && m.settings.mt_port !== 4403 ? `:${m.settings.mt_port}` : ''}/hoptics`, target: '_blank', rel: 'noopener noreferrer', text: "Open the radio's Hoptics dashboard" })] :
          m.settings.mt_mode === 'tcp' && m.settings.mt_via !== 'pc' ? [' · ', h('a', { class: 'linkish', href: `https://${m.settings.mt_host}/`, target: '_blank', rel: 'noopener noreferrer', text: "Open the node's own web page" })] : null)),
      h('div', { class: 'rings' },
        ring((me.bat > 100 ? 1 : (me.bat || 0) / 100), { label: me.bat > 100 ? 'USB' : `${num(me.bat)}%`, sub: me.v ? `Battery · ${num(me.v, 2)} V` : 'Battery', tone: me.bat != null && me.bat < 20 ? 'bad' : 'good', size: 104 }),
        ring(Math.min(1, (me.cu ?? loc.cu ?? 0) / 50), { label: `${num(me.cu ?? loc.cu, 1)}%`, sub: 'Channel use', tone: (me.cu ?? 0) > 25 ? 'warn' : 'c1', size: 104 }),
        ring(Math.min(1, (me.au ?? loc.au ?? 0) / 10), { label: `${num(me.au ?? loc.au, 1)}%`, sub: 'Airtime (tx)', tone: 'c3', size: 104 })));
    const tiles = h('div', { class: 'tiles span2' },
      mtile('Packets received', num(loc.rx), `${num(loc.bad)} unreadable · ${num(loc.dupe)} duplicates`),
      mtile('Packets sent', num(loc.tx), `${num(loc.relay)} relayed for others`),
      mtile('Noise floor', loc.noise != null ? num(loc.noise) : '—', loc.noise != null ? 'dBm, from the node' : 'not reported by this firmware'),
      mtile('Uptime', dur(me.up), `${num(m.my.reboots)} restarts`),
      mtile('Traffic / hour', num((m.per_min || []).reduce((a, p) => a + p[1], 0)), 'packets the node passed to Scope'),
      mtile('Channels', num((m.channels || []).length), (m.channels || []).map((c) => c.name).join(' · ').slice(0, 60)));
    const hist = m.hist || [];
    const charts = h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Node health · 24h' }), h('span', { class: 'muted', text: 'Sampled every 5 minutes while Scope is connected' })),
      hist.length > 1 ? timeChart([{ name: 'Battery %', color: '#3ee08f', points: hist.map((x) => [x[0], x[1] > 100 ? 100 : x[1]]) }, { name: 'Channel use %', color: '#5fe1ff', points: hist.map((x) => [x[0], x[2]]) }, { name: 'Airtime %', color: '#9b8cff', points: hist.map((x) => [x[0], x[3]]), fill: false }], { unit: '%', height: 220 })
        : h('div', { class: 'empty', text: 'Collecting. The first points appear 5 minutes after connecting.' }));
    const at = myPos(m, home());
    const placed = mtMapNodes(m);
    // the map is built once per visit (and again only when nodes with a position come or go), so zoom and pan stay put
    if (at && (!mapEl || mapKey !== placed.length)) { mapEl?.destroy?.(); mapKey = placed.length; mapEl = dopplerMap({ me: at, nodes: placed, radio: mtRadio(m.lora), onNode: (x) => nodeDrawer(x.raw) }); }
    // the map card stays in the page between redraws, so the radar sweep and your zoom never restart
    mapCard ||= { note: h('span', { class: 'muted' }), slot: h('div'), none: h('div', { class: 'empty big', text: 'Set a position on the node, or your repeater location in openHop, to see the map.' }) };
    mapCard.el ||= h('section', { class: 'card glass span2 scope-card' }, h('header', { class: 'card-h' }, h('h3', { text: 'Meshtastic map' }), mapCard.note), mapCard.slot);
    mapCard.note.textContent = `${placed.length} of ${others.length} nodes share a position`;
    const want = at ? mapEl : mapCard.none;
    if (mapCard.slot.firstChild !== want) clear(mapCard.slot).append(want);
    const search = h('input', { class: 'search', placeholder: 'Find a node', value: q, 'aria-label': 'Find a node' });
    search.addEventListener('input', () => { q = search.value.toLowerCase(); paintList(); search.focus(); });
    const list = h('section', { class: 'card glass span2' });
    const cols = [['long', 'Name'], ['hw', 'Hardware'], ['role', 'Role'], ['snr', 'SNR'], ['hops', 'Hops'], ['km', 'Distance'], ['bat', 'Battery'], ['last', 'Last heard']];
    function paintList() {
      const rows = others.filter((n) => !q || nodeName(n).toLowerCase().includes(q) || n.id.includes(q) || (n.short || '').toLowerCase().includes(q))
        .sort((a, b) => sort === 'long' || sort === 'role' ? nodeName(a).localeCompare(nodeName(b)) : sort === 'km' || sort === 'hops' ? (a[sort] ?? 1e9) - (b[sort] ?? 1e9) : (b[sort] ?? -1e9) - (a[sort] ?? -1e9));
      clear(list).append(h('header', { class: 'card-h' }, h('h3', { text: `Nodes · ${others.length}` }), search),
        h('div', { class: 'ntable mt-table', role: 'table' },
          h('div', { class: 'nrow head', role: 'row' }, cols.map(([k, l]) => h('button', { type: 'button', class: sort === k ? 'on' : '', onclick: () => { sort = k; paintList(); }, text: l }))),
          rows.slice(0, 300).map((n) => { const lq = linkQuality(n.snr, mtSf()); return h('button', { class: 'nrow', type: 'button', role: 'row', onclick: () => nodeDrawer(n) },
            h('span', { class: 'nname' }, h('i', { class: `dot t-${lq.tone}` }), h('b', { text: nodeName(n) }), h('small', { class: 'mono dim', text: ` ${n.short || ''}` }), n.mqtt ? h('span', { class: 'pill sm', text: 'MQTT' }) : null, n.fav ? h('span', { class: 'pill c1 sm', text: '★' }) : null),
            h('span', { class: 'dim', text: hwName(n.hw) }), h('span', { class: 'dim', text: n.role || '—' }),
            h('span', { class: 'mono', text: n.snr != null ? `${num(n.snr, 1)} dB` : '—' }), h('span', { class: 'mono dim', text: n.hops != null ? String(n.hops) : '—' }),
            h('span', { class: 'mono', text: dist(n.km) }), h('span', { class: 'mono dim', text: n.bat == null ? '—' : n.bat > 100 ? 'USB' : `${n.bat}%` }),
            h('span', { class: 'dim', text: ago(n.last) })); })));
    }
    paintList();
    out.push(hero, tiles, charts, mapCard.el, list);
    if ((m.notices || []).length) out.push(h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'From the node' })), (m.notices || []).slice().reverse().map((x) => h('p', { class: 'fine', text: `${clock(x.t)} · ${x.text}` }))));
    put(out);
  }
  // replace only the sections that changed, so the page doesn't flash or lose its scroll
  function put(out) {
    const prev = [...body.children];
    if (prev.length !== out.length) { clear(body).append(...out); return; }
    out.forEach((s, i) => swap(prev[i], s));
  }
  const hs = (l, v) => h('div', { class: 'hstat' }, h('b', { text: v }), h('span', { text: l }));
  const mtile = (label, value, sub) => h('div', { class: 'tile glass' }, h('div', { class: 'tile-top' }, h('span', { class: 'tile-l', text: label })), h('div', { class: 'tile-v' }, h('b', { class: 't-c3', text: value })), h('div', { class: 'tile-s', text: sub || '' }));

  function nodeDrawer(n) {
    const m = mt.snap();
    const at = myPos(m, home());
    const g = at && n.lat && n.lon ? geo(at.lat, at.lon, n.lat, n.lon) : null;
    const lq = linkQuality(n.snr, mtSf());
    const temp = (c) => (prefs.get('temp') === 'F' ? `${num(c * 9 / 5 + 32, 1)} °F` : `${num(c, 1)} °C`);
    drawer(nodeName(n), h('div', null,
      h('div', { class: 'node-hero' }, ring(lq.pct, { label: n.snr != null ? num(n.snr, 1) : '—', sub: 'dB SNR', tone: lq.tone, size: 120 }),
        h('div', null, h('div', { class: `verdict t-${lq.tone}` }, h('b', { text: n.snr == null ? 'Not heard directly yet' : `${lq.label} link` }), h('p', { text: n.hops === 0 ? 'Heard directly by your node.' : n.hops != null ? `${n.hops} hop${n.hops === 1 ? '' : 's'} away.` : 'Hop count unknown.' })))),
      h('dl', { class: 'kv' }, [['Short name', n.short || '—'], ['Node ID', n.id], ['Hardware', hwName(n.hw)], ['Role', n.role || '—'], ['Licensed ham', n.lic ? 'Yes' : 'No'],
        ['Distance', g ? `${dist(g.km)} ${compass(g.deg)} (${Math.round(g.deg)}°)` : 'No position shared'], ['Altitude', n.alt != null ? `${n.alt} m` : '—'],
        ['Battery', n.bat == null ? '—' : n.bat > 100 ? 'On external power' : `${n.bat}%${n.v ? ` · ${num(n.v, 2)} V` : ''}`], ['Channel use', n.cu != null ? `${num(n.cu, 1)}%` : '—'], ['Airtime', n.au != null ? `${num(n.au, 1)}%` : '—'],
        ['Uptime', n.up != null ? dur(n.up) : '—'], ['Signal', n.rssi ? `${num(n.snr, 1)} dB SNR · ${n.rssi} dBm` : '—'], ['Via MQTT', n.mqtt ? 'Yes, heard through the internet' : 'No'],
        ['Temperature', n.temp != null ? temp(n.temp) : '—'], ['Humidity', n.hum != null ? `${num(n.hum, 0)}%` : '—'], ['Pressure', n.press != null ? `${num(n.press, 1)} hPa` : '—'],
        ['Last heard', ago(n.last)], ['Position', n.lat ? `${n.lat.toFixed(4)}, ${n.lon.toFixed(4)}` : '—']].filter(([key, v]) => v !== '—' || ['Battery', 'Distance', 'Last heard'].includes(key)).map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
      h('div', { class: 'row gap' }, h('button', { class: 'btn primary', type: 'button', onclick: () => { mt.open(`d:${n.n}`); closeDrawer(); goChat('meshtastic'); } }, icon('chat'), 'Message'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard?.writeText(n.id) }, icon('copy'), 'Copy ID'))));
  }
  lastDraw = Date.now();
  draw();
  // redraw on news from the service, but never under someone's hands: not while the connect form
  // is being filled in, a drawer is open, or a search box has focus
  const ready = () => !formDirty && !document.querySelector('.drawer.open') && document.activeElement?.tagName !== 'INPUT' && !editing && root.isConnected;
  let lastSig = '';
  const un = service.on('change', () => {
    const m = mt.snap();
    const now = JSON.stringify([m?.state, m?.error, m?.settings, m?.nodes?.length, m?.nodes?.[0]?.last, m?.local, m?.hist?.length, m?.serial_ports, m?.notices?.length]);
    if (now === lastSig) return;
    clearTimeout(pending);
    const wait = Math.max(0, 5000 - (Date.now() - lastDraw));      // at most one redraw every 5 seconds
    pending = setTimeout(() => { if (ready()) { lastSig = now; lastDraw = Date.now(); draw(); } }, (m?.state !== 'live' || m?.settings?.mt_mode !== mt.snap()?.settings?.mt_mode) ? 0 : wait);
  });
  return () => { un(); stopQuick(); clearTimeout(pending); mapEl?.destroy?.(); };
}

// ---------- Meshtastic chat box ----------
export function mtChatView(root, { drawer, compact = false }) {
  const stopQuick = service.quick(true);
  let filter = '';
  const input = h('textarea', { class: 'composer-in', rows: 1, placeholder: 'Message on Meshtastic', 'aria-label': 'Meshtastic message' });
  const counter = h('span', { class: 'composer-n', text: `0/${MT_MAX_BYTES}` });
  const sizeOf = (t) => enc.encode(t).length;
  input.addEventListener('input', () => {
    while (sizeOf(input.value) > MT_MAX_BYTES) input.value = input.value.slice(0, -1);
    counter.textContent = `${sizeOf(input.value)}/${MT_MAX_BYTES}`;
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); } });
  function doSend() { const v = input.value; if (!v.trim() || !mt.active) return; input.value = ''; counter.textContent = `0/${MT_MAX_BYTES}`; mt.send(v, mt.active, replyTo?.k === mt.active ? replyTo.id : null); setReply(null); }
  // replying: a bar above the box shows what you're answering; Esc or × cancels
  let replyTo = null;
  const replyBar = h('div', { class: 'reply-bar', hidden: true });
  function setReply(x) {
    replyTo = x;
    replyBar.hidden = !x;
    if (!x) return clear(replyBar);
    clear(replyBar).append(icon('reply', 14), h('span', null, 'Replying to ', h('b', { text: x.name || 'node' }), h('small', { text: x.text.slice(0, 60) })),
      h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Cancel reply', onclick: () => setReply(null) }, icon('close', 14)));
    input.focus();
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && replyTo) { e.stopPropagation(); setReply(null); } });

  function convos(m) {
    const chans = (m?.channels || []).map((c) => ({ k: `c:${c.i}`, name: c.name, sub: c.open == null ? 'channel' : c.open ? 'open channel' : 'private channel' }));
    const nodes = new Map((m?.nodes || []).map((n) => [n.n, n]));
    const dmKeys = new Set(mt.msgs().filter((x) => x.k.startsWith('d:')).map((x) => x.k));
    if (mt.active?.startsWith('d:')) dmKeys.add(mt.active);
    const dms = [...dmKeys].map((k) => { const n = nodes.get(Number(k.slice(2))); return { k, name: n ? nodeName(n) : `!${Number(k.slice(2)).toString(16).padStart(8, '0')}`, sub: 'direct message' }; });
    return { chans, dms };
  }

  function render() {
    const m = mt.snap();
    clear(root);
    if (!m || m.settings?.mt_mode === 'off' || m.state !== 'live') {
      return root.append(h('div', { class: 'gate glass' }, h('div', { class: 'gate-ic mt' }, icon('meshtastic', 30)),
        h('h2', { text: !m || m.settings?.mt_mode === 'off' ? 'Connect a Meshtastic node' : m.state === 'connecting' ? 'Connecting to your Meshtastic node…' : 'Meshtastic node not connected' }),
        h('p', { text: !m || m.settings?.mt_mode === 'off' ? 'Plug a Meshtastic node into the Pi or into your computer, or point Scope at one on your Wi-Fi, to chat on Meshtastic here.' : m.error || 'Waiting for the node.' }),
        h('a', { class: 'btn primary', href: '#/meshtastic', text: 'Open Meshtastic setup' })));
    }
    const { chans, dms } = convos(m);
    if (!mt.active || ![...chans, ...dms].some((c) => c.k === mt.active)) {
      const first = chans[0]?.k || null;
      if (first !== mt.active) { mt.open(first); return; }   // opening redraws once by itself; drawing on here would draw twice
    }
    const all = mt.msgs();
    const lastText = (k) => { const l = all.filter((x) => x.k === k); return l.length ? l.at(-1).text.slice(0, 40) : ''; };
    const f = (n) => !filter || n.toLowerCase().includes(filter);
    let picker;
    if (compact) {
      picker = h('select', { class: 'select conv-select', 'aria-label': 'Conversation', onchange: (e) => (e.target.value === 'new' ? (e.target.value = mt.active, pickNode()) : mt.open(e.target.value)) },
        h('optgroup', { label: 'Channels' }, chans.map((c) => h('option', { value: c.k, selected: c.k === mt.active, text: `${c.name}${mt.unread.get(c.k) ? ` (${mt.unread.get(c.k)})` : ''}` }))),
        h('optgroup', { label: 'Direct' }, dms.map((c) => h('option', { value: c.k, selected: c.k === mt.active, text: `${c.name}${mt.unread.get(c.k) ? ` (${mt.unread.get(c.k)})` : ''}` })), h('option', { value: 'new', text: 'New direct message…' })));
    } else {
      const search = h('input', { class: 'search', placeholder: 'Find a channel or node', value: filter, 'aria-label': 'Search' });
      search.addEventListener('input', () => { filter = search.value.toLowerCase(); const keep = search.selectionStart; render(); const el = root.querySelector('.search'); el?.focus(); el?.setSelectionRange(keep, keep); });
      const item = (c) => h('button', { class: `conv${mt.active === c.k ? ' on' : ''}`, type: 'button', onclick: () => mt.open(c.k) },
        h('span', { class: 'conv-av mt', text: c.name.replace(/[^\p{L}\p{N}#]/gu, '').slice(0, 2).toUpperCase() || '··' }),
        h('span', { class: 'conv-t' }, h('b', { text: c.name }), h('small', { text: lastText(c.k) || c.sub })),
        mt.unread.get(c.k) ? h('span', { class: 'badge', text: mt.unread.get(c.k) }) : null);
      const pick = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => pickNode() }, icon('plus', 14), 'New message');
      picker = h('aside', { class: 'conv-list glass' }, search, h('div', { class: 'conv-h', text: 'Channels' }), chans.filter((c) => f(c.name)).map(item),
        h('div', { class: 'conv-h' }, h('span', { text: 'Direct messages' }), pick), dms.filter((c) => f(c.name)).map(item));
    }
    shown = mt.active;
    const msgs = all.filter((x) => x.k === mt.active).sort((a, b) => a.t - b.t);
    const title = [...chans, ...dms].find((c) => c.k === mt.active)?.name;
    const thread = h('div', { class: 'thread' }, msgs.length ? msgs.map(bubble) : h('div', { class: 'empty big', text: 'No messages here yet. New ones appear live.' }));
    const pane = h('section', { class: 'conv-pane glass' },
      h('header', { class: 'conv-top' }, compact ? picker : h('b', { text: title || 'Pick a conversation' }), h('span', { class: 'pill c3' }, h('i', { class: 'dot' }), `Meshtastic · ${m.my.short || m.my.id}`)),
      thread,
      replyBar, h('footer', { class: 'composer' }, input, counter, h('button', { class: 'btn primary', type: 'button', onclick: doSend, 'aria-label': 'Send on Meshtastic' }, icon('send'))));
    if (replyTo && replyTo.k !== mt.active) setReply(null);
    root.append(compact ? h('div', { class: 'chat-grid compact' }, pane) : h('div', { class: 'chat-grid' }, picker, pane));
    thread.scrollTop = thread.scrollHeight;
  }
  function bubble(x) {
    const ex = x.mine ? mtExplain(x) : null;
    const old = seen.has(x.id); seen.add(x.id);
    const to = x.reply ? mt.msgs().find((y) => y.k === x.k && (y.id === x.reply || (y.pid != null && (y.pid >>> 0).toString(16).padStart(8, '0') === x.reply))) : null;
    return h('div', { class: `msg${x.mine ? ' mine mt' : ''}${old ? ' seen' : ''}` },
      !x.mine ? h('div', { class: 'msg-from', text: x.name || '' }) : null,
      x.reply && !x.emoji ? h('div', { class: 'msg-q' }, icon('reply', 12), to ? h('span', null, h('b', { text: to.mine ? 'You' : to.name || 'node' }), ` ${to.text.slice(0, 60)}`) : h('span', { text: 'a message not shown here' })) : null,
      h('div', { class: 'msg-b', text: x.emoji ? `reacted ${x.text}` : x.text }),
      h('div', { class: 'msg-meta' }, h('span', { text: clock(x.t) }),
        !x.mine && !x.emoji && /^[0-9a-f]{8}$/.test(x.id || '') ? h('button', { class: 'reply-btn', type: 'button', 'aria-label': `Reply to ${x.name || 'this message'}`, onclick: () => setReply(x) }, icon('reply', 12), 'Reply') : null,
        x.mine ? h('button', { class: `det t-${ex.tone}`, type: 'button', onclick: () => detail(x) }, h('i', { class: 'dot' }), ex.title, ' ', icon('arrow', 12))
          : h('span', { text: [x.hops === 0 ? 'direct' : x.hops != null ? `${x.hops} hop${x.hops === 1 ? '' : 's'}` : '', x.snr != null && x.hops === 0 ? `${x.snr} dB` : '', x.mqtt ? 'via MQTT' : ''].filter(Boolean).join(' · ') })));
  }
  function detail(x) {
    const ex = mtExplain(x);
    const dm = x.to !== BROADCAST;
    const steps = [['Handed to Scope', x.st !== 'queued' && !(x.st === 'failed' && !x.pid)], ['Sent by the node', ['sent', 'heard', 'delivered', 'quiet'].includes(x.st)], ['Neighbour heard relaying', x.st === 'heard' || (x.st === 'delivered' && !dm)]];
    if (dm) steps.push(['Receipt from the other node', x.st === 'delivered']);
    drawer('Message status', h('div', null,
      h('div', { class: `verdict t-${ex.tone}` }, h('b', { text: ex.title }), h('p', { text: ex.text })),
      h('blockquote', { class: 'quote', text: x.text }),
      h('ol', { class: 'steps' }, steps.map(([l, ok]) => h('li', { class: ok ? 'ok' : '' }, h('i'), h('span', { text: l })))),
      h('dl', { class: 'kv' }, [['Sent', clock(x.t)], ['To', dm ? 'Direct message' : 'Channel'], ['Answer after', x.rtt ? `${x.rtt} s` : '—']].map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
      (x.st === 'failed' || x.st === 'quiet') ? h('button', { class: 'btn primary', type: 'button', onclick: () => mt.send(x.text, x.k) }, icon('retry'), 'Send again') : null,
      h('p', { class: 'fine', text: 'Meshtastic confirms a direct message when the other node receives it. For channel messages your node listens for a neighbour passing it on; if nobody does, it retries and then reports it.' })));
  }
  function pickNode() {
    const m = mt.snap();
    const nodes = (m?.nodes || []).filter((n) => n.n !== m.my?.num).sort((a, b) => (b.last || 0) - (a.last || 0));
    const s = h('input', { class: 'search', placeholder: 'Find a node', 'aria-label': 'Find a node' });
    const box = h('div', { class: 'portlist' });
    const paint = () => clear(box).append(nodes.filter((n) => !s.value || nodeName(n).toLowerCase().includes(s.value.toLowerCase()) || n.id.includes(s.value.toLowerCase())).slice(0, 80)
      .map((n) => h('button', { class: 'portrow', type: 'button', onclick: () => { mt.open(`d:${n.n}`); document.querySelector('.drawer-bg')?.click(); } }, h('span', null, h('b', { text: nodeName(n) }), h('small', { class: 'mono', text: `${n.id} · ${ago(n.last)}` })))));
    s.addEventListener('input', paint); paint();
    drawer('New direct message', h('div', null, s, box));
  }
  let shown = null, lastSig = '';
  const seen = new Set();
  // what the box shows; when this hasn't changed there is nothing to redraw (no flicker, no replayed animations)
  const sig = () => { const m = mt.snap(); return JSON.stringify([m?.state, m?.settings, mt.active, (m?.channels || []).map((c) => c.name), mt.msgs().filter((x) => x.k === mt.active || x.k.startsWith('d:')).map((x) => [x.id, x.k, x.st]), [...mt.unread]]); };
  const un = mt.on('change', () => {
    const now = sig();
    if (now === lastSig) return;
    lastSig = now;
    const typing = document.activeElement === input || (root.contains(document.activeElement) && document.activeElement?.tagName === 'INPUT');
    if (!typing || mt.active !== shown) { const keep = typing && document.activeElement === input; render(); if (keep) input.focus(); } else refreshThreadOnly();
  });
  function refreshThreadOnly() {
    const t = root.querySelector('.thread'); if (!t) return;
    const m = mt.msgs().filter((x) => x.k === mt.active).sort((a, b) => a.t - b.t);
    const atEnd = t.scrollHeight - t.scrollTop - t.clientHeight < 40;
    clear(t).append(...(m.length ? m.map(bubble) : [h('div', { class: 'empty big', text: 'No messages here yet.' })]));
    if (atEnd) t.scrollTop = t.scrollHeight;
    root.querySelectorAll('.conv-select option').forEach((o) => { const n = mt.unread.get(o.value); o.textContent = o.textContent.replace(/ \(\d+\)$/, '') + (n ? ` (${n})` : ''); });
  }
  lastSig = sig();
  render();
  return () => { un(); stopQuick(); };
}
