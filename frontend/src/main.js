// Hoptics Scope — app shell, views and drill-down drawer.
import { h, clear, swap, typingIn, icon, reticle, api, AuthError, feed, token, prefs, startSessionRefresh, saveConfig, service, UI_VERSION, loadSelf, radio, minutes, typeName, routeName, PAYLOAD_KEY, num, ago, dur, clock, bytes, short, geo, dist, compass, linkQuality, noiseVerdict, hops, place } from './core.js';
import { snrLimit, GOOD_DB, FAIR_DB, dropInfo, whereWent, pathStory, HELP, CHECKED } from './facts.js';
import { spark, timeChart, bars, ring, radar, heatmap, sankey, honeycomb, linkScatter, nodeTone } from './charts.js';
import { chatView, chat } from './chat.js';
import { dopplerMap } from './map.js';
import { networkView } from './network.js';
import { reachView, openInReach } from './reach.js';
import { insightsView } from './insights.js';
import { airtimeMs } from './insightlib.js';
import { mt, mtSf, meshtasticView, mtChatView, mtMapNodes } from './mt.js';

const C = { c1: '#5fe1ff', c2: '#3cf5c4', c3: '#9b8cff', warn: '#ffb84d', bad: '#ff5d73', good: '#3ee08f' };
const NAV = [['deck', 'Command Deck'], ['live', 'Live Traffic'], ['nodes', 'Scope & Nodes'], ['reach', 'Reach'], ['insights', 'Insights'], ['meshtastic', 'Meshtastic'], ['network', 'Network'], ['chat', 'Chat'], ['alerts', 'Alerts'], ['system', 'System'], ['help', 'Help'], ['settings', 'Settings']];
const state = { stats: null, hw: null, metrics: {}, noise: {}, pstats: {}, routes: {}, err: '', loadedAt: 0 };

// ---------- data ----------
async function loadCore() {
  const [stats, hw, ns] = await Promise.allSettled([api('/api/stats'), api('/api/hardware_stats'), state.noiseBase == null || Date.now() - (state.noiseAt || 0) > 3600e3 ? api('/api/noise_floor_history?hours=168') : Promise.resolve(null)]);
  if (ns.status === 'fulfilled' && ns.value) {
    const v = (ns.value.history || []).map((p) => p.noise_floor_dbm).filter((x) => isFinite(x)).sort((a, b) => a - b);
    if (v.length >= 20) { state.noiseBase = v[Math.floor(v.length * 0.1)]; state.noiseAt = Date.now(); }
  }
  if (stats.status === 'rejected' && stats.reason instanceof AuthError) throw stats.reason;
  state.down = stats.status === 'rejected' ? stats.reason?.message || 'No answer.' : ''; showDown();
  if (stats.status === 'fulfilled') { state.stats = stats.value; const r = state.stats?.config?.repeater; if (r) [r.latitude, r.longitude] = place(r.latitude, r.longitude) || [null, null]; radio.sf = Number(state.stats?.config?.radio?.spreading_factor) || 9; }
  if (Date.now() - (state.linksAt || 0) > 300e3) { state.linksAt = Date.now(); api('/api/neighbor_links?active_within_seconds=86400&limit=500').then((r) => { state.links = Array.isArray(r?.links) ? r.links : null; }).catch(() => {}); }
  if (hw.status === 'fulfilled') state.hw = hw.value;
  state.loadedAt = Date.now();
}
const cache = {};
const inflight = {};
async function cached(key, fn, ttl = 30000) {
  const c = cache[key], age = c ? Date.now() - c.t : Infinity;
  if (age < ttl) return c.v;
  const load = () => (inflight[key] ||= fn().then((v) => { cache[key] = { v, t: Date.now() }; return v; }).finally(() => { delete inflight[key]; }));
  if (age < ttl * 10) { load().catch(() => {}); return c.v; }   // draw now from the last data; fresh data is ready for the next refresh
  return load();
}
// Counts come from the stored packets (see counts.js); openHop's series is used only for signal, where a minute with no packet reads 0.
const metrics = (hours) => cached(`m${hours}`, async () => {
  const [c, m] = await Promise.all([minutes.last(hours), api(`/api/metrics_graph_data?hours=${hours}&metrics=avg_snr,avg_rssi`).catch((e) => { if (e instanceof AuthError) throw e; return null; })]);
  return { heard: c.n, sent: c.tx, series: [{ type: 'rx_count', data: c.rx }, { type: 'tx_count', data: c.sent }, { type: 'drop_count', data: c.rest }, ...(m?.series || []).map((s) => ({ ...s, data: s.data.map(([t, v]) => [t, v || null]) }))] };
});
const perMin = (v) => num(v, v && v < 10 ? 1 : 0);
const airOf = (p) => p.airtime_ms ?? (p.length ? airtimeMs(p.length, state.stats?.config?.radio) : null);   // stored packets come without it
const noiseHist = (hours) => cached(`n${hours}`, () => api(`/api/noise_floor_history?hours=${hours}`));
const noiseStats = (hours) => cached(`ns${hours}`, () => api(`/api/noise_floor_stats?hours=${hours}`));
const pktStats = (hours) => cached(`p${hours}`, () => api(`/api/packet_stats?hours=${hours}`));
const series = (m, type) => m?.series?.find((s) => s.type === type)?.data || [];

// MeshCore's "neighbours" are the repeaters a node hears directly (zero hops), as its `neighbors` command lists them.
// openHop's table holds every node whose advert it has heard, from any distance, so that total is "nodes known".
const real = (x) => (typeof x === 'number' && isFinite(x) ? x : null);
const direct = (nb) => nb.filter((n) => n.zero && n.repeater);
function neighbours() {
  const st = state.stats, me = st?.config?.repeater;
  const home = place(me?.latitude, me?.longitude);
  // openHop keeps a node marked as heard directly for good, so also look for packets it passed straight to this repeater lately
  const lately = (state.links || []).filter((l) => l?.active && /^[0-9a-f]{2,8}$/i.test(l.peer_hash || '')).map((l) => l.peer_hash.toLowerCase());
  return Object.entries(st?.neighbors || {}).map(([pk, n]) => {
    const at = place(n.latitude, n.longitude), g = home && at ? geo(...home, ...at) : null;
    return { pk, name: String(n.node_name || pk.slice(0, 8)).slice(0, 40), type: String(n.contact_type || (n.is_repeater ? 'Repeater' : 'Node')), repeater: !!n.is_repeater, snr: real(n.snr), rssi: real(n.rssi), last: real(n.last_seen), first: real(n.first_seen), adverts: real(n.advert_count), zero: !!n.zero_hop, lately: !!n.zero_hop && lately.some((c) => pk.toLowerCase().startsWith(c)), lat: at?.[0] ?? null, lon: at?.[1] ?? null, km: g?.km ?? null, deg: g?.deg ?? null };
  });
}

// ---------- drawer ----------
const drawerEl = h('div', { class: 'drawer', 'aria-hidden': 'true' });
function drawer(title, body, { wide = false } = {}) {
  const open = drawerEl.classList.contains('open') && drawerEl.querySelector('.drawer-p');
  if (open) {                       // already showing: swap the contents in place, no slide-in, keep scroll
    drawerEl.classList.toggle('wide', wide);
    const same = open.getAttribute('aria-label') === title, b = open.querySelector('.drawer-b');
    open.setAttribute('aria-label', title); open.querySelector('.drawer-h h3').textContent = title;
    if (same && b.firstChild && b.firstChild.isEqualNode(body)) return;
    const top = b.scrollTop; clear(b).append(body); b.scrollTop = same ? top : 0;
    return;
  }
  clear(drawerEl);
  drawerEl.className = `drawer open${wide ? ' wide' : ''}`;
  drawerEl.setAttribute('aria-hidden', 'false');
  const panel = h('div', { class: 'drawer-p glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', { class: 'drawer-h' }, h('h3', { text: title }), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onclick: closeDrawer }, icon('close'))),
    h('div', { class: 'drawer-b' }, body));
  drawerEl.append(h('div', { class: 'drawer-bg', onclick: closeDrawer }), panel);
  panel.querySelector('.icon-btn').focus();
}
function closeDrawer() { drawerEl.className = 'drawer'; drawerEl.setAttribute('aria-hidden', 'true'); }
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

// Range switcher + async chart inside drawers/cards.
const rangeMem = {};
function ranged(build, ranges = [1, 6, 24, 168], start = 6, key = null) {
  if (key && ranges.includes(rangeMem[key])) start = rangeMem[key];
  const box = h('div', { class: 'ranged' });
  const body = h('div', { class: 'ranged-b' }, h('div', { class: 'skel' }));
  const seg = h('div', { class: 'seg', role: 'tablist' });
  let cur = start;
  const go = async (r) => {
    cur = r; if (key) rangeMem[key] = r; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.r === r));
    clear(body).append(h('div', { class: 'skel' }));
    try { const el = await build(r); if (cur === r) clear(body).append(el); } catch (e) { clear(body).append(h('div', { class: 'empty', text: `Could not load: ${e.message}` })); }
  };
  ranges.forEach((r) => seg.append(h('button', { type: 'button', 'data-r': r, text: r < 24 ? `${r}h` : r === 24 ? '24h' : `${r / 24}d`, onclick: () => go(r) })));
  box.append(seg, body); go(start);
  return box;
}

