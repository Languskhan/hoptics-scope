// Hoptics Scope — core: DOM helper, auth, API, live packet feed, formatting.
// Security: every piece of mesh/radio text is set with textContent, never innerHTML.

import { signal } from './facts.js';
import { Minutes } from './counts.js';

export const PLUGIN_ID = 'hoptics.scope';
const TOKEN_KEY = 'pymc_jwt_token';      // set by the openHop dashboard login
const CLIENT_KEY = 'pymc_client_id';
const PREFS_KEY = 'hoptics.scope.prefs';

// ---------- DOM ----------
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'g', 'path', 'circle', 'line', 'rect', 'text', 'defs', 'linearGradient', 'radialGradient', 'stop', 'polyline', 'polygon', 'clipPath', 'ellipse', 'tspan']);

export function h(tag, attrs, ...kids) {
  const isSvg = SVG_TAGS.has(tag);
  const el = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k === 'text') el.textContent = String(v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

// Swap an element for a freshly built one only if it looks different, keeping list scroll positions.
// Returns the element now in the page. Used by timed refreshes so nothing jumps or re-animates.
export function swap(old, next) {
  if (!old?.isConnected) return next;
  if (old.isEqualNode(next)) return old;
  const tops = [...old.querySelectorAll('.scroll, .mini-list, .ptable, .drawer-b')].map((e) => e.scrollTop);
  old.replaceWith(next);
  next.querySelectorAll('.scroll, .mini-list, .ptable, .drawer-b').forEach((e, i) => { if (tops[i]) e.scrollTop = tops[i]; });
  return next;
}
// Keyboard focus inside an element (a mouse click doesn't count), so a refresh can leave it alone.
export const typingIn = (el) => { const a = document.activeElement; return !!(a && el.contains(a) && (a.matches(':focus-visible') || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))); };

// Inline icon set (stroke icons, 24px grid). Paths are constants we own.
const ICONS = {
  deck: 'M3 13h8V3H3zM13 21h8V11h-8zM13 3v6h8V3zM3 21h8v-6H3z',
  reach: 'M12 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2',
  insights: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  live: 'M3 12h4l3-8 4 16 3-8h4',
  nodes: 'M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M5 5l4.5 4.5M19 5l-4.5 4.5M5 19l4.5-4.5M19 19l-4.5-4.5',
  help: 'M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 17h.01',
  chat: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  system: 'M4 6h16v10H4zM8 20h8M12 16v4',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  close: 'M6 6l12 12M18 6L6 18',
  arrow: 'M7 17L17 7M9 7h8v8',
  pause: 'M8 5v14M16 5v14',
  play: 'M7 5l12 7-12 7z',
  send: 'M4 12l16-8-6 16-3-7z',
  search: 'M11 11m-7 0a7 7 0 1 0 14 0a7 7 0 1 0-14 0M21 21l-5-5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  reply: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v5',
  link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  alerts: 'M12 3l10 18H2zM12 10v5M12 18v.5',
  network: 'M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0M12 12v9M2 12a10 10 0 0 1 20 0',
  retry: 'M4 4v6h6M20 20v-6h-6M20 9a8 8 0 0 0-14.3-3L4 10M4 15a8 8 0 0 0 14.3 3L20 14',
  meshtastic: 'M3 19L9 5l4 9M11 19l6-14 4 14',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  resize: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  clockic: 'M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 7v5l3 2',
  laptop: 'M5 5h14v10H5zM2 19h20',
  usb: 'M12 3v14M12 3l-2 3h4zM8 10v3l4 2M16 9v3l-4 2M12 17m-2 0a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
  wifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01',
};
export function icon(name, size = 18) {
  return h('svg', { class: 'ico', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: ICONS[name] || '' }));
}

