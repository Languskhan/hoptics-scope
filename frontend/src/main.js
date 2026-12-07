// Hoptics Scope — app shell, views and drill-down drawer.
import { h, clear, icon, reticle, api, AuthError, feed, token, prefs, startSessionRefresh, saveConfig, typeName, routeName, PAYLOAD_KEY, num, ago, dur, clock, bytes, short, geo, dist, compass, linkQuality, noiseVerdict, hops } from './core.js';
import { spark, timeChart, bars, ring, radar } from './charts.js';
import { chatView, chat } from './chat.js';
import { dopplerMap } from './map.js';
import { networkView } from './network.js';

const C = { c1: '#5fe1ff', c2: '#3cf5c4', c3: '#9b8cff', warn: '#ffb84d', bad: '#ff5d73', good: '#3ee08f' };
const NAV = [['deck', 'Command Deck'], ['live', 'Live Traffic'], ['nodes', 'Scope & Nodes'], ['network', 'Network'], ['chat', 'Chat'], ['alerts', 'Alerts'], ['system', 'System'], ['settings', 'Settings']];
const state = { stats: null, hw: null, metrics: {}, noise: {}, pstats: {}, routes: {}, err: '', loadedAt: 0 };

// ---------- data ----------
async function loadCore() {
  const [stats, hw, ns] = await Promise.allSettled([api('/api/stats'), api('/api/hardware_stats'), state.noiseBase == null || Date.now() - (state.noiseAt || 0) > 3600e3 ? api('/api/noise_floor_history?hours=168') : Promise.resolve(null)]);
  if (ns.status === 'fulfilled' && ns.value) {
    const v = (ns.value.history || []).map((p) => p.noise_floor_dbm).filter((x) => isFinite(x)).sort((a, b) => a - b);
    if (v.length >= 20) { state.noiseBase = v[Math.floor(v.length * 0.1)]; state.noiseAt = Date.now(); }
  }
  if (stats.status === 'rejected' && stats.reason instanceof AuthError) throw stats.reason;
  if (stats.status === 'fulfilled') state.stats = stats.value;
  if (hw.status === 'fulfilled') state.hw = hw.value;
  state.loadedAt = Date.now();
}
const cache = {};
async function cached(key, fn, ttl = 30000) {
  const c = cache[key];
  if (c && Date.now() - c.t < ttl) return c.v;
  const v = await fn(); cache[key] = { v, t: Date.now() }; return v;
}
const metrics = (hours) => cached(`m${hours}`, () => api(`/api/metrics_graph_data?hours=${hours}`));
const noiseHist = (hours) => cached(`n${hours}`, () => api(`/api/noise_floor_history?hours=${hours}`));
const noiseStats = (hours) => cached(`ns${hours}`, () => api(`/api/noise_floor_stats?hours=${hours}`));
const pktStats = (hours) => cached(`p${hours}`, () => api(`/api/packet_stats?hours=${hours}`));
const routeStats = (hours) => cached(`r${hours}`, () => api(`/api/route_stats?hours=${hours}`));
const series = (m, type) => m?.series?.find((s) => s.type === type)?.data || [];

function neighbours() {
  const st = state.stats, me = st?.config?.repeater;
  const lat0 = me?.latitude, lon0 = me?.longitude, haveMe = lat0 && lon0;
  return Object.entries(st?.neighbors || {}).map(([pk, n]) => {
    const valid = n.latitude && n.longitude && Math.abs(n.latitude) <= 85 && Math.abs(n.longitude) <= 180;
    const g = haveMe && valid ? geo(lat0, lon0, n.latitude, n.longitude) : null;
    return { pk, name: String(n.node_name || pk.slice(0, 8)).slice(0, 40), type: String(n.contact_type || (n.is_repeater ? 'Repeater' : 'Node')), repeater: !!n.is_repeater, snr: n.snr, rssi: n.rssi, last: n.last_seen, first: n.first_seen, adverts: n.advert_count, zero: !!n.zero_hop, lat: n.latitude, lon: n.longitude, km: g?.km ?? null, deg: g?.deg ?? null };
  });
}