// Chart style switcher: the first style is the default; the pick is remembered per widget in this browser.
const STYLE_KEY = 'hoptics.scope.styles';
const styleMem = (() => { try { const o = JSON.parse(localStorage.getItem(STYLE_KEY) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } })();
function styled(key, styles, build) {
  const seg = h('div', { class: 'seg xs style-seg', role: 'group', 'aria-label': 'Chart style' });
  const body = h('div', { class: 'styled-b' });
  const pick = (id) => {
    styleMem[key] = id;
    try { localStorage.setItem(STYLE_KEY, JSON.stringify(styleMem)); } catch { /* blocked */ }
    seg.querySelectorAll('button').forEach((b) => { const on = b.dataset.s === id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    let el; try { el = build(id); } catch (e) { el = h('div', { class: 'empty', text: `Couldn't draw this chart: ${e.message}` }); }
    clear(body).append(el);
  };
  styles.forEach(([id, label]) => seg.append(h('button', { type: 'button', 'data-s': id, text: label, onclick: (e) => { e.stopPropagation(); pick(id); } })));
  pick(styles.some(([id]) => id === styleMem[key]) ? styleMem[key] : styles[0][0]);
  return { seg, body };
}
const styledCard = (title, sub, st) => card(title, h('div', { class: 'card-tools' }, sub ? h('span', { class: 'muted', text: sub }) : null, st.seg), st.body);
// Loads async content into a box with a skeleton; used for charts that need their own data.
function loader(fn) {
  const box = h('div', null, h('div', { class: 'skel' }));
  Promise.resolve().then(fn).then((el) => clear(box).append(el)).catch((e) => clear(box).append(h('div', { class: 'empty', text: `Could not load: ${e.message}` })));
  return box;
}
function nbTable(list) {
  const lo = -20, hi = 15;
  return h('div', { class: 'ntable nb-w', role: 'table' },
    h('div', { class: 'prow nrow5 head', role: 'row' }, ['Name', 'Signal', 'Distance', 'Last heard'].map((t) => h('span', { text: t }))),
    list.map((n) => { const tone = nodeTone(n); return h('button', { class: 'prow nrow5', type: 'button', role: 'row', onclick: () => nodeDrawer(n) },
      h('span', { class: 'nname' }, h('i', { class: `dot t-${tone}` }), h('b', { text: n.name }), n.zero ? h('span', { class: 'pill c1 sm', text: 'direct' }) : null),
      h('span', { class: 'nb-sig' }, h('span', { class: 'bar-track' }, h('span', { class: `bar-fill t-${tone}`, style: { width: `${n.snr == null ? 0 : Math.max(4, Math.min(100, ((n.snr - lo) / (hi - lo)) * 100))}%` } })), h('span', { class: 'mono', text: n.snr == null ? '—' : `${num(n.snr, 1)} dB` })),
      h('span', { class: 'mono dim', text: dist(n.km) }), h('span', { class: 'dim', text: ago(n.last) })); }));
}

// ---------- tiles ----------
function tile({ label, value, unit, sub, tone = 'c1', sparkVals, onClick, hint }) {
  return h(onClick ? 'button' : 'div', { class: `tile glass${onClick ? ' clickable' : ''}`, type: onClick ? 'button' : null, onclick: onClick },
    h('div', { class: 'tile-top' }, h('span', { class: 'tile-l', text: label }), onClick ? h('span', { class: 'tile-go' }, icon('arrow', 14)) : null),
    h('div', { class: 'tile-v' }, h('b', { class: `t-${tone}`, text: value }), unit ? h('small', { text: unit }) : null),
    sparkVals ? spark(sparkVals, { color: C[tone] || C.c1 }) : null,
    h('div', { class: 'tile-s', text: sub || '' }),
    hint ? h('div', { class: 'tile-hint', text: hint }) : null);
}

// ---------- views ----------
const views = {};

// ---------- Command Deck: a dashboard of widgets you can move, resize, hide and add ----------
const SIZES = { s: 'Small', m: 'Medium', l: 'Half', xl: 'Wide', full: 'Full' };
const LAYOUT_KEY = 'hoptics.scope.deck';
const sizeBtn = { s: 'S', m: 'M', l: 'L', xl: 'XL', full: 'Full' };
let deckEditing = false;
let deckRefresh = null;
let sharedLayout = null;           // "default for everyone", saved in the plugin settings

function card(title, sub, ...kids) {
  return h('div', { class: 'w-card' }, h('header', { class: 'card-h' }, h('h3', { text: title }), sub ? (typeof sub === 'string' ? h('span', { class: 'muted', text: sub }) : sub) : null), ...kids);
}
function tileW(build) {
  return (el, ctx) => { const t = build(ctx); el.append(t); };
}
const W = {
  hero: { title: 'Repeater', desc: 'Your repeater at a glance with its radar.', sizes: ['xl', 'full'], size: 'full', render: (el, { st, nb, nv }) => {
    const cfg = st?.config || {}, rep = cfg.repeater || {};
    el.append(h('section', { class: 'hero' },
      h('div', { class: 'hero-l' },
        h('div', { class: 'eyebrow', text: 'Repeater' }),
        h('h1', { class: 'hero-name', text: cfg.node_name || '—' }),
        h('div', { class: 'chips' },
          h('span', { class: 'chip c1', text: (rep.mode || 'forward').toUpperCase() }),
          h('span', { class: 'chip', text: `#${short(st?.local_hash, 6)}` }),
          h('span', { class: 'chip', text: `Up ${dur(st?.uptime_seconds)}` }),
          rep.max_flood_hops ? h('span', { class: 'chip', text: `Max ${rep.max_flood_hops} hops` }) : null),
        h('div', { class: 'hero-stats' },
          stat('Heard since start', num(st?.rx_count)), stat('Passed on since start', num(st?.forwarded_count)), stat('Direct neighbours', num(direct(nb).length)), stat('Nodes known', num(nb.length))),
        h('p', { class: 'hero-note' }, h('i', { class: `dot t-${nv.tone}` }), st?.noise_floor_dbm == null ? ' No noise reading yet. ' : ` RF is ${nv.label.toLowerCase()} at ${num(st.noise_floor_dbm, 1)} dBm. `, h('button', { class: 'linkish', type: 'button', onclick: noiseDrawer, text: 'Why it matters' }))),
      h('button', { class: 'hero-r', type: 'button', onclick: () => go('nodes'), 'aria-label': 'Open the scope' }, radar(nb.map((n) => ({ ...n })), { size: 300, sweep: prefs.get('motion') }), h('span', { class: 'hero-r-l', text: 'Open scope' }))));
  } },
  heard: { title: 'Heard per hour', desc: 'Packets your repeater received.', sizes: ['s', 'm'], size: 's', render: tileW(({ st, m1 }) => tile({ label: 'Heard / hour', value: num(m1?.heard), sparkVals: sv(m1, 'rx_count'), sub: 'Packets in the last 60 minutes', onClick: () => metricDrawer('Heard per minute', 'rx_count', C.c1, 'Every packet your repeater handled, copies and ones it chose not to repeat included. Counted from the packets openHop stored.') })) },
  fwd: { title: 'Forwarded per hour', desc: 'Packets your repeater passed on.', sizes: ['s', 'm'], size: 's', render: tileW(({ st, m1 }) => tile({ label: 'Forwarded / hour', value: num(m1?.sent), tone: 'c2', sparkVals: sv(m1, 'tx_count'), sub: 'Packets sent in the last 60 minutes', onClick: () => metricDrawer('Sent per minute', 'tx_count', C.c2, 'Packets this repeater transmitted. That includes the few it makes itself, like its own adverts.') })) },
  drops: { title: 'Not passed on', desc: 'Share of packets your repeater could have passed on and didn\'t. Copies and packets on other routes are left out.', sizes: ['s', 'm'], size: 's', render: tileW(({ m1, p24 }) => {
    const { yours: total, lost, look } = whereWent(p24);
    return tile({ label: 'Not passed on', value: total ? num((lost / total) * 100, 1) : '—', unit: '%', tone: look ? 'warn' : 'c3', sparkVals: sv(m1, 'drop_count'), sub: look || (p24 && !total ? 'Nothing to pass on yet, 24h' : p24 ? `${num(lost)} of ${num(total)} that were yours to pass on, 24h` : '24 hours'), onClick: () => metricDrawer('Not passed on, per minute', 'drop_count', C.bad, 'Everything not passed on, copies included. Most drops are copies of packets already sent, which is healthy. "Where packets went" on the deck shows the reasons.') }); }) },
  signal: { title: 'Signal', desc: 'Average SNR and RSSI over the last hour, from about one reading a minute.', sizes: ['s', 'm'], size: 's', render: tileW(({ m1 }) => tile({ label: 'Signal', value: num(avgOf(sv(m1, 'avg_snr')), 1), unit: 'dB SNR', tone: m1 ? linkQuality(avgOf(sv(m1, 'avg_snr'))).tone : 'good', sparkVals: sv(m1, 'avg_snr').filter((x) => x), sub: `RSSI ${num(avgOf(sv(m1, 'avg_rssi')), 0)} dBm · last hour`, onClick: () => metricDrawer('Average SNR', 'avg_snr', C.good, 'Signal-to-noise of packets heard, about one reading a minute. LoRa reads signals below 0 dB. How far below depends on your spreading factor: see Help.', ' dB') })) },
  neigh: { title: 'Direct neighbours', desc: 'Repeaters your repeater has heard directly, how many passed it packets in the last day, and how many nodes it knows in all.', sizes: ['s', 'm'], size: 's', render: tileW(({ nb }) => tile({ label: 'Direct neighbours', value: num(direct(nb).length), tone: 'c1', sub: `${state.links ? `${num(direct(nb).filter((n) => n.lately).length)} passed you packets in the last day · ` : ''}${num(nb.length)} nodes known`, onClick: () => go('nodes') })) },
  noise: { title: 'Noise floor', desc: 'Background RF right now.', sizes: ['s', 'm'], size: 's', render: tileW(({ st, nv }) => tile({ label: 'Noise floor', value: num(st?.noise_floor_dbm, 1), unit: 'dBm', tone: nv.tone === 'good' ? 'c3' : nv.tone, sub: nv.label, onClick: noiseDrawer })) },
  traffic: { title: 'Traffic chart', desc: 'Packets over time: stacked area, lines or a week heatmap.', sizes: ['l', 'xl', 'full'], size: 'full', render: (el) => {
    const st = styled('traffic', [['area', 'Stacked'], ['lines', 'Lines'], ['heat', 'Week heatmap']], (s) => s === 'heat'
      ? loader(async () => heatmap(series(await metrics(168), 'rx_count'), { label: 'Received per minute', fmt: (v) => num(v, 1) }))
      : ranged(async (hrs) => { const m = await metrics(hrs); return s === 'area'
        ? h('div', null, timeChart([{ name: 'Sent', color: C.c1, points: series(m, 'tx_count') }, { name: 'Not passed on', color: C.c3, points: series(m, 'drop_count') }], { fmt: perMin, stack: true }),
          h('div', { class: 'chart' }, h('div', { class: 'lg' }, h('span', null, h('i', { class: 'sw bg-c1' }), 'Sent'), h('span', null, h('i', { class: 'sw bg-c3' }), 'Not passed on (stacked on top: together they are everything heard)'))))
        : timeChart([{ name: 'Received', color: C.c1, points: series(m, 'rx_count') }, { name: 'Sent', color: C.c2, points: series(m, 'tx_count') }, { name: 'Not passed on', color: C.bad, points: series(m, 'drop_count'), fill: false }], { fmt: perMin }); }, undefined, 6, 'traffic'));
    el.append(styledCard('Traffic', 'Packets per minute', st)); } },
  noisechart: { title: 'Noise floor chart', desc: 'Noise floor over time, as a line or a week heatmap.', sizes: ['l', 'xl', 'full'], size: 'l', render: (el, { nv }) => {
    const pts = (d) => (d?.history || []).map((p) => [p.timestamp, p.noise_floor_dbm]);
    const st = styled('noisechart', [['line', 'Line'], ['heat', 'Week heatmap']], (s) => s === 'heat'
      ? loader(async () => heatmap(pts(await noiseHist(168)), { label: 'Noise floor', unit: ' dBm' }))
      : ranged(async (hrs) => timeChart([{ name: 'Noise', color: C.c3, points: pts(await noiseHist(hrs)) }], { unit: ' dBm', height: 200 }), [1, 6, 24], 6, 'noisechart'));
    const c = card('Noise floor', h('div', { class: 'card-tools' }, h('span', { class: `pill ${nv.tone}`, text: nv.label }), st.seg), st.body);
    c.classList.add('clickable-card'); c.addEventListener('click', (e) => { if (!e.target.closest('.seg, .chart')) noiseDrawer(); }); el.append(c); } },
  mix: { title: 'Packet mix', desc: 'Packet types in the last 24 hours.', sizes: ['m', 'l', 'xl'], size: 'l', render: (el) => { const c = card('Packet mix · 24h', 'Tap a bar to filter live traffic', h('div', { class: 'skel' })); el.append(c);
    pktStats(24).then((p) => { c.lastChild.replaceWith(bars((p?.packet_types || []).sort((a, b) => b.count - a.count).map((t) => ({ label: typeName(t.type), value: t.count, tone: PAYLOAD_KEY[t.type] || 'c1', onClick: () => { liveFilter.type = t.type; go('live'); } })))); }).catch(() => c.lastChild.replaceWith(h('div', { class: 'empty', text: 'Not available' }))); } },
  why: { title: 'Where packets went', desc: 'Forwarded or dropped, and why, 24 hours: a flow or bars.', sizes: ['m', 'l', 'xl'], size: 'l', render: (el) => {
    const st = styled('why', [['flow', 'Flow'], ['bars', 'Bars']], (s) => loader(async () => {
      const w = whereWent(await pktStats(24)), reasons = w.reasons.map((d) => ({ label: d.label, value: d.count, onClick: () => dropDrawer(d) }));
      if (s === 'bars') return reasons.length ? bars(reasons.map((r) => ({ ...r, tone: 'bad' }))) : h('div', { class: 'empty', text: 'Everything was passed on in the last 24 hours' });
      return sankey({ total: 0, forwarded: w.sent, reasons });
    }));
    el.append(styledCard('Where packets went · 24h', null, st)); } },
  pi: { title: 'Pi health', desc: 'CPU, memory and temperature of the Pi.', sizes: ['m', 'l', 'xl'], size: 'l', render: (el) => { const hw = state.hw; const c = card('Pi health', h('span', { class: 'tile-go' }, icon('arrow', 14)),
    h('div', { class: 'rings' },
      ring((hw?.cpu?.usage_percent || 0) / 100, { label: `${num(hw?.cpu?.usage_percent)}%`, sub: 'CPU', tone: (hw?.cpu?.usage_percent || 0) > 80 ? 'bad' : 'c1' }),
      ring((hw?.memory?.usage_percent || 0) / 100, { label: `${num(hw?.memory?.usage_percent)}%`, sub: 'Memory', tone: 'c2' }),
      ring(Math.min(1, (hw?.temperatures?.cpu_thermal || 0) / 85), { label: tempText(hw?.temperatures?.cpu_thermal), sub: 'CPU temp', tone: (hw?.temperatures?.cpu_thermal || 0) > 70 ? 'warn' : 'c3' })));
    c.classList.add('clickable-card'); c.addEventListener('click', () => go('system')); el.append(c); } },
  nbrs: { title: 'Nodes chart', desc: 'The nodes your repeater has heard as a table, honeycomb, radar or link-quality chart.', sizes: ['l', 'xl', 'full'], size: 'full', render: (el, { nb }) => {
    const list = nb.map((n) => ({ ...n, lastText: ago(n.last), onClick: () => nodeDrawer(n) }));
    const st = styled('nbrs', [['table', 'Table'], ['honey', 'Honeycomb'], ['radar', 'Radar'], ['scatter', 'Link quality']], (s) => {
      if (s === 'honey') return honeycomb(list.slice().sort((a, b) => (b.snr ?? -99) - (a.snr ?? -99)));
      if (s === 'scatter') return linkScatter(list);
      if (s === 'radar') return h('div', { class: 'nb-radar' }, radar(list, { size: 360, sweep: prefs.get('motion') }));
      const recent = list.slice().sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 10);
      return recent.length ? nbTable(recent) : h('div', { class: 'empty', text: 'No nodes heard yet' });
    });
    el.append(styledCard(`Nodes known · ${nb.length} · ${direct(nb).length} direct neighbours`, null, st));
    st.seg.after(h('button', { class: 'linkish', type: 'button', onclick: () => go('nodes'), text: 'All nodes' })); } },
  clock: { live: true, title: 'Clock', desc: 'A big clock with date and repeater uptime. Good on a wall display.', sizes: ['s', 'm', 'l'], size: 'm', render: (el, { st }) => {
    const t = h('b', { class: 'bigclock' }), d = h('span', { class: 'muted' });
    const tick = () => { const now = new Date(); t.textContent = fmtTime(now, false); d.textContent = `${now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })} · repeater up ${dur(st?.uptime_seconds)}`; };
    tick(); const iv = setInterval(tick, 1000);
    el.append(h('div', { class: 'w-card clockw' }, t, d)); return () => clearInterval(iv);
  } },
  packets: { live: true, title: 'Latest packets', desc: 'The newest packets your repeater heard, live.', sizes: ['m', 'l', 'xl', 'full'], size: 'l', render: (el) => {
    const list = h('div', { class: 'mini-list' });
    const row = (p) => h('button', { class: 'mini-row', type: 'button', onclick: () => packetDrawer(p) }, h('span', { class: 'mono dim', text: clock(p.timestamp) }), h('span', { class: `tag k-${PAYLOAD_KEY[p.type] || 'raw'}`, text: typeName(p.type) }), h('span', { class: 'mono', text: `${num(p.snr, 1)} dB` }),
      h('span', null, p.transmitted ? h('span', { class: 'pill good sm', text: 'Forwarded' }) : p.is_duplicate ? h('span', { class: 'pill sm', text: 'Duplicate' }) : h('span', { class: 'pill sm', text: 'Heard' })));
    const paint = () => clear(list).append(...(feed.state.packets.length ? feed.state.packets.slice(0, 8).map(row) : [h('div', { class: 'empty', text: 'Waiting for packets…' })]));
    paint(); const un = feed.on('packet', paint), un2 = feed.on('seed', paint);
    el.append(card('Latest packets', h('button', { class: 'linkish', type: 'button', onclick: () => go('live'), text: 'All traffic' }), list)); return () => { un(); un2(); };
  } },
  map: { live: true, title: 'Mini map', desc: 'The Doppler map of the nodes your repeater has heard (and Meshtastic nodes).', sizes: ['l', 'xl', 'full'], size: 'l', render: (el, { st, nb }) => {
    const rep = st?.config?.repeater || {};
    if (rep.latitude == null) { el.append(card('Map', null, h('div', { class: 'empty', text: 'Set your repeater location in openHop to see the map.' }))); return null; }
    const mp = dopplerMap({ me: { lat: rep.latitude, lon: rep.longitude }, nodes: [...nb, ...(prefs.get('mtOnMap') !== false ? mtMapNodes(mt.snap()) : [])], radio: st?.config?.radio, onNode: (n) => (n.mt ? go('meshtastic') : nodeDrawer(n)) });
    el.append(card('Map', h('button', { class: 'linkish', type: 'button', onclick: () => go('nodes'), text: 'Open full map' }), h('div', { class: 'mini-map' }, mp))); return () => mp.destroy?.();
  } },
  alerts: { title: 'Alerts', desc: 'Active weather and earthquake alerts for your area.', sizes: ['m', 'l', 'xl'], size: 'm', render: (el) => {
    const sn = service.st.snap, list = sn?.alerts || [];
    el.append(card(`Alerts · ${list.length}`, h('button', { class: 'linkish', type: 'button', onclick: () => go('alerts'), text: 'Alerts desk' }),
      list.length ? h('div', { class: 'mini-list' }, list.slice(0, 4).map((a) => h('button', { class: 'mini-row', type: 'button', onclick: () => alertDrawer(a) }, h('span', { class: 'tag', text: a.source }), h('b', { text: a.title }), h('small', { class: 'dim', text: (a.area || '').slice(0, 40) }))))
        : h('div', { class: 'empty', text: allClear(sn) })));
  } },
  network: { title: 'Hoptics Network', desc: "What your region's observers hear.", sizes: ['m', 'l', 'xl'], size: 'm', render: (el) => {
    const n = service.st.snap?.network, on = n && n.settings?.net_source !== 'off';
    const rec = n?.recent || [], here = new Set(feed.state.packets.map((p) => String(p.packet_hash || '').toUpperCase().slice(0, 16)));
    el.append(card('Hoptics Network', h('button', { class: 'linkish', type: 'button', onclick: () => go('network'), text: 'Open' }),
      on ? h('div', { class: 'mini-stats' }, mini('Status', { live: 'Live', connecting: 'Connecting', failed: 'Not connected' }[n.state] || n.state), mini('Observers', num(n.observers?.length)), mini('Packets', num(n.unique)), mini('Your repeater heard', rec.length ? `${Math.round((rec.filter((r) => here.has(r.hash)).length / rec.length) * 100)}%` : '—'))
        : h('div', { class: 'empty', text: 'Off. Pick a source on the Network page.' })));
  } },
  mtnode: { title: 'Meshtastic node', desc: 'Your Meshtastic node: battery, channel use, nodes heard.', sizes: ['m', 'l', 'xl'], size: 'l', render: (el) => {
    const m = mt.snap(), live = m && m.state === 'live';
    const me = (m?.nodes || []).find((n) => n.n === m?.my?.num) || {};
    const hour = (m?.nodes || []).filter((n) => n.n !== m?.my?.num && n.last && Date.now() / 1000 - n.last < 3600).length;
    el.append(card(live ? (m.my.long || 'Meshtastic node') : 'Meshtastic node', h('span', { class: `pill ${live ? 'good' : 'mute'}` }, h('i', { class: 'dot' }), live ? `${m.lora?.preset || ''} ${m.lora?.region || ''}`.trim() || 'Connected' : m?.settings?.mt_mode && m.settings.mt_mode !== 'off' ? 'Not connected' : 'Off'),
      live ? h('div', { class: 'rings sm' },
        ring(me.bat > 100 ? 1 : (me.bat || 0) / 100, { label: me.bat > 100 ? 'USB' : `${num(me.bat)}%`, sub: 'Battery', tone: me.bat < 20 ? 'bad' : 'good', size: 92 }),
        ring(Math.min(1, (me.cu || 0) / 50), { label: `${num(me.cu, 1)}%`, sub: 'Channel use', tone: 'c1', size: 92 }),
        ring(Math.min(1, hour / 50), { label: num(hour), sub: 'Heard this hour', tone: 'c3', size: 92 }))
        : h('div', { class: 'empty' }, h('p', { text: 'Connect a Meshtastic node (on its Wi-Fi, your computer or the Pi) to see it here.' }), h('button', { class: 'btn sm', type: 'button', onclick: () => go('meshtastic'), text: 'Set up Meshtastic' }))));
    if (live) el.lastChild.classList.add('clickable-card'), el.lastChild.addEventListener('click', () => go('meshtastic'));
    return service.quick(true);
  } },
  mtnodes: { title: 'Meshtastic nodes', desc: 'Meshtastic nodes heard most recently.', sizes: ['m', 'l', 'xl'], size: 'm', render: (el) => {
    const m = mt.snap(), list = (m?.nodes || []).filter((n) => n.n !== m?.my?.num).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 7);
    el.append(card('Meshtastic nodes', h('button', { class: 'linkish', type: 'button', onclick: () => go('meshtastic'), text: 'All nodes' }),
      list.length ? h('div', { class: 'mini-list' }, list.map((n) => h('div', { class: 'mini-row' }, h('i', { class: `dot t-${linkQuality(n.snr, mtSf()).tone}` }), h('b', { text: n.long || n.short || n.id }), h('span', { class: 'mono dim', text: n.snr != null ? `${num(n.snr, 1)} dB` : '' }), h('span', { class: 'dim', text: ago(n.last) }))))
        : h('div', { class: 'empty', text: m && m.state === 'live' ? 'No other nodes yet.' : 'Meshtastic is not connected.' })));
    return service.quick(true);
  } },
  mtchat: { title: 'Meshtastic chat', desc: 'Read and send on Meshtastic right from the deck.', sizes: ['l', 'xl', 'full'], size: 'l', live: true, render: (el) => { const box = h('div', { class: 'w-chat' }); el.append(box); return mtChatView(box, { drawer, compact: true }); } },
  mcchat: { title: 'MeshCore chat', desc: 'Your companion chat on the deck (uses the companion link).', sizes: ['l', 'xl', 'full'], size: 'l', live: true, render: (el) => { const box = h('div', { class: 'w-chat' }); el.append(box); return chatView(box, { drawer, compact: true, onFollow: followIt, toast }); } },
};
const DEFAULT_LAYOUT = [['hero', 'full'], ['heard', 's'], ['fwd', 's'], ['drops', 's'], ['signal', 's'], ['neigh', 's'], ['noise', 's'], ['traffic', 'full'], ['why', 'l'], ['mix', 'l'], ['nbrs', 'full'], ['noisechart', 'l'], ['pi', 'l']];
const sv = (m, t) => series(m, t).map((p) => p[1]);
const fmtTime = (d, secs) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(secs ? { second: '2-digit' } : {}), hour12: prefs.get('clock24') ? false : undefined });
const tempText = (c) => (c == null ? '—' : prefs.get('temp') === 'F' ? `${num(c * 9 / 5 + 32)}°F` : `${num(c)}°C`);