// The Hoptics "Reticle" mark.
export function reticle(size = 30) {
  return h('svg', { width: size, height: size, viewBox: '0 0 32 32', class: 'reticle', 'aria-hidden': 'true' },
    h('defs', null, h('linearGradient', { id: 'rg', x1: 0, y1: 0, x2: 1, y2: 1 }, h('stop', { offset: '0', 'stop-color': '#5fe1ff' }), h('stop', { offset: '1', 'stop-color': '#3cf5c4' }))),
    h('circle', { cx: 16, cy: 16, r: 12, fill: 'none', stroke: 'url(#rg)', 'stroke-width': 1.6 }),
    h('circle', { cx: 16, cy: 16, r: 6.5, fill: 'none', stroke: 'url(#rg)', 'stroke-width': 1.2, opacity: 0.7 }),
    h('circle', { cx: 16, cy: 16, r: 1.8, fill: '#5fe1ff' }),
    h('path', { d: 'M16 1v7M16 24v7M1 16h7M24 16h7', stroke: 'url(#rg)', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
}

// ---------- prefs ----------
export const prefs = (() => {
  let p = { units: 'mi', motion: true, verify: true, verifyN: 2 };
  try { Object.assign(p, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); } catch { /* storage may be blocked */ }
  return {
    get: (k) => p[k],
    set: (k, v) => { p[k] = v; try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ } },
  };
})();

// This repeater's own key: `key` is the start of it (hex), `full` the whole node once a server has named it.
export const self = { key: '', full: null };
export async function loadSelf(localHash) {
  self.key = String(localHash || '').replace(/^0x/i, '').replace(/[^0-9a-f]/gi, '').slice(0, 64).toUpperCase();
  try { const t = await api('/api/trace_info'), k = String(t?.hashes?.['4'] || '').replace(/^0x/i, ''); if (/^[0-9a-f]{8}$/i.test(k)) self.key = k.toUpperCase(); } catch (e) { if (e instanceof AuthError) throw e; /* older openHop: the short hash will do */ }
}

// ---------- auth + API ----------
export function token() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } }
export function clientId() { try { return localStorage.getItem(CLIENT_KEY) || ''; } catch { return ''; } }

export class AuthError extends Error {}

export async function api(path, { method = 'GET', body, timeout = 12000 } = {}) {
  const t = token();
  if (!t) throw new AuthError('signed-out');
  if (!/^\/(api|auth)\//.test(path)) throw new Error('blocked path');  // only same-origin repeater API
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(path, {
      method, signal: ctl.signal, credentials: 'same-origin', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 401 || r.status === 403) throw new AuthError('expired');
    const ct = r.headers.get('content-type') || '';
    if (!ct.includes('json')) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
    return j && typeof j === 'object' && 'data' in j && 'success' in j ? j.data : j;
  } catch (e) {                                    // say what happened in plain words
    if (e?.name === 'AbortError') throw new Error('openHop took too long to answer (timeout).');
    if (e instanceof TypeError) throw new Error("Couldn't reach openHop. Check that your repeater is on and on the same network.");
    throw e;
  } finally { clearTimeout(timer); }
}

// Packets a minute, counted from openHop's stored packets and shared by every page.
export const minutes = new Minutes((from, to, limit) => api(`/api/airtime_data?start_timestamp=${from}&end_timestamp=${to}&limit=${limit}`, { timeout: 45000 }));

// openHop replaces the plugin's settings whole, so merge a change into what is saved (alerts, network,
// Meshtastic and the shared dashboard layout all live there). Saves run one at a time so two quick
// changes can't overwrite each other. restart:false keeps the service running (used for chat sends).
let saveChain = Promise.resolve();
export function saveConfig(patch, { restart = true } = {}) {
  const run = async () => {
    const cur = await api(`/api/plugins/settings?id=${PLUGIN_ID}`);
    // never build on settings that couldn't be read: saving would wipe the rest
    if (!cur?.config || typeof cur.config !== 'object' || Array.isArray(cur.config)) throw new Error("openHop didn't return Scope's settings, so nothing was saved. Try again.");
    const base = cur.config;
    const config = { ...base, ...(typeof patch === 'function' ? patch(base) : patch) };
    return api('/api/plugins/settings', { method: 'POST', body: { id: PLUGIN_ID, restart, config } });
  };
  const p = saveChain.then(run, run);
  saveChain = p.catch(() => {});
  return p;
}

// The version of this page, from openhop-plugin.json at build time.
export const UI_VERSION = typeof __SCOPE_VERSION__ === 'string' ? __SCOPE_VERSION__ : '';

// The service's latest report (alerts, Hoptics Network, Meshtastic), shared by every page.
export const service = (() => {
  const bus = emitter();
  const st = { snap: null, err: '', at: 0 };
  let inflight = null, fast = 0, timer = 0;
  async function load() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const r = await api(`/api/plugins/runtime?id=${PLUGIN_ID}`);
        st.snap = r?.exists ? r.runtime : null;
        st.err = r?.exists ? '' : 'The Scope service has not reported yet. Make sure Hoptics Scope is started on the Plugins page.';
      } catch (e) { st.err = e.message; }
      st.at = Date.now(); inflight = null; bus.emit('change', st.snap); return st.snap;
    })();
    return inflight;
  }
  function loop() {
    clearTimeout(timer);
    timer = setTimeout(async () => { if (document.visibilityState === 'visible' || !fast) await load(); loop(); }, fast ? 2500 : 30000);
  }
  // pages that show live Meshtastic data ask for quick updates while they are open
  function quick(on) { fast = Math.max(0, fast + (on ? 1 : -1)); if (on) load(); loop(); return () => quick(false); }
  return { st, load, on: bus.on, quick, start: () => { load(); loop(); } };
})();