// ---------- drawer ----------
const drawerEl = h('div', { class: 'drawer', 'aria-hidden': 'true' });
function drawer(title, body, { wide = false } = {}) {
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
function ranged(build, ranges = [1, 6, 24, 168], start = 6) {
  const box = h('div', { class: 'ranged' });
  const body = h('div', { class: 'ranged-b' }, h('div', { class: 'skel' }));
  const seg = h('div', { class: 'seg', role: 'tablist' });
  let cur = start;
  const go = async (r) => {
    cur = r; seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', +b.dataset.r === r));
    clear(body).append(h('div', { class: 'skel' }));
    try { const el = await build(r); if (cur === r) clear(body).append(el); } catch (e) { clear(body).append(h('div', { class: 'empty', text: `Could not load: ${e.message}` })); }
  };
  ranges.forEach((r) => seg.append(h('button', { type: 'button', 'data-r': r, text: r < 24 ? `${r}h` : r === 24 ? '24h' : `${r / 24}d`, onclick: () => go(r) })));
  box.append(seg, body); go(start);
  return box;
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

views.deck = (root) => {
  const st = state.stats, cfg = st?.config || {}, rep = cfg.repeater || {};
  const nb = neighbours();
  const drops = st ? (st.dropped_count / Math.max(1, st.rx_count)) * 100 : null;
  const nv = noiseVerdict(st?.noise_floor_dbm, state.noiseBase);
  const hero = h('section', { class: 'hero glass' },
    h('div', { class: 'hero-l' },
      h('div', { class: 'eyebrow', text: 'Repeater' }),
      h('h1', { class: 'hero-name', text: cfg.node_name || '—' }),
      h('div', { class: 'chips' },
        h('span', { class: 'chip c1', text: (rep.mode || 'forward').toUpperCase() }),
        h('span', { class: 'chip', text: `#${short(st?.local_hash, 6)}` }),
        h('span', { class: 'chip', text: `Up ${dur(st?.uptime_seconds)}` }),
        rep.max_flood_hops ? h('span', { class: 'chip', text: `Max ${rep.max_flood_hops} hops` }) : null),
      h('div', { class: 'hero-stats' },
        stat('Heard', num(st?.rx_count)), stat('Forwarded', num(st?.forwarded_count)), stat('Neighbours', num(nb.length)), stat('Zero-hop', num(nb.filter((n) => n.zero).length))),
      h('p', { class: 'hero-note' }, h('i', { class: `dot t-${nv.tone}` }), ` RF is ${nv.label.toLowerCase()} at ${num(st?.noise_floor_dbm, 1)} dBm. `, h('button', { class: 'linkish', type: 'button', onclick: noiseDrawer, text: 'Why it matters' }))),
    h('button', { class: 'hero-r', type: 'button', onclick: () => go('nodes'), 'aria-label': 'Open the scope' }, radar(nb.map((n) => ({ ...n })), { size: 300, sweep: prefs.get('motion') }), h('span', { class: 'hero-r-l', text: 'Open scope' })));

  const grid = h('section', { class: 'tiles' });
  const mbox = h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Traffic' }), h('span', { class: 'muted', text: 'Received, sent and dropped per minute' })),
    ranged(async (hrs) => { const m = await metrics(hrs); return timeChart([{ name: 'Received', color: C.c1, points: series(m, 'rx_count') }, { name: 'Sent', color: C.c2, points: series(m, 'tx_count') }, { name: 'Dropped', color: C.bad, points: series(m, 'drop_count'), fill: false }], { fmt: (v) => num(v) }); }));
  const nbox = h('section', { class: 'card glass clickable-card', onclick: (e) => { if (!e.target.closest('.seg')) noiseDrawer(); } }, h('header', { class: 'card-h' }, h('h3', { text: 'Noise floor' }), h('span', { class: `pill ${nv.tone}`, text: nv.label })),
    ranged(async (hrs) => { const d = await noiseHist(hrs); return timeChart([{ name: 'Noise', color: C.c3, points: (d?.history || []).map((p) => [p.timestamp, p.noise_floor_dbm]) }], { unit: ' dBm', height: 200 }); }, [1, 6, 24], 6));
  const mix = h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Packet mix · 24h' }), h('span', { class: 'muted', text: 'Tap a bar to filter live traffic' })), h('div', { class: 'skel' }));
  const why = h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Why packets were dropped · 24h' })), h('div', { class: 'skel' }));
  const hw = state.hw;
  const pi = h('section', { class: 'card glass clickable-card', onclick: () => go('system') }, h('header', { class: 'card-h' }, h('h3', { text: 'Pi health' }), h('span', { class: 'tile-go' }, icon('arrow', 14))),
    h('div', { class: 'rings' },
      ring((hw?.cpu?.usage_percent || 0) / 100, { label: `${num(hw?.cpu?.usage_percent)}%`, sub: 'CPU', tone: (hw?.cpu?.usage_percent || 0) > 80 ? 'bad' : 'c1' }),
      ring((hw?.memory?.usage_percent || 0) / 100, { label: `${num(hw?.memory?.usage_percent)}%`, sub: 'Memory', tone: 'c2' }),
      ring(Math.min(1, (hw?.temperatures?.cpu_thermal || 0) / 85), { label: `${num(hw?.temperatures?.cpu_thermal)}°`, sub: 'CPU °C', tone: (hw?.temperatures?.cpu_thermal || 0) > 70 ? 'warn' : 'c3' })));
  root.append(hero, grid, h('div', { class: 'cards' }, mbox, nbox, mix, why, pi));

  // tiles with 1h sparklines
  metrics(1).then((m) => {
    clear(grid);
    const sv = (t) => series(m, t).map((p) => p[1]);
    grid.append(
      tile({ label: 'Heard / hour', value: num(st?.rx_per_hour), sparkVals: sv('rx_count'), sub: 'Packets this repeater received', onClick: () => metricDrawer('Heard per minute', 'rx_count', C.c1, 'Every packet the radio decoded, including ones it chose not to repeat.') }),
      tile({ label: 'Forwarded / hour', value: num(st?.forwarded_per_hour), tone: 'c2', sparkVals: sv('tx_count'), sub: 'Packets passed on to the mesh', onClick: () => metricDrawer('Sent per minute', 'tx_count', C.c2, 'Packets this repeater transmitted. High numbers with a low drop rate mean it is carrying real traffic.') }),
      tile({ label: 'Drop rate', value: num(drops, 1), unit: '%', tone: drops > 40 ? 'warn' : 'c3', sparkVals: sv('drop_count'), sub: `${num(st?.dropped_count)} dropped of ${num(st?.rx_count)}`, onClick: () => metricDrawer('Dropped per minute', 'drop_count', C.bad, 'Drops are usually healthy: duplicates already sent, packets past the hop limit, or ones that score too low. A sudden jump is worth a look.') }),
      tile({ label: 'Signal', value: num(avgOf(sv('avg_snr')), 1), unit: 'dB SNR', tone: 'good', sparkVals: sv('avg_snr').filter((x) => x), sub: `RSSI ${num(avgOf(sv('avg_rssi')), 0)} dBm · last hour`, onClick: () => metricDrawer('Average SNR', 'avg_snr', C.good, 'Average signal-to-noise of packets heard. LoRa decodes below 0 dB; above +5 dB is a strong link.', ' dB') }),
      tile({ label: 'Neighbours', value: num(nb.length), tone: 'c1', sparkVals: sv('neighbor_count'), sub: `${nb.filter((n) => n.repeater).length} repeaters · ${nb.filter((n) => n.zero).length} heard directly`, onClick: () => go('nodes') }),
      tile({ label: 'Noise floor', value: num(st?.noise_floor_dbm, 1), unit: 'dBm', tone: nv.tone === 'good' ? 'c3' : nv.tone, sub: nv.label, onClick: noiseDrawer }));
  }).catch(() => { clear(grid).append(h('div', { class: 'empty', text: 'Metrics are not available on this openHop version.' })); });

  pktStats(24).then((p) => {
    clear(mix).append(bars((p?.packet_types || []).sort((a, b) => b.count - a.count).map((t) => ({ label: typeName(t.type), value: t.count, tone: PAYLOAD_KEY[t.type] || 'c1', onClick: () => { liveFilter.type = t.type; go('live'); } }))));
    mix.prepend(h('header', { class: 'card-h' }, h('h3', { text: 'Packet mix · 24h' }), h('span', { class: 'muted', text: 'Tap a bar to filter live traffic' })));
    clear(why).append(h('header', { class: 'card-h' }, h('h3', { text: 'Why packets were dropped · 24h' })), bars((p?.drop_reasons || []).sort((a, b) => b.count - a.count).map((d) => ({ label: dropLabel(d.reason), value: d.count, tone: 'bad', onClick: () => dropDrawer(d.reason, d.count) }))));
  }).catch(() => {});
};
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

const DROP = { duplicate: 'Already sent (duplicate)', hop_limit: 'Past the hop limit', score: 'Signal score too low', policy: 'Blocked by policy', rate_limit: 'Advert rate limit', loop: 'Loop detected' };
const dropLabel = (r) => { const k = Object.keys(DROP).find((k) => String(r).toLowerCase().includes(k)); return k ? DROP[k] : String(r).replace(/_/g, ' ').slice(0, 40); };
function dropDrawer(reason, count) {
  const tips = {
    duplicate: 'Normal. Several repeaters carry the same packet; yours ignores copies it already sent. This saves airtime.',
    hop: 'The packet already travelled the maximum number of hops your repeater allows. Raising the limit carries traffic farther but uses more airtime.',
    score: 'The packet arrived too weak for your score threshold, so a better-placed repeater is expected to carry it.',
    policy: 'Your openHop policy rules filtered it. Review them in the dashboard if this is unexpected.',
    rate: 'A node is advertising too often; openHop throttled it to protect airtime.',
    loop: 'The packet path already contained this repeater, so it was not sent again.',
  };
  const k = Object.keys(tips).find((x) => String(reason).toLowerCase().includes(x));
  drawer(dropLabel(reason), h('div', null, h('div', { class: 'verdict t-c1' }, h('b', { text: `${num(count)} packets in 24h` }), h('p', { text: tips[k] || 'openHop chose not to forward these packets.' })),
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
      h('span', { class: 'mono dim', text: `${num(p.airtime_ms)} ms` }),
      h('span', null, p.transmitted ? h('span', { class: 'pill good sm', text: 'Forwarded' }) : p.is_duplicate ? h('span', { class: 'pill sm', text: 'Duplicate' }) : p.drop_reason ? h('span', { class: 'pill bad sm', text: dropLabel(p.drop_reason) }) : h('span', { class: 'pill sm', text: 'Heard' })));
  };
  const headRow = h('div', { class: 'prow head', role: 'row' }, ['Time', 'Type', 'Route', 'From → To', 'SNR', 'RSSI', 'Airtime', 'Outcome'].map((t) => h('span', { text: t })));
  function draw() {
    const list = feed.state.packets.filter(match).slice(0, 250);
    count.textContent = `${list.length} shown · ${feed.state.packets.length} buffered`;
    clear(table).append(headRow, ...(list.length ? list.map((p) => row(p)) : [h('div', { class: 'empty big', text: 'Waiting for packets that match…' })]));
  }
  paint(); draw();
  const un1 = feed.on('packet', (p) => { if (liveFilter.paused || !match(p)) return; table.insertBefore(row(p, true), headRow.nextSibling); while (table.children.length > 251) table.lastChild.remove(); count.textContent = `${Math.min(250, table.children.length - 1)} shown · ${feed.state.packets.length} buffered`; });
  const un2 = feed.on('seed', draw);
  return () => { un1(); un2(); };
};

function packetDrawer(p) {
  const lq = linkQuality(p.snr);
  const path = hops(p.forwarded_path || p.original_path, p.path_hash_size);
  const story = [
    `${typeName(p.type)} heard at ${clock(p.timestamp)} by ${routeName(p.route).toLowerCase()} routing.`,
    `Signal was ${lq.label.toLowerCase()}: ${num(p.snr, 1)} dB SNR, ${num(p.rssi)} dBm.`,
    path.length ? `It had already crossed ${path.length} hop${path.length === 1 ? '' : 's'}.` : 'It arrived with no recorded path (first hop or direct).',
    p.transmitted ? `This repeater passed it on after waiting ${num(p.tx_delay_ms)} ms, using ${num(p.airtime_ms)} ms of airtime.` : p.is_duplicate ? 'It was a copy of a packet already handled, so it was not sent again.' : p.drop_reason ? `It was not forwarded: ${dropLabel(p.drop_reason).toLowerCase()}.` : 'It was heard but not forwarded.',
  ];
  const raw = String(p.raw_packet || '').replace(/[^0-9a-f]/gi, '').slice(0, 1024);
  drawer('Packet', h('div', null,
    h('div', { class: `verdict t-${p.transmitted ? 'good' : p.drop_reason ? 'warn' : 'c1'}` }, h('b', { text: typeName(p.type) }), h('p', { text: story.join(' ') })),
    path.length ? h('div', { class: 'sub' }, h('h4', { text: 'Path so far' }), h('div', { class: 'path' }, path.map((x, i) => [i ? h('span', { class: 'path-a', text: '›' }) : null, h('span', { class: 'chip mono', text: x })]), h('span', { class: 'path-a', text: '›' }), h('span', { class: 'chip c1', text: 'you' }))) : null,
    h('dl', { class: 'kv' }, [['Hash', p.packet_hash], ['Source', p.src_hash], ['Destination', p.dst_hash], ['Route', routeName(p.route)], ['Payload', `${num(p.payload_length)} bytes`], ['Length', `${num(p.length)} bytes`], ['Score', num(p.score, 2)], ['Listen-before-talk', p.lbt_channel_busy ? `busy · ${p.lbt_attempts} tries` : `${num(p.lbt_attempts)} tries`], ['Path hash size', `${num(p.path_hash_size)} byte`]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v ?? '—' })])),
    raw ? h('div', { class: 'sub' }, h('h4', null, 'Raw packet ', h('button', { class: 'icon-btn sm', type: 'button', 'aria-label': 'Copy', onclick: () => navigator.clipboard?.writeText(raw) }, icon('copy', 14))), h('pre', { class: 'hexdump', text: raw.match(/.{1,32}/g).join('\n') })) : null));
}