function cleanLayout(l) {
  if (!Array.isArray(l)) return null;
  const out = [], seen = new Set();
  for (const it of l.slice(0, 40)) {
    const id = Array.isArray(it) ? it[0] : it?.id, size = Array.isArray(it) ? it[1] : it?.size;
    if (typeof id !== 'string' || !W[id] || seen.has(id)) continue;
    seen.add(id); out.push([id, W[id].sizes.includes(size) ? size : W[id].size]);
  }
  return out.length ? out : null;
}
function getLayout() {
  let l = null;
  try { l = cleanLayout(JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null')); } catch { /* blocked */ }
  if (l) return l;
  l = cleanLayout(sharedLayout) || DEFAULT_LAYOUT.slice();
  const m = mt.snap();
  if (!cleanLayout(sharedLayout) && m && m.settings?.mt_mode !== 'off') l.splice(l.length - 4, 0, ['mtnode', 'l'], ['mtchat', 'l']);
  return l;
}
function setLayout(l) { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(l)); } catch { /* blocked */ } }

views.deck = (root) => {
  const st = state.stats;
  const ctx = { st, nb: neighbours(), nv: noiseVerdict(st?.noise_floor_dbm, state.noiseBase), m1: null, p24: null };
  const cleanups = new Map();      // widget id -> its cleanup
  const grid = h('div', { class: `deck${deckEditing ? ' editing' : ''}` });
  const bar = h('div', { class: 'deck-bar' });
  root.append(bar, grid);
  let layout = getLayout();
  let dragId = null;
  let settled = false;             // after the first draw, refreshes don't replay the grow-in animations

  function paintBar() {
    clear(bar).append(...(deckEditing ? [
      h('span', { class: 'deck-hint', text: 'Drag widgets to move them, or use the arrows. Pick a size, or hide what you don\'t need.' }),
      h('button', { class: 'btn', type: 'button', onclick: addDrawer }, icon('plus', 16), 'Add widget'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { layout = (cleanLayout(sharedLayout) || DEFAULT_LAYOUT).slice(); save(); paint(); }, text: 'Reset' }),
      h('button', { class: 'btn ghost', type: 'button', onclick: shareLayout, title: 'Browsers that have not customised their own deck will start with this one' }, 'Make this the default for everyone'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => { deckEditing = false; render(); }, text: 'Done' })]
      : [h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { deckEditing = true; render(); } }, icon('edit', 14), 'Customize'),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: kiosk }, icon('full', 14), 'Wall display')]));
  }
  function save() { setLayout(layout); }
  async function shareLayout() {
    try { await saveConfig({ deck_layout: layout }, { restart: false }); sharedLayout = layout; toast('Saved as the default for everyone.'); }
    catch (e) { toast(`Could not save: ${e.message}`); }
  }
  function move(id, d) { const i = layout.findIndex((x) => x[0] === id), j = i + d; if (i < 0 || j < 0 || j >= layout.length) return; [layout[i], layout[j]] = [layout[j], layout[i]]; save(); paint(); }
  function resize(id, sz) { const it = layout.find((x) => x[0] === id); if (it) { it[1] = sz; save(); paint(); } }
  function hide(id) { layout = layout.filter((x) => x[0] !== id); save(); paint(); }
  function addDrawer() {
    const shown = new Set(layout.map((x) => x[0]));
    const avail = Object.entries(W).filter(([id]) => !shown.has(id));
    drawer('Add a widget', h('div', null,
      avail.length ? h('div', { class: 'portlist' }, avail.map(([id, w]) => h('button', { class: 'portrow', type: 'button', onclick: () => { layout.push([id, w.size]); save(); closeDrawer(); paint(); } }, icon('plus', 16), h('span', null, h('b', { text: w.title }), h('small', { text: w.desc })))))
        : h('div', { class: 'empty', text: 'Every widget is already on your deck.' })));
  }
  function frameW(id, size) {
    const w = W[id];
    const el = h('div', { class: `widget w-${size}`, 'data-id': id });
    if (deckEditing) {
      el.draggable = true;
      el.addEventListener('dragstart', (e) => { dragId = id; el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', id); } catch { /* some browsers */ } });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); dragId = null; grid.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before')); });
      el.addEventListener('dragover', (e) => { if (!dragId || dragId === id) return; e.preventDefault(); el.classList.add('drop-before'); });
      el.addEventListener('dragleave', () => el.classList.remove('drop-before'));
      el.addEventListener('drop', (e) => {
        e.preventDefault(); el.classList.remove('drop-before');
        if (!dragId || dragId === id) return;
        const from = layout.findIndex((x) => x[0] === dragId); const item = layout.splice(from, 1)[0];
        layout.splice(layout.findIndex((x) => x[0] === id), 0, item); save(); paint();
      });
      el.append(h('div', { class: 'w-tools' },
        h('span', { class: 'w-grip', title: 'Drag to move' }, icon('grip', 16)), h('b', { text: w.title }),
        h('div', { class: 'seg xs' }, w.sizes.map((sz) => h('button', { type: 'button', class: sz === size ? 'on' : '', title: SIZES[sz], onclick: () => resize(id, sz), text: sizeBtn[sz] }))),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Move earlier', onclick: () => move(id, -1) }, icon('up', 14)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Move later', onclick: () => move(id, 1) }, icon('down', 14)),
        h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': `Hide ${w.title}`, onclick: () => hide(id) }, icon('close', 14))));
    }
    const body = h('div', { class: 'w-body' });
    el.append(body);
    drop(id);
    try { const c = w.render(body, ctx); if (typeof c === 'function') cleanups.set(id, c); }
    catch (e) { body.append(h('div', { class: 'empty', text: `Couldn't draw this widget: ${e.message}` })); }
    return el;
  }
  function drop(id) { const c = cleanups.get(id); if (c) { cleanups.delete(id); try { c(); } catch { /* ignore */ } } }
  function dropAll() { [...cleanups.keys()].forEach(drop); }
  // redraw some widgets in place, leaving the others (and anything being typed) alone
  function refresh(ids) {
    if (deckEditing || !root.isConnected) return;
    for (const [id, size] of layout) {
      if ((ids && !ids.includes(id)) || (!ids && W[id].live)) continue;
      const old = grid.querySelector(`.widget[data-id="${id}"]`);
      if (old && !typingIn(old)) swap(old, frameW(id, size));
    }
  }
  function paint() {
    dropAll();
    grid.className = `deck${deckEditing ? ' editing' : ''}${settled ? ' settled' : ''}`;
    clear(grid).append(...layout.map(([id, size]) => frameW(id, size)));
    if (!layout.length) grid.append(h('div', { class: 'empty big w-full', text: 'Your deck is empty. Press Customize, then Add widget.' }));
    paintBar();
  }
  metrics(1).then((m) => { ctx.m1 = m; refresh(['heard', 'fwd', 'drops', 'signal', 'neigh']); }).catch(() => {});
  const loadP24 = () => pktStats(24).then((p) => { ctx.p24 = p; refresh(['drops']); }).catch(() => {});
  loadP24();
  paint();
  const settleT = setTimeout(() => { settled = true; grid.classList.add('settled'); }, 1500);
  let lastSvc = 0;
  const unSvc = service.on('change', () => { if (Date.now() - lastSvc < 10000) return; lastSvc = Date.now(); refresh(['mtnode', 'mtnodes', 'alerts', 'network']); });
  deckRefresh = () => {                      // called by the shell when repeater stats refresh
    Object.assign(ctx, { st: state.stats, nb: neighbours(), nv: noiseVerdict(state.stats?.noise_floor_dbm, state.noiseBase) });
    loadP24();
    metrics(1).then((m) => { ctx.m1 = m; refresh(); }).catch(() => refresh());
  };
  return () => { clearTimeout(settleT); unSvc(); deckRefresh = null; dropAll(); };
};
function kiosk() {
  document.documentElement.classList.add('kiosk');
  try { document.documentElement.requestFullscreen?.().catch(() => {}); } catch { /* not allowed */ }
  toast('Wall display: press Esc or the × in the corner to leave.');
}
function leaveKiosk() { document.documentElement.classList.remove('kiosk'); try { if (document.fullscreenElement) document.exitFullscreen(); } catch { /* ignore */ } }
const toastEl = h('div', { class: 'toast', role: 'status', hidden: true });
// After a new wheel is installed, openHop serves the new page at once but keeps the old service running until Scope is restarted.
const restartNote = h('div', { class: 'restart-note', role: 'status', hidden: true });
function checkRestart(snap) {
  const running = typeof snap?.version === 'string' ? snap.version : '';
  const stale = !!(UI_VERSION && running && running !== UI_VERSION);
  restartNote.hidden = !stale;
  if (stale) clear(restartNote).append(icon('bell', 16), h('span', null, `Scope ${UI_VERSION} is installed, but its service is still running ${running}. Restart Hoptics Scope on openHop's `, h('a', { href: '/plugins', text: 'Plugins page' }), ' to finish the update.'));
}
// openHop not answering: say so, and never let a missing answer look like "none" or "not set up"
const downNote = h('div', { class: 'restart-note', role: 'status', hidden: true });
function showDown() { downNote.hidden = !state.down || !state.stats; if (state.down) clear(downNote).append(icon('bell', 16), h('span', { text: `openHop isn't answering, so some of this may be out of date. Scope keeps trying. (${state.down})` })); }
let toastT = 0;
function toast(t) { toastEl.textContent = t; toastEl.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { toastEl.hidden = true; }, 3500); }
const avgOf = (a) => { const v = a.filter((x) => x != null && x !== 0 && isFinite(x)); return v.length ? v.reduce((p, q) => p + q, 0) / v.length : null; };
const stat = (l, v) => h('div', { class: 'hstat' }, h('b', { text: v }), h('span', { text: l }));