export function randomId() {
  const b = new Uint8Array(6); crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

// Keep the shared dashboard session alive while Scope is open.
export function startSessionRefresh() {
  setInterval(async () => {
    const id = clientId();
    if (!token() || !id) return;
    try {
      const r = await fetch('/auth/refresh', { method: 'POST', headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: id }) });
      if (!r.ok) return;
      const j = await r.json();
      const nt = j?.token || j?.access_token || j?.data?.token;
      if (typeof nt === 'string' && nt.split('.').length === 3) localStorage.setItem(TOKEN_KEY, nt);
    } catch { /* next round */ }
  }, 10 * 60 * 1000);
}

export function wsUrl(path, params) {
  const q = new URLSearchParams(params);
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${path}?${q}`;
}

// ---------- tiny event bus ----------
export function emitter() {
  const m = new Map();
  return {
    on(e, f) { (m.get(e) || m.set(e, new Set()).get(e)).add(f); return () => m.get(e)?.delete(f); },
    emit(e, ...a) { m.get(e)?.forEach((f) => { try { f(...a); } catch (err) { console.error(err); } }); },
  };
}

// ---------- live packet feed (/ws/packets) ----------
export const MAX_PACKETS = 600;
export const feed = (() => {
  const bus = emitter();
  let ws = null, tries = 0, timer = null, lastMsg = 0;
  const state = { status: 'idle', packets: [] };

  function push(p) {
    if (!p || typeof p !== 'object') return;
    state.packets.unshift(p);
    if (state.packets.length > MAX_PACKETS) state.packets.length = MAX_PACKETS;
    bus.emit('packet', p);
  }
  function setStatus(s) { state.status = s; bus.emit('status', s); }

  function connect() {
    const t = token();
    if (!t) return setStatus('signed-out');
    if (ws && ws.readyState <= 1) return;
    setStatus(tries ? 'reconnecting' : 'connecting');
    ws = new WebSocket(wsUrl('/ws/packets', { token: t, client_id: clientId() }));
    ws.onopen = () => { if (lastMsg) seed(); tries = 0; lastMsg = Date.now(); setStatus('live'); };
    ws.onmessage = (ev) => {
      lastMsg = Date.now();
      if (typeof ev.data !== 'string' || ev.data.length > 65536) return;
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'packet') push(m.data);
      else if (m.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));
      else if (m.type === 'stats' || m.type === 'system_stats' || m.type === 'packet_stats') bus.emit('stats', m.type, m.data);
    };
    ws.onclose = (ev) => {
      ws = null;
      if (ev.code === 1008 || ev.code === 4001 || ev.code === 4003) return setStatus('signed-out');
      tries = Math.min(tries + 1, 6);
      setStatus('reconnecting');
      clearTimeout(timer);
      timer = setTimeout(connect, Math.min(30000, 1000 * 2 ** tries));
    };
  }
  setInterval(() => { if (ws && ws.readyState === 1) { ws.send(JSON.stringify({ type: 'ping' })); if (Date.now() - lastMsg > 70000) ws.close(); } }, 30000);

  async function seed() {
    try {
      const list = await api('/api/recent_packets?limit=200');
      if (!Array.isArray(list)) return;            // add what the live feed missed (first load, or while it was cut off), never twice
      const id = (p) => `${p.packet_hash}|${Math.round(p.timestamp * 100)}|${p.transmitted ? 1 : 0}`, have = new Set(state.packets.map(id));
      state.packets = [...state.packets, ...list.filter((p) => p && !have.has(id(p)))].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX_PACKETS); bus.emit('seed');
    } catch { /* live feed will fill it */ }
  }
  return { state, on: bus.on, connect, seed };
})();

// ---------- MeshCore vocabulary ----------
export const PAYLOAD = { 0: 'Request', 1: 'Response', 2: 'Direct text', 3: 'Ack', 4: 'Advert', 5: 'Group text', 6: 'Group data', 7: 'Anon request', 8: 'Path', 9: 'Trace', 10: 'Multipart', 11: 'Control', 15: 'Raw' };
export const PAYLOAD_KEY = { 0: 'req', 1: 'resp', 2: 'dm', 3: 'ack', 4: 'advert', 5: 'grp', 6: 'grp', 7: 'req', 8: 'path', 9: 'trace', 10: 'raw', 11: 'ctrl', 15: 'raw' };
export const ROUTE = { 0: 'Transport flood', 1: 'Flood', 2: 'Direct', 3: 'Transport direct' };
export const typeName = (t) => PAYLOAD[t] ?? `Type ${t}`;
export const routeName = (r) => ROUTE[r] ?? `Route ${r}`;

// ---------- formatting ----------
// a usable place on the map, or null: both numbers, in range, and not the 0,0 a node sends when it has no location
export const place = (lat, lon) => { const a = lat == null || lat === '' ? NaN : Number(lat), b = lon == null || lon === '' ? NaN : Number(lon); return Math.abs(a) <= 85 && Math.abs(b) <= 180 && !(Math.abs(a) < 0.01 && Math.abs(b) < 0.01) ? [a, b] : null; };
export const num = (n, d = 0) => (n == null || !isFinite(n) ? '—' : Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));
export function ago(sec) {
  if (!sec || !isFinite(sec)) return '—';
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export function dur(sec) {
  if (sec == null || !isFinite(sec)) return '—';
  const d = Math.floor(sec / 86400), hh = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${hh}h` : hh ? `${hh}h ${m}m` : `${m}m`;
}
export const clock = (sec, secs = true) => (!isFinite(sec) || Math.abs(sec) > 8e12 ? '—' : new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(secs ? { second: '2-digit' } : {}), hour12: prefs.get('clock24') ? false : undefined }));
export const bytes = (b) => { if (b == null || b === '' || !isFinite(b)) return '—'; b = Number(b); const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (b >= 1024 && i < 4) { b /= 1024; i++; } return `${b.toFixed(i ? 1 : 0)} ${u[i]}`; };
export const short = (s, n = 8) => (typeof s === 'string' ? s.slice(0, n) : '—');
export const hex = (u8) => Array.from(u8 || [], (b) => b.toString(16).padStart(2, '0')).join('');