// ---------- nodes ----------
views.nodes = (root) => {
  let sort = 'last', q = '';
  const nb = neighbours();
  const withLoc = nb.filter((n) => n.km != null);
  const rep = state.stats?.config?.repeater || {};
  let mapEl = null;
  const scope = h('section', { class: 'card glass scope-card' },
    h('header', { class: 'card-h' }, h('h3', { text: 'Doppler map' }), h('span', { class: 'muted', text: `${withLoc.length} of ${nb.length} neighbours placed · scroll or pinch to zoom, drag to move` })),
    rep.latitude && rep.longitude
      ? (mapEl = dopplerMap({ me: { lat: rep.latitude, lon: rep.longitude }, nodes: nb, radio: state.stats?.config?.radio, onNode: nodeDrawer }))
      : h('div', { class: 'empty big', text: 'Set your repeater location in openHop to see the map.' }),
    h('div', { class: 'legend row' }, legend('good', 'SNR ≥ 0 dB'), legend('warn', '−7 to 0 dB'), legend('bad', 'below −7 dB'), h('div', { class: 'lg' }, h('i', { class: 'halo' }), 'heard directly'), h('div', { class: 'lg' }, h('i', { class: 'diamond' }), 'repeater'),
      prefs.get('tiles') ? null : h('button', { class: 'linkish', type: 'button', onclick: () => go('settings'), text: 'Turn on street map' })));
  const list = h('section', { class: 'card glass' });
  const cols = [['name', 'Name'], ['type', 'Type'], ['snr', 'SNR'], ['rssi', 'RSSI'], ['km', 'Distance'], ['deg', 'Bearing'], ['last', 'Last heard'], ['adverts', 'Adverts']];
  const search = h('input', { class: 'search', placeholder: 'Find a node', 'aria-label': 'Find a node' });
  search.addEventListener('input', () => { q = search.value.toLowerCase(); draw(); });
  function draw() {
    const had = document.activeElement === search;
    const rows = nb.filter((n) => !q || n.name.toLowerCase().includes(q) || n.pk.startsWith(q))
      .sort((a, b) => sort === 'name' || sort === 'type' ? String(a[sort]).localeCompare(String(b[sort])) : (sort === 'km' ? (a.km ?? 1e9) - (b.km ?? 1e9) : (b[sort] ?? -1e9) - (a[sort] ?? -1e9)));
    clear(list).append(h('header', { class: 'card-h' }, h('h3', { text: `Neighbours · ${nb.length}` }), search),
      h('div', { class: 'ntable', role: 'table' },
        h('div', { class: 'nrow head', role: 'row' }, cols.map(([k, l]) => h('button', { type: 'button', class: sort === k ? 'on' : '', onclick: () => { sort = k; draw(); }, text: l }))),
        rows.slice(0, 400).map((n) => { const lq = linkQuality(n.snr); return h('button', { class: 'nrow', type: 'button', role: 'row', onclick: () => nodeDrawer(n) },
          h('span', { class: 'nname' }, h('i', { class: `dot t-${lq.tone}` }), h('b', { text: n.name }), n.zero ? h('span', { class: 'pill c1 sm', text: 'direct' }) : null),
          h('span', { class: 'dim', text: n.type }), h('span', { class: 'mono', text: `${num(n.snr, 1)} dB` }), h('span', { class: 'mono dim', text: `${num(n.rssi)} dBm` }),
          h('span', { class: 'mono', text: dist(n.km) }), h('span', { class: 'mono dim', text: n.deg == null ? '—' : `${Math.round(n.deg)}° ${compass(n.deg)}` }),
          h('span', { class: 'dim', text: ago(n.last) }), h('span', { class: 'mono dim', text: num(n.adverts) })); })));
    if (had) search.focus();
  }
  root.append(h('div', { class: 'nodes-grid' }, scope, list)); draw();
  return () => mapEl?.destroy?.();
};
const legend = (t, l) => h('div', { class: 'lg' }, h('i', { class: `dot t-${t}` }), l);