function metricDrawer(title, type, color, explain, unit = '') {
  drawer(title, h('div', null, h('p', { class: 'lead', text: explain }), ranged(async (hrs) => {
    const m = await metrics(hrs), pts = series(m, type), v = pts.map((p) => p[1]).filter((x) => x != null);
    const avg = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);
    return h('div', null, timeChart([{ name: title, color, points: pts }], { unit, height: 260 }),
      h('div', { class: 'mini-stats' }, mini('Average', num(avg, 1) + unit), mini('Peak', num(Math.max(...v, 0), 1) + unit), mini('Low', num(v.length ? Math.min(...v) : null, 1) + unit), mini('Samples', num(v.length))));
  })), { wide: true });
}
const mini = (l, v) => h('div', { class: 'mini' }, h('span', { text: l }), h('b', { text: v }));

function noiseDrawer() {
  const nv = noiseVerdict(state.stats?.noise_floor_dbm, state.noiseBase);
  drawer('Noise floor', h('div', null,
    h('div', { class: `verdict t-${nv.tone}` }, h('b', { text: `${num(state.stats?.noise_floor_dbm, 1)} dBm · ${nv.label}` }), h('p', { text: nv.text })),
    ranged(async (hrs) => {
      const [d, s] = await Promise.all([noiseHist(hrs), noiseStats(hrs)]);
      const st = s?.stats || {};
      return h('div', null, timeChart([{ name: 'Noise floor', color: C.c3, points: (d?.history || []).map((p) => [p.timestamp, p.noise_floor_dbm]) }], { unit: ' dBm', height: 260, band: st.min_noise_floor != null ? [st.min_noise_floor, st.max_noise_floor] : null }),
        h('div', { class: 'mini-stats' }, mini('Average', `${num(st.avg_noise_floor, 1)} dBm`), mini('Quietest', `${num(st.min_noise_floor, 1)} dBm`), mini('Loudest', `${num(st.max_noise_floor, 1)} dBm`), mini('Readings', num(st.measurement_count))));
    }, [1, 6, 24, 168], 24),
    h('div', { class: 'scale' }, ['within 3 dB of baseline: normal', '3 to 8 dB above: raised', 'over 8 dB above: noisy'].map((t, i) => h('span', { class: `t-${['good', 'warn', 'bad'][i]}`, text: t }))),
    h('p', { class: 'fine', text: 'The noise floor is the background RF the radio hears when nobody is transmitting. Every dB it rises costs you range on weak signals.' })), { wide: true });
}