// Great-circle distance (km) and initial bearing (deg).
export function geo(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  const km = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  const y = Math.sin(dLon) * Math.cos(lat2 * rad);
  const x = Math.cos(lat1 * rad) * Math.sin(lat2 * rad) - Math.sin(lat1 * rad) * Math.cos(lat2 * rad) * Math.cos(dLon);
  return { km, deg: (Math.atan2(y, x) / rad + 360) % 360 };
}
export const tempText = (c) => (c == null || !isFinite(c) ? '—' : prefs.get('temp') === 'F' ? `${num((c * 9) / 5 + 32, 1)}°F` : `${num(c, 1)}°C`);
export const dist = (km) => (km == null || !isFinite(km) ? '—' : prefs.get('units') === 'km' ? `${km.toFixed(km < 10 ? 1 : 0)} km` : `${(km * 0.621371).toFixed(km < 16 ? 1 : 0)} mi`);
export const compass = (deg) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];

// Link quality from SNR, judged for the spreading factor in use (yours unless another is given).
export const radio = { sf: 9 };
export const linkQuality = (snr, sf = radio.sf) => signal(snr, sf);

// Judged against this radio's own quietest reading, so boards with a receive
// amplifier (Station G2/G3 and similar) that read higher are not called noisy.
export function noiseVerdict(dbm, baseline) {
  if (dbm == null || !isFinite(dbm)) return { label: 'No reading', tone: 'mute', text: 'The radio has not reported a noise floor yet.' };
  if (baseline == null || !isFinite(baseline)) return { label: 'Measuring', tone: 'mute', text: 'Building a baseline from this radio\'s own readings. Check back after a few hours.' };
  const d = dbm - baseline;
  if (d <= 3) return { label: 'Normal', tone: 'good', text: `Within ${Math.max(0, d).toFixed(1)} dB of this radio's usual quiet level this week (${baseline.toFixed(1)} dBm). Nothing unusual is adding noise.` };
  if (d <= 8) return { label: 'Raised', tone: 'warn', text: `${d.toFixed(1)} dB above this radio's usual quiet level (${baseline.toFixed(1)} dBm). Something nearby is adding noise; weak nodes may be missed. Worth watching.` };
  return { label: 'Noisy', tone: 'bad', text: `${d.toFixed(1)} dB above this radio's usual quiet level (${baseline.toFixed(1)} dBm). Strong nearby noise is hiding weak signals. Look for a noisy power supply, charger or light, or a strong transmitter nearby. A filter only helps with a transmitter on another frequency.` };
}

// Path field may be null, an array, or a hex string. Return array of hop hashes.
export function hops(path, size = 1) {
  if (!path) return [];
  if (Array.isArray(path)) return path.map(String).slice(0, 64);
  if (typeof path === 'string' && path.trim().startsWith('[')) {
    try { const a = JSON.parse(path); if (Array.isArray(a)) return a.map((x) => String(x).replace(/[^0-9a-f]/gi, '').slice(0, 8)).filter(Boolean).slice(0, 64); } catch { /* fall through */ }
  }
  if (typeof path === 'string') {
    const clean = path.replace(/[^0-9a-f]/gi, '');
    const w = Math.max(1, Math.min(4, size || 1)) * 2;
    const out = [];
    for (let i = 0; i + w <= clean.length && out.length < 64; i += w) out.push(clean.slice(i, i + w));
    return out;
  }
  return [];
}