function nodeDrawer(n) {
  const lq = linkQuality(n.snr);
  const contact = chat.s.contacts.find((c) => c.pk === n.pk);
  drawer(n.name, h('div', null,
    h('div', { class: 'node-hero' }, ring(lq.pct, { label: `${num(n.snr, 1)}`, sub: 'dB SNR', tone: lq.tone, size: 120 }),
      h('div', null, h('div', { class: `verdict t-${lq.tone}` }, h('b', { text: `${lq.label} link` }), h('p', { text: n.snr == null ? 'No signal reading yet.' : n.snr >= 0 ? 'Comfortably above the LoRa decode limit. Messages through this node should be reliable.' : n.snr >= -7 ? 'Workable, but rain, foliage or new noise could make it drop out. A better antenna or height helps.' : 'Near the decode limit. Expect missed packets; this link is fragile.' })))),
    h('dl', { class: 'kv' }, [['Type', n.type], ['Distance', n.km != null ? `${dist(n.km)} ${compass(n.deg)} (${Math.round(n.deg)}°)` : 'No location advertised'], ['RSSI', `${num(n.rssi)} dBm`], ['Heard directly', n.zero ? 'Yes, zero hops' : 'No, via other repeaters'], ['First heard', n.first ? new Date(n.first * 1000).toLocaleString() : '—'], ['Last heard', ago(n.last)], ['Adverts', num(n.adverts)], ['Location', n.lat ? `${n.lat.toFixed(4)}, ${n.lon.toFixed(4)}` : '—'], ['Public key', n.pk]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: k === 'Public key' ? 'mono wrap' : '', text: v })])),
    h('div', { class: 'row gap' },
      contact ? h('button', { class: 'btn primary', type: 'button', onclick: () => { chat.open(chat.key.dm(contact.pk)); closeDrawer(); go('chat'); } }, icon('chat'), 'Message') : null,
      h('button', { class: 'btn', type: 'button', onclick: () => { liveFilter.q = n.pk.slice(0, 2); closeDrawer(); go('live'); } }, icon('live'), 'Show its packets'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => navigator.clipboard?.writeText(n.pk) }, icon('copy'), 'Copy key'))));
}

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
      h('ul', { class: 'checks' }, ['Runs entirely in your browser; adds no service or port to the Pi', 'Loads nothing from the internet (strict content policy)', 'Mesh names and messages are shown as plain text, never as code', 'Companion commands allow-listed: no key export, reboot or radio changes', 'Messages stay in memory for this session only'].map((t) => h('li', { text: t }))))));
  api('/api/companion/').then((list) => {
    clear(comps).append(...(list || []).map((c) => h('div', { class: 'comp' }, h('i', { class: `dot t-${c.is_running ? 'good' : 'bad'}` }), h('div', null, h('b', { text: c.node_name || c.companion_name }), h('small', { text: `${c.companion_name} · ${num(c.contacts_count)} contacts · ${num(c.channels_count)} channels · ${num(c.offline_queue_size)} queued` })))));
  }).catch(() => clear(comps).append(h('div', { class: 'empty', text: 'Companion list unavailable' })));
};