const dropLabel = (r) => dropInfo(r).label;
function dropDrawer(d) {
  drawer(d.label, h('div', null, h('div', { class: `verdict t-${d.ok ? 'c1' : 'warn'}` }, h('b', { text: `${num(d.count)} packets in 24h` }), h('p', { text: d.text })),
    h('button', { class: 'btn', type: 'button', onclick: () => { liveFilter.status = 'dropped'; closeDrawer(); go('live'); } }, 'Show dropped packets live')));
}

// ---------- live ----------
const liveFilter = { type: null, status: 'all', q: '', paused: false };
views.live = (root) => {
  const head = h('div', { class: 'toolbar glass' });
  const table = h('div', { class: 'ptable glass', role: 'table' });
  const count = h('span', { class: 'muted' });
  root.append(head, table);
  const types = [[null, 'All'], [4, 'Adverts'], [5, 'Group text'], [2, 'Direct'], [3, 'Acks'], [8, 'Path'], [9, 'Trace'], [0, 'Requests']];
  const statuses = [['all', 'Any'], ['fwd', 'Forwarded'], ['dropped', 'Dropped'], ['dup', 'Duplicates']];
  const q = h('input', { class: 'search', placeholder: 'Hash, source or destination', value: liveFilter.q, 'aria-label': 'Filter' });
  q.addEventListener('input', () => { liveFilter.q = q.value.trim().toLowerCase().slice(0, 32); draw(); });
  const pause = h('button', { class: 'btn ghost', type: 'button', onclick: () => { liveFilter.paused = !liveFilter.paused; paint(); draw(); } });
  function paint() {
    clear(head).append(
      h('div', { class: 'seg' }, types.map(([t, l]) => h('button', { type: 'button', class: liveFilter.type === t ? 'on' : '', text: l, onclick: () => { liveFilter.type = t; paint(); draw(); } }))),
      h('div', { class: 'seg' }, statuses.map(([t, l]) => h('button', { type: 'button', class: liveFilter.status === t ? 'on' : '', text: l, onclick: () => { liveFilter.status = t; paint(); draw(); } }))),
      q, count, pause);
    clear(pause).append(icon(liveFilter.paused ? 'play' : 'pause', 16), liveFilter.paused ? 'Resume' : 'Pause');
  }
  const match = (p) => (liveFilter.type == null || p.type === liveFilter.type)
    && (liveFilter.status === 'all' || (liveFilter.status === 'fwd' && p.transmitted) || (liveFilter.status === 'dropped' && p.drop_reason) || (liveFilter.status === 'dup' && p.is_duplicate))
    && (!liveFilter.q || [p.packet_hash, p.src_hash, p.dst_hash].some((x) => String(x || '').toLowerCase().includes(liveFilter.q)));
  const row = (p, fresh) => {
    const lq = linkQuality(p.snr);
    return h('button', { class: `prow${fresh ? ' fresh' : ''}`, type: 'button', role: 'row', onclick: () => packetDrawer(p) },
      h('span', { class: 'mono dim', text: clock(p.timestamp) }),
      h('span', null, h('span', { class: `tag k-${PAYLOAD_KEY[p.type] || 'raw'}`, text: typeName(p.type) })),
      h('span', { class: 'dim', text: routeName(p.route) }),
      h('span', { class: 'mono', text: `${short(p.src_hash, 4)} → ${short(p.dst_hash, 4)}` }),
      h('span', { class: 'sig' }, h('span', { class: `sigbar t-${lq.tone}` }, h('i', { style: { width: `${lq.pct * 100}%` } })), h('span', { class: 'mono', text: `${num(p.snr, 1)} dB` })),
      h('span', { class: 'mono dim', text: `${num(p.rssi)} dBm` }),
      h('span', { class: 'mono dim', text: `${num(airOf(p))} ms` }),
      h('span', null, p.transmitted ? h('span', { class: 'pill good sm', text: 'Forwarded' }) : p.is_duplicate ? h('span', { class: 'pill sm', text: 'Duplicate' }) : p.drop_reason ? h('span', { class: 'pill bad sm', text: dropLabel(p.drop_reason) }) : h('span', { class: 'pill sm', text: 'Heard' })));
  };
  const plain = () => liveFilter.type == null && liveFilter.status === 'all' && !liveFilter.q;
  const nothing = () => (feed.state.packets.length || !plain() ? h('div', { class: 'empty big', text: 'Nothing here matches yet. New packets show up by themselves.' })
    : h('div', { class: 'empty big' }, h('p', { text: 'No packets heard yet. New ones show up by themselves.' }), h('p', { class: 'fine', text: 'Still empty after an hour with other nodes around? The radio settings may not match your local mesh.' }), h('button', { class: 'btn ghost sm', type: 'button', onclick: () => go('help'), text: 'Open Help' })));
  const headRow = h('div', { class: 'prow head', role: 'row' }, ['Time', 'Type', 'Route', 'From → To', 'SNR', 'RSSI', 'Airtime', 'Outcome'].map((t) => h('span', { text: t })));
  function draw() {
    const list = feed.state.packets.filter(match).slice(0, 250);
    count.textContent = `${list.length} shown · ${feed.state.packets.length} buffered`;
    clear(table).append(headRow, ...(list.length ? list.map((p) => row(p)) : [nothing()]));
  }
  paint(); draw();
  const un1 = feed.on('packet', (p) => { if (liveFilter.paused || !match(p)) return; table.querySelector('.empty')?.remove(); table.insertBefore(row(p, true), headRow.nextSibling); while (table.children.length > 251) table.lastChild.remove(); count.textContent = `${Math.min(250, table.children.length - 1)} shown · ${feed.state.packets.length} buffered`; });
  const un2 = feed.on('seed', draw);
  return () => { un1(); un2(); };
};

function packetDrawer(p) {
  const lq = linkQuality(p.snr);
  const trip = pathStory(p, hops(p.original_path, p.path_hash_size)), path = trip.kind === 'trace' ? [] : hops(p.original_path, p.path_hash_size);
  const story = [
    `${typeName(p.type)} heard at ${clock(p.timestamp)} by ${routeName(p.route).toLowerCase()} routing.`,
    `Signal was ${lq.label.toLowerCase()}: ${num(p.snr, 1)} dB SNR, ${num(p.rssi)} dBm.`,
    trip.text,
    p.transmitted ? `This repeater passed it on after waiting ${num(p.tx_delay_ms)} ms, using ${num(airOf(p))} ms of airtime.` : p.is_duplicate ? 'It was a copy of a packet already handled, so it was not sent again.' : p.drop_reason ? `It was not forwarded: ${dropLabel(p.drop_reason).toLowerCase()}.` : 'It was heard but not forwarded.',
  ];
  const raw = String(p.raw_packet || '').replace(/[^0-9a-f]/gi, '').slice(0, 1024);
  drawer('Packet', h('div', null,
    h('div', { class: `verdict t-${p.transmitted ? 'good' : p.drop_reason ? 'warn' : 'c1'}` }, h('b', { text: typeName(p.type) }), h('p', { text: story.join(' ') })),
    path.length ? h('div', { class: 'sub' }, h('h4', { text: trip.kind === 'flood' ? 'Path so far' : 'Route still ahead' }), h('div', { class: 'path' }, path.map((x, i) => [i ? h('span', { class: 'path-a', text: '›' }) : null, h('span', { class: 'chip mono', text: x })]), trip.kind === 'flood' ? [h('span', { class: 'path-a', text: '›' }), h('span', { class: 'chip c1', text: 'you' })] : null)) : null,
    p.packet_hash ? h('button', { class: 'btn', type: 'button', onclick: () => followIt(p.packet_hash) }, icon('reach', 16), 'See where it went') : null,
    h('dl', { class: 'kv' }, [['Hash', p.packet_hash], ['Source', p.src_hash], ['Destination', p.dst_hash], ['Route', routeName(p.route)], ['Payload', `${num(p.payload_length)} bytes`], ['Length', `${num(p.length)} bytes`], ['Score', num(p.score, 2)], ['Listen-before-talk', p.lbt_channel_busy ? `busy · ${p.lbt_attempts} tries` : `${num(p.lbt_attempts)} tries`], ['Path hash size', `${num(p.path_hash_size)} byte`]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v ?? '—' })])),
    raw ? h('div', { class: 'sub' }, h('h4', null, 'Raw packet ', h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Copy', onclick: () => navigator.clipboard?.writeText(raw) }, icon('copy', 14))), h('pre', { class: 'hexdump', text: raw.match(/.{1,32}/g).join('\n') })) : null));
}

// ---------- nodes ----------
views.nodes = (root) => {
  let sort = 'last', q = '', only = false;
  const nb = neighbours();
  const withLoc = nb.filter((n) => n.km != null);
  const rep = state.stats?.config?.repeater || {};
  let mapEl = null;
  const scope = h('section', { class: 'card glass scope-card' },
    h('header', { class: 'card-h' }, h('h3', { text: 'Doppler map' }), h('span', { class: 'muted', text: `${withLoc.length} of ${nb.length} nodes placed · scroll or pinch to zoom, drag to move` })),
    rep.latitude != null
      ? (mapEl = dopplerMap({ me: { lat: rep.latitude, lon: rep.longitude }, nodes: [...nb, ...(prefs.get('mtOnMap') !== false ? mtMapNodes(mt.snap()) : [])], radio: state.stats?.config?.radio, onNode: (n) => (n.mt ? go('meshtastic') : nodeDrawer(n)) }))
      : h('div', { class: 'empty big', text: 'Set your repeater location in openHop to see the map.' }),
    h('div', { class: 'legend row' }, legend('good', `SNR ${dbs(snrLimit(radio.sf) + GOOD_DB)} dB and up`), legend('warn', `${dbs(snrLimit(radio.sf) + FAIR_DB)} to ${dbs(snrLimit(radio.sf) + GOOD_DB)} dB`), legend('bad', `below ${dbs(snrLimit(radio.sf) + FAIR_DB)} dB (SF${radio.sf})`), h('div', { class: 'lg' }, h('i', { class: 'halo' }), 'heard directly'), h('div', { class: 'lg' }, h('i', { class: 'diamond' }), 'repeater'), h('div', { class: 'lg' }, h('i', { class: 'wv sent' }), 'picked up from you'), h('div', { class: 'lg' }, h('i', { class: 'dots' }), 'likely route'), netOn() ? h('div', { class: 'lg' }, h('i', { class: 'wv net' }), 'seen by other observers') : null, mtMapNodes(mt.snap()).length ? h('div', { class: 'lg' }, h('i', { class: 'tri' }), 'Meshtastic') : null,
      prefs.get('tiles') ? null : h('button', { class: 'linkish', type: 'button', onclick: () => go('settings'), text: 'Turn on street map' })));
  const list = h('section', { class: 'card glass' });
  const cols = [['name', 'Name'], ['type', 'Type'], ['snr', 'SNR'], ['rssi', 'RSSI'], ['km', 'Distance'], ['deg', 'Bearing'], ['last', 'Last heard'], ['adverts', 'Adverts']];
  const search = h('input', { class: 'search', placeholder: 'Find a node', 'aria-label': 'Find a node' });
  search.addEventListener('input', () => { q = search.value.toLowerCase(); draw(); });
  const onlyBtn = h('button', { class: 'btn ghost sm', type: 'button', 'aria-pressed': 'false', onclick: () => { only = !only; onlyBtn.setAttribute('aria-pressed', String(only)); onlyBtn.classList.toggle('on', only); draw(); }, text: 'Direct neighbours only' });
  function draw() {
    const had = document.activeElement === search;
    const rows = (only ? direct(nb) : nb).filter((n) => !q || n.name.toLowerCase().includes(q) || n.pk.startsWith(q))
      .sort((a, b) => sort === 'name' || sort === 'type' ? String(a[sort]).localeCompare(String(b[sort])) : (sort === 'km' ? (a.km ?? 1e9) - (b.km ?? 1e9) : (b[sort] ?? -1e9) - (a[sort] ?? -1e9)));
    clear(list).append(h('header', { class: 'card-h' }, h('h3', { text: `Nodes known · ${nb.length} · ${direct(nb).length} direct neighbours` }), onlyBtn, search),
      h('div', { class: 'ntable', role: 'table' },
        h('div', { class: 'nrow head', role: 'row' }, cols.map(([k, l]) => h('button', { type: 'button', class: sort === k ? 'on' : '', onclick: () => { sort = k; draw(); }, text: l }))),
        rows.slice(0, 400).map((n) => { const lq = linkQuality(n.snr); return h('button', { class: 'nrow', type: 'button', role: 'row', onclick: () => nodeDrawer(n) },
          h('span', { class: 'nname' }, h('i', { class: `dot t-${lq.tone}` }), h('b', { text: n.name }), n.zero ? h('span', { class: 'pill c1 sm', text: 'direct' }) : null),
          h('span', { class: 'dim', text: n.type }), h('span', { class: 'mono', text: `${num(n.snr, 1)} dB` }), h('span', { class: 'mono dim', text: `${num(n.rssi)} dBm` }),
          h('span', { class: 'mono', text: dist(n.km) }), h('span', { class: 'mono dim', text: n.deg == null ? '—' : `${Math.round(n.deg)}° ${compass(n.deg)}` }),
          h('span', { class: 'dim', text: ago(n.last) }), h('span', { class: 'mono dim', text: num(n.adverts) })); }),
        rows.length ? null : h('div', { class: 'empty', text: nb.length ? 'No node matches that.' : 'No nodes yet. A node shows up here once your repeater hears its advert, which can take a day or two on a quiet mesh.' })));
    if (had) search.focus();
  }
  root.append(h('div', { class: 'nodes-grid' }, scope, list)); draw();
  return () => mapEl?.destroy?.();
};
const netOn = () => prefs.get('netOnMap') !== false && !['off', undefined].includes(service.st.snap?.network?.settings?.net_source);
const dbs = (v) => String(v).replace('-', '−');
const legend = (t, l) => h('div', { class: 'lg' }, h('i', { class: `dot t-${t}` }), l);

function nodeDrawer(n) {
  const lq = linkQuality(n.snr);
  const contact = chat.s.contacts.find((c) => c.pk === n.pk);
  drawer(n.name, h('div', null,
    h('div', { class: 'node-hero' }, ring(lq.pct, { label: `${num(n.snr, 1)}`, sub: 'dB SNR', tone: lq.tone, size: 120 }),
      h('div', null, h('div', { class: `verdict t-${lq.tone}` }, h('b', { text: `${lq.label} link` }), h('p', { text: n.snr == null ? 'Heard only through other repeaters, so there is no signal reading for it.' : `${lq.spare > 0 ? `${num(lq.spare)} dB above` : 'Right at'} the weakest signal SF${radio.sf} can read. ${{ good: 'That is a healthy margin on your side. How well it hears you can differ.', warn: 'It works, but rain, leaves or new noise could cut it. More height or a better antenna helps.', bad: 'Expect missed packets.' }[lq.tone]}` })))),
    h('dl', { class: 'kv' }, [['Type', n.type], ['Distance', n.km != null ? `${dist(n.km)} ${compass(n.deg)} (${Math.round(n.deg)}°)` : 'No location advertised'], ['RSSI', `${num(n.rssi)} dBm`], ['Heard directly', n.zero ? (n.lately ? 'Yes, in the last day' : 'Yes, at some point') : 'No, via other repeaters'], ['First heard', n.first > 0 && n.first < 8e12 ? new Date(n.first * 1000).toLocaleString() : '—'], ['Last heard', ago(n.last)], ['Adverts', num(n.adverts)], ['Location', n.lat ? `${n.lat.toFixed(4)}, ${n.lon.toFixed(4)}` : '—'], ['Public key', n.pk]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: k === 'Public key' ? 'mono wrap' : '', text: v })])),
    h('div', { class: 'row gap' },
      contact ? h('button', { class: 'btn primary', type: 'button', onclick: () => { chat.open(chat.key.dm(contact.pk)); closeDrawer(); go('chat'); } }, icon('chat'), 'Message') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => { liveFilter.q = n.pk.slice(0, 2); closeDrawer(); go('live'); } }, icon('live'), 'Show its packets'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard?.writeText(n.pk) }, icon('copy'), 'Copy key'))));
}


// ---------- chat: MeshCore and Meshtastic, side by side or one at a time ----------
views.chat = (root) => {
  const layouts = [['both', 'Both'], ['meshcore', 'MeshCore'], ['meshtastic', 'Meshtastic']];
  let lay = prefs.get('chatLayout') || 'both';
  const bar = h('div', { class: 'deck-bar' });
  const box = h('div');
  root.append(bar, box);
  let undo = [];
  function paint() {
    undo.forEach((f) => f?.()); undo = [];
    clear(bar).append(h('div', { class: 'seg' }, layouts.map(([v, l]) => h('button', { type: 'button', class: lay === v ? 'on' : '', onclick: () => { lay = v; prefs.set('chatLayout', v); paint(); } }, l))),
      h('span', { class: 'muted', text: lay === 'both' ? 'Each box sends on its own mesh.' : '' }));
    clear(box);
    if (lay === 'both') {
      const a = h('div', { class: 'chatcol' }), b = h('div', { class: 'chatcol' });
      box.append(h('div', { class: 'chat-duo' }, a, b));
      undo.push(chatView(a, { drawer, compact: true, onFollow: followIt, toast }), mtChatView(b, { drawer, compact: true }));
    } else {
      const c = h('div');
      box.append(c);
      undo.push(lay === 'meshcore' ? chatView(c, { drawer, onFollow: followIt, toast }) : mtChatView(c, { drawer }));
    }
  }
  paint();
  return () => undo.forEach((f) => f?.());
};
views.meshtastic = (root) => meshtasticView(root, { drawer, closeDrawer, home: () => state.stats?.config?.repeater, goChat: (which) => { prefs.set('chatLayout', prefs.get('chatLayout') === 'meshcore' ? 'meshtastic' : prefs.get('chatLayout') || 'both'); go('chat'); } });

views.insights = (root) => insightsView(root, { stats: () => state.stats, neighbours });
views.reach = (root) => reachView(root, { drawer, go, nodes: neighbours, stats: () => state.stats });
const followIt = (hash) => { openInReach(hash); closeDrawer(); go('reach'); };

// ---------- system ----------
views.system = (root) => {
  const hw = state.hw || {};
  const comps = h('div', { class: 'comps' }, h('div', { class: 'skel' }));
  root.append(h('div', { class: 'cards' },
    h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Raspberry Pi' }), h('span', { class: 'muted', text: `${hw.system?.os || ''} · ${hw.system?.arch || ''}` })),
      h('div', { class: 'rings' },
        ring((hw.cpu?.usage_percent || 0) / 100, { label: `${num(hw.cpu?.usage_percent)}%`, sub: `CPU · ${hw.cpu?.count || '?'} cores` }),
        ring((hw.memory?.usage_percent || 0) / 100, { label: `${num(hw.memory?.usage_percent)}%`, sub: `${bytes(hw.memory?.used)} of ${bytes(hw.memory?.total)}`, tone: 'c2' }),
        ring((hw.disk?.usage_percent || 0) / 100, { label: `${num(hw.disk?.usage_percent)}%`, sub: `${bytes(hw.disk?.free)} free`, tone: 'c3' }),
        ring(Math.min(1, (hw.temperatures?.cpu_thermal || 0) / 85), { label: `${num(hw.temperatures?.cpu_thermal, 1)}°C`, sub: 'CPU temperature', tone: (hw.temperatures?.cpu_thermal || 0) > 70 ? 'warn' : 'good' })),
      h('dl', { class: 'kv cols' }, [['Kernel', hw.system?.kernel], ['System uptime', dur(hw.system?.uptime)], ['Load (1/5/15 min)', hw.cpu?.load_avg ? Object.values(hw.cpu.load_avg).map((x) => num(x, 2)).join(' · ') : '—'], ['Network sent', bytes(hw.network?.bytes_sent)], ['Network received', bytes(hw.network?.bytes_recv)], ['CPU clock', hw.cpu?.frequency ? `${num(hw.cpu.frequency)} MHz` : '—']].map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v ?? '—' })]))),
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Companions' })), comps),
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Scope security' }), icon('shield')),
      h('ul', { class: 'checks' }, ['Its service on the Pi opens no network port', 'Channel and airtime counts come from openHop\'s packet records, opened read-only; the service can\'t read anything else in that database', 'The page loads nothing from the internet unless you turn on the street map (strict content policy)', 'Mesh names and messages are shown as plain text, never as code', 'Companion commands allow-listed: no key export, reboot or radio changes', 'MeshCore history is read from openHop and never copied; Meshtastic keeps its last 200 messages on the Pi'].map((t) => h('li', { text: t }))))));
  // openHop's is_running is never set for its companions (the bridge is never start()ed), so it can't show health.
  // Green means Scope's Chat is linked to that companion right now; offline_queue_size is the queue's capacity, not a count.
  const linked = (c) => chat.s.status === 'online' && chat.s.name === c.companion_name;
  api('/api/companion/').then((list) => {
    clear(comps).append(...(list || []).map((c) => h('div', { class: 'comp' }, h('i', { class: `dot t-${linked(c) ? 'good' : 'mute'}` }), h('div', null, h('b', { text: c.node_name || c.companion_name }), h('small', { text: `${c.companion_name} · ${num(c.contacts_count)} contacts · ${num(c.channels_count)} channels${linked(c) ? ' · linked in Chat' : ''}` })))));
  }).catch(() => clear(comps).append(h('div', { class: 'empty', text: 'Companion list unavailable' })));
};