views.settings = (root) => {
  const opt = (k, label, choices) => h('div', { class: 'setting' }, h('span', { text: label }), h('div', { class: 'seg' }, choices.map(([v, l]) => h('button', { type: 'button', class: prefs.get(k) === v ? 'on' : '', text: l, onclick: () => { prefs.set(k, v); applyPrefs(); render(); } }))));
  root.append(h('section', { class: 'card glass narrow' }, h('header', { class: 'card-h' }, h('h3', { text: 'Settings' })),
    opt('units', 'Distance units', [['mi', 'Miles'], ['km', 'Kilometres']]),
    opt('motion', 'Animations', [[true, 'On'], [false, 'Reduced']]),
    opt('tiles', 'Street map on the Doppler map', [[false, 'Off (private)'], [true, 'On']]),
    h('p', { class: 'fine', text: 'The street map loads map pictures from OpenStreetMap. With it off, Scope loads nothing from the internet.' }),
    h('p', { class: 'fine', text: 'Hoptics Scope v0.4.2 · by Bluffs · MIT licence. Settings are saved in this browser only.' })));
};


// ---------- alerts desk (data from the Scope service via openHop's runtime API) ----------
const SEEN_KEY = 'hoptics.scope.seenAlerts';
const alertsState = { snap: null, err: '', seen: new Set((() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '[]'); } catch { return []; } })()) };
const markSeen = (id) => { alertsState.seen.add(id); try { localStorage.setItem(SEEN_KEY, JSON.stringify([...alertsState.seen].slice(-200))); } catch { /* ignore */ } };
async function loadAlerts() {
  try {
    const r = await api(`/api/plugins/runtime?id=hoptics.scope`);
    alertsState.snap = r?.exists ? r.runtime : null; alertsState.err = r?.exists ? '' : 'The Scope service has not reported yet. Make sure Hoptics Scope is started on the Plugins page.';
  } catch (e) { alertsState.err = e.message; }
  return alertsState.snap;
}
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
  const draw = () => {
    const sn = alertsState.snap, cfg = sn?.config || {};
    const rep = state.stats?.config?.repeater || {};
    const f = (k, v, attrs = {}) => h('input', { class: 'search', name: k, value: v ?? '', ...attrs });
    const lat = f('lat', cfg.lat ?? rep.latitude, { inputmode: 'decimal', 'aria-label': 'Latitude' });
    const lon = f('lon', cfg.lon ?? rep.longitude, { inputmode: 'decimal', 'aria-label': 'Longitude' });
    const rad = f('radius', Math.round((cfg.radius_km ?? 150) * 0.621371), { inputmode: 'numeric', 'aria-label': 'Radius in miles' });
    const mag = f('mag', cfg.quake_min_mag ?? 3, { inputmode: 'decimal', 'aria-label': 'Minimum quake magnitude' });
    const chn = f('ch', cfg.channel ?? '#alert', { 'aria-label': 'Alert channel', maxlength: 32 });
    const msg = h('p', { class: 'fine' });
    const save = async () => {
      const n = (el, lo, hi) => { const v = parseFloat(el.value); return isFinite(v) && v >= lo && v <= hi ? v : null; };
      const config = { lat: n(lat, -90, 90), lon: n(lon, -180, 180), radius_km: Math.round((n(rad, 5, 600) ?? 93) / 0.621371), quake_min_mag: n(mag, 1, 9) ?? 3, nws: true, usgs: true, poll_minutes: 5, channel: chn.value.trim().slice(0, 32) || '#alert' };
      if (config.lat == null || config.lon == null) { msg.textContent = 'Enter a valid latitude and longitude.'; return; }
      msg.textContent = 'Saving…';
      try { await saveConfig(config); msg.textContent = 'Saved. The service restarts and checks for alerts within a minute.'; setTimeout(() => loadAlerts().then(draw), 20000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
    };
    const list = sn?.alerts || [];
    clear(body).append(
      h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: `Active alerts · ${list.length}` }),
        h('span', { class: `pill ${sn && !sn.errors?.length ? 'good' : 'warn'}` }, h('i', { class: 'dot' }), sn ? `Service checked ${ago(sn.updated)}` : 'Service not reporting')),
        alertsState.err ? h('div', { class: 'verdict t-warn' }, h('b', { text: 'Service' }), h('p', { text: alertsState.err })) : null,
        (sn?.errors || []).map((e) => h('p', { class: 'fine t-warn', text: e })),
        list.length ? h('div', { class: 'alist' }, list.map((a) => h('div', { class: `acard t-${sevTone(a.severity)}` },
          h('button', { class: 'acard-main', type: 'button', onclick: () => alertDrawer(a) }, h('span', { class: 'tag', text: a.source }), h('b', { text: a.title }), h('small', { text: a.area || '' })),
          h('div', { class: 'row gap' }, sendAlertBtn(a), alertsState.seen.has(a.id) ? h('span', { class: 'muted', text: 'handled' }) : null))))
          : h('div', { class: 'empty big', text: sn ? 'No active weather or earthquake alerts for your area. All clear.' : 'Waiting for the service…' })),
      h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Alert area' })),
        h('div', { class: 'form' }, h('label', null, 'Latitude', lat), h('label', null, 'Longitude', lon), h('label', null, 'Quake radius (mi)', rad), h('label', null, 'Min quake magnitude', mag), h('label', null, 'Send to channel', chn)),
        h('div', { class: 'row gap' }, h('button', { class: 'btn', type: 'button', onclick: () => { lat.value = rep.latitude ?? ''; lon.value = rep.longitude ?? ''; }, text: 'Use repeater location' }), h('button', { class: 'btn primary', type: 'button', onclick: save, text: 'Save' })), msg),
      h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'How it works' }), icon('shield')),
        h('ul', { class: 'checks' }, ['Weather alerts from the National Weather Service for your exact spot', 'Earthquakes from USGS within your radius, last 6 hours', 'Nothing is ever sent on its own: new alerts pop up ready, you press Send', 'Sending uses openHop directly, so your phone app keeps its chat link', 'The service opens no network port; only signed-in openHop users can see its data'].map((t) => h('li', { text: t })))));
  };
  Promise.all([loadAlerts(), loadAlertChannels()]).then(draw);
  const t = setInterval(() => loadAlerts().then(() => { if (!document.querySelector('.drawer.open')) draw(); }), 60000);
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
function applyPrefs() { document.documentElement.classList.toggle('calm', !prefs.get('motion')); }
function go(id) { if (location.hash !== `#/${id}`) location.hash = `#/${id}`; else render(); }
function render() {
  cleanup?.(); cleanup = null; closeDrawer();
  current = (location.hash.match(/^#\/(\w+)/) || [])[1] || 'deck';
  if (!views[current] && current !== 'chat' && current !== 'network') current = 'deck';
  nav.querySelectorAll('.nav-i').forEach((a) => a.classList.toggle('on', a.dataset.id === current));
  titleEl.textContent = NAV.find((n) => n[0] === current)[1];
  clear(main);
  const root = h('div', { class: `view v-${current}` });
  main.append(root);
  cleanup = current === 'chat' ? chatView(root, { drawer }) : current === 'network' ? networkView(root, { drawer, home: () => state.stats?.config?.repeater }) : views[current](root) || null;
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

async function boot() {
  applyPrefs();
  if (!token()) return signedOut();
  const clockEl = h('span', { class: 'mono dim' });
  setInterval(() => { clockEl.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }, 1000);
  document.body.append(h('div', { class: 'bg' }),
    h('div', { class: 'app' },
      h('aside', { class: 'side' }, h('a', { class: 'brand', href: '#/deck' }, reticle(34), h('div', null, h('b', { text: 'Hoptics' }), h('span', { text: 'SCOPE' }))), nav,
        h('div', { class: 'side-f' }, h('a', { class: 'side-link', href: '/', text: '← openHop dashboard' }))),
      h('div', { class: 'col' }, h('header', { class: 'top' }, titleEl, h('div', { class: 'top-r' }, liveDot, clockEl)), main)),
    drawerEl, banner);
  feed.on('status', setLive);
  watchAlerts(); setInterval(watchAlerts, 60000); setLive(feed.state.status);
  try { await loadCore(); } catch (e) { if (e instanceof AuthError) return signedOut(); state.err = e.message; }
  feed.seed(); feed.connect(); startSessionRefresh();
  setInterval(() => loadCore().then(() => { if (current === 'deck' && !document.querySelector('.drawer.open') && document.visibilityState === 'visible') render(); }).catch(() => {}), 30000);
  addEventListener('hashchange', render);
  render();
}
boot();