// ---------- help: plain answers, from facts.js ----------
views.help = (root) => {
  const limits = () => h('p', { class: 'mono' }, [7, 8, 9, 10, 11, 12].map((sf) => h('span', { class: `chip${sf === radio.sf ? ' c1' : ''}`, text: `SF${sf} ${dbs(snrLimit(sf))} dB` })));
  root.append(...HELP.map(([title, qs]) => h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: title })),
    qs.map(([q, a]) => h('details', { class: 'faq' }, h('summary', { text: q }), a.map((t) => (t === 'LIMITS' ? limits() : h('p', { text: t }))))))),
  h('p', { class: 'fine' }, h('span', null, `Checked against ${CHECKED}. For more, see the `, h('a', { class: 'linkish', href: 'https://docs.meshcore.io/faq/', target: '_blank', rel: 'noopener noreferrer', text: 'MeshCore FAQ' }), '. Your local group knows best which settings your area uses.')));
};

views.settings = (root) => {
  const opt = (k, label, choices, note) => h('div', { class: 'setting' }, h('span', null, label, note ? h('small', { class: 'muted', text: note }) : null), h('div', { class: 'seg' }, choices.map(([v, l]) => h('button', { type: 'button', class: (prefs.get(k) ?? choices[0][0]) === v ? 'on' : '', text: l, onclick: () => { prefs.set(k, v); applyPrefs(); render(); } }))));
  root.append(h('div', { class: 'cards' },
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Look' })),
      opt('accent', 'Accent colour', [['cyan', 'Cyan'], ['mint', 'Mint'], ['violet', 'Violet'], ['amber', 'Amber'], ['red', 'Night red']], 'Night red keeps your night vision'),
      opt('density', 'Spacing', [['comfy', 'Comfortable'], ['compact', 'Compact']]),
      opt('text', 'Text size', [['normal', 'Normal'], ['large', 'Large']]),
      opt('motion', 'Animations', [[true, 'On'], [false, 'Reduced']]),
      opt('clock24', 'Clock', [[false, '12-hour'], [true, '24-hour']])),
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Units and maps' })),
      opt('units', 'Distance', [['mi', 'Miles'], ['km', 'Kilometres']]),
      opt('temp', 'Temperature', [['C', '°C'], ['F', '°F']]),
      opt('tiles', 'Street map on the maps', [[false, 'Off (private)'], [true, 'On']], 'Loads map pictures from OpenStreetMap'),
      opt('netOnMap', 'Other packets on the Scope map', [['all', 'Whole server'], ['near', 'My regions'], [false, 'Hide']], 'From your Hoptics Network source'),
      opt('mtOnMap', 'Meshtastic nodes on the Scope map', [[true, 'Show'], [false, 'Hide']])),
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Chat and alerts' })),
      opt('chatLayout', 'Chat page shows', [['both', 'Both meshes'], ['meshcore', 'MeshCore'], ['meshtastic', 'Meshtastic']]),
      opt('sound', 'Sound for new messages', [['off', 'Off'], ['dm', 'Direct only'], ['all', 'All messages']], 'A soft chime while Scope is open'),
      opt('react', 'Sending reactions', [[true, 'On'], [false, 'Off']], 'MeshCore has no reaction field, so each one is a message and a packet of airtime'),
      opt('verify', 'Verified mark', [[true, 'On'], [false, 'Off']], 'Needs Hoptics Network on'),
      opt('verifyN', 'Observers needed', [[1, '1'], [2, '2'], [3, '3'], [5, '5']], 'Your own boards don\'t count'),
      opt('refresh', 'Dashboard refresh', [[30, '30 s'], [15, '15 s'], [60, '60 s']])),
    h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Dashboard' })),
      h('p', { class: 'fine', text: 'Press Customize on the Command Deck to move, resize, hide and add widgets. Your layout is saved in this browser; "Make this the default for everyone" shares it with other browsers that haven\'t customised theirs.' }),
      h('div', { class: 'row gap' }, h('button', { class: 'btn', type: 'button', onclick: () => { deckEditing = true; go('deck'); } }, icon('edit', 16), 'Customize the deck'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => { try { localStorage.removeItem(LAYOUT_KEY); } catch { /* ignore */ } toast('Your deck is back to the default.'); }, text: 'Reset my deck' }),
        h('button', { class: 'btn ghost', type: 'button', onclick: kiosk }, icon('full', 16), 'Wall display'))),
    h('p', { class: 'fine span2', text: 'The street map loads map pictures from OpenStreetMap. With it off, Scope loads nothing from the internet. These settings are saved in this browser only. Hoptics Scope v' + UI_VERSION + ' · by Bluffs · MIT licence.' })));
};


// ---------- alerts desk (data from the Scope service via openHop's runtime API) ----------
const SEEN_KEY = 'hoptics.scope.seenAlerts';
const alertsState = { snap: null, err: '', seen: new Set((() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { return []; } })()) };
const markSeen = (id) => { alertsState.seen.add(id); try { localStorage.setItem(SEEN_KEY, JSON.stringify([...alertsState.seen].slice(-200))); } catch { /* ignore */ } };
async function loadAlerts() {
  await service.load();
  alertsState.snap = service.st.snap; alertsState.err = service.st.err;
  return alertsState.snap;
}
// Only say what was really checked: weather alerts are US only, and a source can be down.
const allClear = (sn) => (!sn ? 'Waiting for the service…' : sn.errors?.length ? "No alerts to show, but a source couldn't be checked." : sn.nws_covers === false ? 'No earthquakes listed nearby. Weather alerts here come from the US National Weather Service, which doesn\'t cover this spot: use your own weather service.' : 'No active alerts listed for your area.');
let alertChans = null;
async function loadAlertChannels() {
  try { const l = await api('/api/companion/channels'); alertChans = Array.isArray(l) ? l.map((c) => ({ idx: c.index, name: String(c.name || '') })).filter((c) => c.name) : []; }
  catch { alertChans = []; }
}
function alertChannel() {
  const want = String(alertsState.snap?.config?.channel || '#alert').toLowerCase();
  const list = alertChans || [];
  return list.find((c) => c.name.toLowerCase() === want) || list.find((c) => /^#?alerts?$/i.test(c.name));
}
function sendAlertBtn(a, after) {
  const ch = alertChannel();
  if (!ch) return h('span', { class: 'muted', text: alertChans ? `No ${alertsState.snap?.config?.channel || '#alert'} channel on your companion` : 'Loading channels…' });
  const b = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
    b.disabled = true; clear(b).append('Sending…');
    try {
      await api('/api/companion/send_channel_message', { method: 'POST', body: { channel_idx: ch.idx, text: String(a.text).slice(0, 140) } });
      markSeen(a.id); clear(b).append(icon('send'), `Sent to ${ch.name}`); after?.();
    } catch (e) { b.disabled = false; clear(b).append(icon('retry'), `Retry (${e.message})`); }
  } }, icon('send'), `Send to ${ch.name}`);
  return b;
}
const sevTone = (s) => ({ extreme: 'bad', severe: 'bad', moderate: 'warn', minor: 'c1' }[s] || 'c1');
function alertDrawer(a) {
  drawer(`${a.source} · ${a.title}`, h('div', null,
    h('div', { class: `verdict t-${sevTone(a.severity)}` }, h('b', { text: a.title }), h('p', { text: a.area || '' })),
    h('div', { class: 'sub' }, h('h4', { text: 'What would be sent (you choose)' }), h('blockquote', { class: 'quote', text: a.text })),
    a.detail ? h('div', { class: 'sub' }, h('h4', { text: 'Details' }), h('p', { class: 'lead', text: a.detail })) : null,
    a.instruction ? h('div', { class: 'sub' }, h('h4', { text: 'What to do' }), h('p', { class: 'lead', text: a.instruction })) : null,
    h('dl', { class: 'kv' }, [['Source', a.source], ['Severity', a.severity], ['Issued', a.at || '—'], ['Ends', a.expires || '—']].map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
    h('div', { class: 'row gap' }, sendAlertBtn(a), h('button', { class: 'btn ghost', type: 'button', onclick: () => { markSeen(a.id); closeDrawer(); }, text: 'Dismiss' }))));
}
views.alerts = (root) => {
  const body = h('div', { class: 'cards' }, h('div', { class: 'skel span2' }));
  root.append(body);
  const draw = (timed) => {
    const sn = alertsState.snap, cfg = sn?.config || {};
    const rep = state.stats?.config?.repeater || {};
    const f = (k, v, attrs = {}) => h('input', { class: 'search', name: k, value: v ?? '', ...attrs });
    const lat = f('lat', cfg.lat ?? rep.latitude, { inputmode: 'decimal', 'aria-label': 'Latitude' });
    const lon = f('lon', cfg.lon ?? rep.longitude, { inputmode: 'decimal', 'aria-label': 'Longitude' });
    const metric = prefs.get('units') === 'km', per = metric ? 1 : 0.621371;
    const rad = f('radius', Math.round((cfg.radius_km ?? 150) * per), { inputmode: 'numeric', 'aria-label': `Radius in ${metric ? 'km' : 'miles'}` });
    const mag = f('mag', cfg.quake_min_mag ?? 3, { inputmode: 'decimal', 'aria-label': 'Minimum quake magnitude' });
    const chn = f('ch', cfg.channel ?? '#alert', { 'aria-label': 'Alert channel', maxlength: 32 });
    const msg = h('p', { class: 'fine' });
    const save = async () => {
      const n = (el, lo, hi) => { const v = parseFloat(el.value); return isFinite(v) && v >= lo && v <= hi ? v : null; };
      const config = { lat: n(lat, -90, 90), lon: n(lon, -180, 180), radius_km: Math.max(10, Math.min(1000, Math.round((n(rad, 5, 1000) ?? 150 * per) / per))), quake_min_mag: n(mag, 1, 9) ?? 3, nws: true, usgs: true, poll_minutes: 5, channel: chn.value.trim().slice(0, 32) || '#alert' };
      if (config.lat == null || config.lon == null) { msg.textContent = 'Enter a valid latitude and longitude.'; return; }
      msg.textContent = 'Saving…';
      try { await saveConfig(config); msg.textContent = 'Saved. The service restarts and checks for alerts within a minute.'; setTimeout(() => loadAlerts().then(draw), 20000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
    };
    const list = sn?.alerts || [];
    const secs = [
      h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: `Active alerts · ${list.length}` }),
        h('span', { class: `pill ${sn && !sn.errors?.length ? 'good' : 'warn'}` }, h('i', { class: 'dot' }), sn ? `Service checked ${ago(sn.updated)}` : 'Service not reporting')),
        alertsState.err ? h('div', { class: 'verdict t-warn' }, h('b', { text: 'Service' }), h('p', { text: alertsState.err })) : null,
        (sn?.errors || []).map((e) => h('p', { class: 'fine t-warn', text: e })),
        list.length ? h('div', { class: 'alist' }, list.map((a) => h('div', { class: `acard t-${sevTone(a.severity)}` },
          h('button', { class: 'acard-main', type: 'button', onclick: () => alertDrawer(a) }, h('span', { class: 'tag', text: a.source }), h('b', { text: a.title }), h('small', { text: a.area || '' })),
          h('div', { class: 'row gap' }, sendAlertBtn(a), alertsState.seen.has(a.id) ? h('span', { class: 'muted', text: 'handled' }) : null))))
          : h('div', { class: 'empty big', text: allClear(sn) })),
      h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Alert area' })),
        h('div', { class: 'form' }, h('label', null, 'Latitude', lat), h('label', null, 'Longitude', lon), h('label', null, `Quake radius (${metric ? 'km' : 'mi'})`, rad), h('label', null, 'Min quake magnitude', mag), h('label', null, 'Send to channel', chn)),
        h('div', { class: 'row gap' }, h('button', { class: 'btn', type: 'button', onclick: () => { lat.value = rep.latitude ?? ''; lon.value = rep.longitude ?? ''; }, text: 'Use repeater location' }), h('button', { class: 'btn primary', type: 'button', onclick: save, text: 'Save' })), msg),
      h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'How it works' }), icon('shield')),
        h('ul', { class: 'checks' }, ['Weather alerts from the US National Weather Service for your exact spot (United States only)', 'Earthquakes from USGS within your radius, last 6 hours. Outside the US, ones below about magnitude 4.5 are often not listed', 'Nothing is ever sent on its own: new alerts pop up ready, you press Send', 'Sending uses openHop directly, so your phone app keeps its chat link', 'The service opens no network port; only signed-in openHop users can see its data'].map((t) => h('li', { text: t }))))];
    // the minute refresh only touches the alert list, so the area form keeps whatever you're typing
    if (timed && body.children.length === secs.length) swap(body.children[0], secs[0]);
    else clear(body).append(...secs);
  };
  Promise.all([loadAlerts(), loadAlertChannels()]).then(() => draw());
  const t = setInterval(() => loadAlerts().then(() => { if (!document.querySelector('.drawer.open')) draw(true); }), 60000);
  return () => clearInterval(t);
};

// pop-up for new alerts on any page: ready to send for 45 s, never sent automatically
const banner = h('div', { class: 'abanner', hidden: true });
let bannerTimer = 0;
function showBanner(a) {
  clearInterval(bannerTimer);
  let left = 45;
  const count = h('b', { text: `${left}s` });
  clear(banner).append(h('div', { class: 'ab-t' }, h('span', { class: 'tag', text: `${a.source} · ready ` }), count),
    h('div', { class: 'ab-m', text: a.text }),
    h('div', { class: 'row gap' }, sendAlertBtn(a, hide), h('button', { class: 'btn ghost sm', type: 'button', onclick: () => alertDrawer(a), text: 'Details' }), h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { markSeen(a.id); hide(); }, text: 'Dismiss' })));
  banner.hidden = false;
  bannerTimer = setInterval(() => { left -= 1; count.textContent = `${left}s`; if (left <= 0) { markSeen(a.id); hide(); } }, 1000);
  function hide() { clearInterval(bannerTimer); banner.hidden = true; }
}
async function watchAlerts() {
  if (!alertChans) await loadAlertChannels();
  const sn = await loadAlerts();
  const fresh = (sn?.alerts || []).find((a) => !alertsState.seen.has(a.id));
  if (fresh && banner.hidden) showBanner(fresh);
}

// ---------- shell ----------
let current = 'deck', cleanup = null;
const main = h('main', { class: 'main' });
const titleEl = h('h2', { class: 'page-t' });
const liveDot = h('span', { class: 'pill' });
const nav = h('nav', { class: 'nav' }, NAV.map(([id, label]) => h('a', { href: `#/${id}`, class: 'nav-i', 'data-id': id }, icon(id), h('span', { text: label }))));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.documentElement.classList.contains('kiosk')) leaveKiosk(); });
function applyPrefs() {
  const r = document.documentElement;
  r.classList.toggle('calm', !prefs.get('motion'));
  r.classList.toggle('compact', prefs.get('density') === 'compact');
  r.classList.toggle('large', prefs.get('text') === 'large');
  ['mint', 'violet', 'amber', 'red'].forEach((a) => r.classList.toggle(`acc-${a}`, prefs.get('accent') === a));
}
// unread counts on the Chat menu item, and an optional chime
function paintBadges() {
  const n = [...chat.s.unread.values()].reduce((a, b) => a + b, 0) + [...mt.unread.values()].reduce((a, b) => a + b, 0);
  document.title = `${n ? `(${n > 99 ? '99+' : n}) ` : ''}Hoptics Scope`;
  const a = nav.querySelector('.nav-i[data-id="chat"]');
  if (!a) return;
  let b = a.querySelector('.badge');
  if (!n) { b?.remove(); return; }
  if (!b) { b = h('span', { class: 'badge' }); a.append(b); }
  b.textContent = n > 99 ? '99+' : String(n);
}
let audio = null;
addEventListener('pointerdown', () => { if (!audio) { try { audio = new AudioContext(); } catch { audio = false; } } }, { once: true });
function chime(dm) {
  const want = prefs.get('sound') || 'off';
  if (want === 'off' || (want === 'dm' && !dm) || !audio || document.hidden === false && current === 'chat') return;
  try {
    const t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(1320, t + 0.12);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.4);
  } catch { /* audio not available */ }
}
function go(id) { if (location.hash !== `#/${id}`) location.hash = `#/${id}`; else render(); }
function render() {
  cleanup?.(); cleanup = null; closeDrawer();
  current = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'deck';
  if (!views[current] && current !== 'network') current = 'deck';
  nav.querySelectorAll('.nav-i').forEach((a) => a.classList.toggle('on', a.dataset.id === current));
  titleEl.textContent = NAV.find((n) => n[0] === current)[1];
  clear(main);
  const root = h('div', { class: `view v-${current}` });
  main.append(root);
  if (!state.stats && !['help', 'settings'].includes(current)) {
    const b = h('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: async () => { b.disabled = true; await retry(); b.disabled = false; } });
    root.append(h('section', { class: 'card glass' }, h('div', { class: 'empty big' }, h('p', { text: "Scope can't reach openHop on your repeater yet. It keeps trying by itself." }), h('p', { class: 'fine', text: state.down || state.err || 'Waiting for an answer.' }), b)));
    return;
  }
  if (current === 'chat') { chat.s.active && chat.s.unread.delete(chat.s.active); }
  cleanup = current === 'network' ? networkView(root, { drawer, home: () => state.stats?.config?.repeater }) : views[current](root) || null;
  paintBadges();
}
function setLive(s) {
  clear(liveDot).append(h('i', { class: 'dot' }), { live: 'Live', connecting: 'Connecting', reconnecting: 'Reconnecting', 'signed-out': 'Signed out', idle: 'Idle' }[s] || s);
  liveDot.className = `pill ${s === 'live' ? 'good' : s === 'signed-out' ? 'bad' : 'warn'}`;
  if (s === 'signed-out') signedOut();
}
function signedOut() {
  clear(document.body).append(h('div', { class: 'bg' }), h('div', { class: 'gate solo glass' }, reticle(56), h('h2', { text: 'Sign in to openHop first' }),
    h('p', { text: 'Hoptics Scope uses your openHop dashboard login. Sign in there, then come back to this page.' }),
    h('a', { class: 'btn primary', href: '/', text: 'Open the dashboard' })));
}

// refresh the repeater's state; when openHop comes back, draw the page that couldn't be drawn before
async function retry() {
  const had = !!state.stats;
  try { await loadCore(); if (!had && state.stats) { await loadSelf(state.stats.local_hash); feed.seed(); render(); } } catch (e) { if (e instanceof AuthError) signedOut(); }
}
async function boot() {
  applyPrefs();
  if (!token()) return signedOut();
  const clockEl = h('span', { class: 'mono dim' });
  setInterval(() => { clockEl.textContent = fmtTime(new Date(), false); }, 1000);
  document.body.append(h('div', { class: 'bg' }),
    h('div', { class: 'app' },
      h('aside', { class: 'side' }, h('a', { class: 'brand', href: '#/deck' }, reticle(34), h('div', null, h('b', { text: 'Hoptics' }), h('span', { text: 'SCOPE' }))), nav,
        h('div', { class: 'side-f' }, h('a', { class: 'side-link', href: '/', text: '← openHop dashboard' }))),
      h('div', { class: 'col' }, h('header', { class: 'top' }, titleEl, h('div', { class: 'top-r' }, liveDot, clockEl)), restartNote, downNote, main)),
    drawerEl, banner, toastEl, h('button', { class: 'kiosk-x', type: 'button', 'aria-label': 'Leave wall display', onclick: leaveKiosk }, icon('close', 18)));
  feed.on('status', setLive);
  service.on('change', checkRestart);
  service.start();
  chat.on('change', paintBadges); mt.on('change', paintBadges);
  chat.on('incoming', (m) => chime(m.k?.startsWith('d:'))); mt.on('incoming', (m) => chime(m.k?.startsWith('d:')));
  api(`/api/plugins/settings?id=hoptics.scope`).then((r) => { sharedLayout = r?.config?.deck_layout || null; if (current === 'deck' && !localStorage.getItem(LAYOUT_KEY) && sharedLayout) render(); }).catch(() => {});
  watchAlerts(); setInterval(watchAlerts, 60000); setLive(feed.state.status);
  try { await loadCore(); await loadSelf(state.stats?.local_hash); } catch (e) { if (e instanceof AuthError) return signedOut(); state.err = e.message; }
  feed.seed(); feed.connect(); startSessionRefresh();
  const tickDeck = () => setTimeout(() => retry().then(() => { if (state.stats && current === 'deck' && !document.querySelector('.drawer.open') && document.visibilityState === 'visible') deckRefresh?.(); }).finally(tickDeck), state.down ? 10000 : (Number(prefs.get('refresh')) || 30) * 1000);
  tickDeck();
  addEventListener('hashchange', render);
  render();
}
boot();
