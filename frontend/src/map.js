// Hoptics Scope — Doppler map: zoom/pan map, sweep, and live LoRa-chirp packets on their real paths.
import { h, clear, prefs, feed, service, self, linkQuality, hops as hopList, geo, place } from './core.js';
import { choose } from './reachlib.js';
import { mtSf } from './mt.js';

const TILE = 256;
const TILE_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const wx = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const wy = (lat, z) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z; };
const MAX_ACTIVE = 12, MAX_NET = 40;   // chirps in flight at once: your repeater's packets, and other observers'

// LoRa up-chirp ribbon along +x, `n` chirps over `len` px.
function chirpD(len, amp, n = 3, steps = 90) {
  let d = '';
  for (let i = 0; i <= steps; i++) {
    const x = (len * i) / steps, f = ((x / len) * n) % 1;
    d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${(amp * Math.sin(2 * Math.PI * (2 * f + 6 * f * f))).toFixed(1)}`;
  }
  return d;
}

export function dopplerMap({ me, nodes, radio, onNode }) {
  const wrap = h('div', { class: 'dmap' });
  const tiles = h('div', { class: 'dmap-tiles' });
  const sweep = h('div', { class: 'dmap-sweep', 'aria-hidden': 'true', style: { animationDelay: `${-(Date.now() % 6000) / 1000}s` } });
  const svg = h('svg', { class: 'dmap-svg', role: 'img', 'aria-label': 'Map of nodes and live packets' });
  const gNodes = h('g'), gFx = h('g');
  svg.append(gNodes, gFx);
  const attrib = h('div', { class: 'dmap-attr', text: '© OpenStreetMap contributors' });
  const btn = (label, aria, fn) => h('button', { class: 'dmap-btn', type: 'button', 'aria-label': aria, onclick: fn, text: label });
  const ctl = h('div', { class: 'dmap-ctl' }, btn('+', 'Zoom in', () => zoomAt(1, null)), btn('−', 'Zoom out', () => zoomAt(-1, null)), btn('FIT', 'Fit all nodes', fit));
  const chip = h('div', { class: 'dmap-chip' });
  wrap.append(tiles, sweep, svg, ctl, chip);
  const useTiles = prefs.get('tiles') === true;
  if (useTiles) wrap.append(attrib); else wrap.classList.add('grid');

  const okCoord = (n) => typeof n.lat === 'number' && typeof n.lon === 'number' && !!place(n.lat, n.lon);
  const located = nodes.filter(okCoord);
  // fit to nodes within 400 km so one bad advert can't zoom the map out to the whole planet
  const near = located.filter((n) => geo(me.lat, me.lon, n.lat, n.lon).km < 400);
  let z = 11, cx = wx(me.lon, z), cy = wy(me.lat, z), W = 800, H = 600;
  const P = (lat, lon) => [wx(lon, z) - cx + W / 2, wy(lat, z) - cy + H / 2];

  // chirp shape from the radio's real settings
  const sf = radio?.spreading_factor || 9, bw = radio?.bandwidth || 62500, cr = radio?.coding_rate || 5;
  const ribbonLen = Math.min(140, 22 * 2 ** ((sf - 6) / 2));     // longer for higher SF
  const amp = 4 + Math.min(6, bw / 50000);                       // wider sweep for wider BW
  chip.append(`SF${sf} · ${bw / 1000} kHz · CR 4/${cr}`); chip.title = 'Your radio settings, which shape the chirps';

  const fading = new Set();                          // trails still fading out
  function draw() {
    for (const el of fading) el.remove(); fading.clear();   // a moved map would leave old trails in the wrong place
    const r = wrap.getBoundingClientRect(); W = r.width || 800; H = r.height || 600;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    if (useTiles) drawTiles();
    clear(gNodes);
    const [mx, my] = P(me.lat, me.lon);
    sweep.style.left = `${mx}px`; sweep.style.top = `${my}px`;
    for (const n of located) {
      const [x, y] = P(n.lat, n.lon);
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      const lq = linkQuality(n.snr, n.mt ? mtSf() : undefined), s = lq.tone === 'mute' && !n.zero && !n.mt && z < 11 ? 0.6 : 1;   // nodes with no signal reading stay small until you zoom in
      gNodes.append(h('g', { class: `dm-node t-${lq.tone}${s < 1 ? ' far' : ''}`, tabindex: 0, onclick: () => onNode(n), onkeydown: (e) => { if (e.key === 'Enter') onNode(n); } },
        n.zero ? h('circle', { cx: x, cy: y, r: 10, class: 'dm-halo' }) : null,
        n.mt ? h('polygon', { points: `${x},${y - 6} ${x + 5.5},${y + 4} ${x - 5.5},${y + 4}`, class: 'dm-dot dm-mt' })
          : n.repeater ? h('rect', { x: x - 5 * s, y: y - 5 * s, width: 10 * s, height: 10 * s, rx: 2.5 * s, class: 'dm-dot', transform: `rotate(45 ${x} ${y})` }) : h('circle', { cx: x, cy: y, r: 4 * s, class: 'dm-dot' }),
        z >= 12 ? h('text', { x: x + 9, y: y + 4, class: 'dm-lab', text: n.name }) : null,
        h('title', { text: `${n.name} · ${n.snr ?? '?'} dB` })));
    }
    gNodes.append(h('circle', { cx: mx, cy: my, r: 6, class: 'dm-me' }), h('circle', { cx: mx, cy: my, r: 13, class: 'dm-me-ring' }));
  }
  const tileCache = new Map();
  function drawTiles() {
    const zi = Math.round(z), sc = 2 ** (z - zi);
    const x0 = Math.floor((cx - W / 2) / sc / TILE), x1 = Math.floor((cx + W / 2) / sc / TILE);
    const y0 = Math.floor((cy - H / 2) / sc / TILE), y1 = Math.floor((cy + H / 2) / sc / TILE);
    const keep = new Set();
    for (let tx = x0; tx <= x1; tx++) for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= 2 ** zi) continue;
      const k = `${zi}/${tx}/${ty}`; keep.add(k);
      let img = tileCache.get(k);
      if (!img) { img = h('img', { alt: '', draggable: 'false', referrerpolicy: 'strict-origin-when-cross-origin', src: TILE_URL(zi, ((tx % 2 ** zi) + 2 ** zi) % 2 ** zi, ty) }); tileCache.set(k, img); }
      Object.assign(img.style, { left: `${tx * TILE * sc - cx + W / 2}px`, top: `${ty * TILE * sc - cy + H / 2}px`, width: `${TILE * sc + 0.5}px`, height: `${TILE * sc + 0.5}px` });
      if (!img.parentNode) tiles.append(img);
    }
    for (const [k, img] of tileCache) if (!keep.has(k)) { img.remove(); if (tileCache.size > 200) tileCache.delete(k); }
  }
  function setZoom(nz, ax, ay) {
    nz = Math.max(3, Math.min(17, nz));
    const f = 2 ** (nz - z);
    const px = ax ?? W / 2, py = ay ?? H / 2;
    cx = (cx - W / 2 + px) * f - px + W / 2; cy = (cy - H / 2 + py) * f - py + H / 2; z = nz; draw();
  }
  function zoomAt(d, ev) { const r = wrap.getBoundingClientRect(); setZoom(z + d, ev ? ev.clientX - r.left : null, ev ? ev.clientY - r.top : null); }
  function fit() {
    const pts = [[me.lat, me.lon], ...near.map((n) => [n.lat, n.lon])];
    const lats = pts.map((p) => p[0]), lons = pts.map((p) => p[1]);
    const mid = [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lons) + Math.max(...lons)) / 2];
    let nz = 15;
    while (nz > 3 && (wx(Math.max(...lons), nz) - wx(Math.min(...lons), nz) > W * 0.9 || wy(Math.min(...lats), nz) - wy(Math.max(...lats), nz) > H * 0.9)) nz -= 0.25;
    z = nz; cx = wx(mid[1], z); cy = wy(mid[0], z); draw();
  }

  // pan / pinch / wheel
  const pts = new Map(); let pinch0 = 0;
  wrap.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 0.5 : -0.5, e); }, { passive: false });
  wrap.addEventListener('pointerdown', (e) => { if (e.target.closest('.dmap-ctl, .dm-node')) return; wrap.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); });
  wrap.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 1) { cx -= e.clientX - prev[0]; cy -= e.clientY - prev[1]; draw(); }
    else if (pts.size === 2) {
      const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch0) { const r = wrap.getBoundingClientRect(); setZoom(z + Math.log2(d / pinch0), (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top); }
      pinch0 = d;
    }
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch0 = 0; };
  wrap.addEventListener('pointerup', up); wrap.addEventListener('pointercancel', up);

  // ---------- live packets ----------
  let guessed = false;
  const byPrefix = (hex) => {
    if (!hex) return null;
    const p = String(hex).toLowerCase();
    const c = located.filter((n) => !n.mt && n.pk.startsWith(p));
    if (!c.length) return null;
    if (c.length > 1) guessed = true;
    return c.sort((a, b) => (b.repeater - a.repeater) || ((a.km ?? 1e9) - (b.km ?? 1e9)))[0];
  };
  const active = [], wave = chirpD(ribbonLen, amp);
  let netN = 0;
  const motion = () => prefs.get('motion') !== false;
  function onPacket(p) {
    if (!motion() || active.length - netN >= MAX_ACTIVE) return;
    const tone = linkQuality(p.snr).tone;
    if (p.type !== 4 && (p.type === 9 || p.route === 2 || p.route === 3)) { if (!p.transmitted || p.rssi) ring(me.lat, me.lon, tone); return; }   // its path is the route still ahead (or a trace's readings), so there is no trip to draw
    guessed = false;
    const codes = hopList(p.original_path, p.path_hash_size), mi = self.key ? codes.findIndex((c) => self.key.startsWith(c.toUpperCase())) : -1;
    if (mi >= 0 && !p.transmitted && feed.state.packets.some((x) => x.transmitted && x.packet_hash === p.packet_hash)) {                 // our own packet coming back: show who picked it up from us
      const n = byPrefix(codes[mi + 1]);
      if (n) active.push({ chain: [[me.lat, me.lon], [n.lat, n.lon]], t0: performance.now(), segMs: 1400, tone: 'sent', el: null, seg: -1, guess: guessed });
      return;
    }
    const hops = codes.map(byPrefix).filter(Boolean);
    const src = byPrefix(p.src_hash);
    if (p.type === 4) { const at = src || hops[0]; if (at) ring(at.lat, at.lon, 'advert'); if (!hops.length) return; }
    const chain = [...(src && !hops.includes(src) ? [src] : []), ...hops].map((n) => [n.lat, n.lon]);
    if (!chain.length) { ring(me.lat, me.lon, tone); return; }
    chain.push([me.lat, me.lon]);
    const segMs = Math.max(700, Math.min(2600, (p.airtime_ms || 400) * 2));
    active.push({ chain, t0: performance.now(), segMs, tone, el: null, seg: -1, guess: guessed, faded: !p.transmitted && (p.is_duplicate || p.drop_reason) });
  }
  // Packets other observers report: each new step of a packet's route flies from the repeater before it.
  const drawn = new Map();                           // packet -> steps already shown
  function onNet(sn) {
    const live = sn?.network?.live, all = (prefs.get('netOnMap') ?? 'all') === 'all';
    if (!Array.isArray(live) || prefs.get('netOnMap') === false) return;
    const places = sn.reach?.places || {}, now = performance.now();
    for (const r of live) {
      if (!Array.isArray(r.tree) || (!all && !r.near)) continue;
      const from = drawn.get(r.hash) || 0;
      if (r.tree.length <= from) continue;
      drawn.delete(r.hash); drawn.set(r.hash, r.tree.length); if (drawn.size > 200) drawn.delete(drawn.keys().next().value);
      if (!motion() || document.hidden) continue;
      const pos = [], depth = [], start = now + Math.random() * 3500; let base = -1;
      r.tree.forEach(([code, up], i) => {
        const from1 = Number.isInteger(up) && up >= 0 && up < i;
        const prev = from1 ? pos[up] : null, c = String(code), pl = places[c];
        depth[i] = from1 ? depth[up] + 1 : 0;
        const list = pl && Array.isArray(pl.c) ? pl.c.map(([name, lat, lon]) => ({ name, lat, lon })) : located.filter((n) => !n.mt && n.repeater && n.pk.toLowerCase().startsWith(c.toLowerCase()));
        const n = self.key.startsWith(c.toUpperCase()) && self.key ? { ...me, guess: false } : choose(list, pl ? pl.sure : c.length > 2, prev);
        pos[i] = okCoord(n) ? n : prev;
        if (i < from || pos[i] === prev || netN >= MAX_NET) return;
        if (base < 0) base = depth[i];
        if (!prev) { const p = pos[i]; setTimeout(() => { if (wrap.isConnected) ring(p.lat, p.lon, 'net'); }, start - now); return; }   // where it was first picked up
        active.push({ chain: [[prev.lat, prev.lon], [n.lat, n.lon]], t0: start + Math.max(0, depth[i] - base) * 900, segMs: 900, tone: 'net', net: true, el: null, seg: -1, guess: n.guess }); netN += 1;
      });
    }
  }
  function ring(lat, lon, tone) {
    const [x, y] = P(lat, lon);
    const c = h('circle', { cx: x, cy: y, r: 8, class: `dm-ring t-${tone}` });
    gFx.append(c); setTimeout(() => c.remove(), 2600);
  }
  let raf = 0;
  function tick(now) {
    for (let i = active.length - 1; i >= 0; i--) {
      const a = active[i], k = (now - a.t0) / a.segMs, seg = Math.floor(k);
      if (k < 0) continue;
      if (seg >= a.chain.length - 1) { if (a.el && (a.net || a.tone === 'sent')) { const el = a.el; el.classList.add('left'); fading.add(el); setTimeout(() => { el.remove(); fading.delete(el); }, 7000); } else a.el?.remove(); active.splice(i, 1); if (a.net) netN -= 1; const end = a.chain.at(-1); if (!a.faded) ring(end[0], end[1], a.tone); continue; }
      if (seg !== a.seg && seg > 0) { const hop = a.chain[seg]; ring(hop[0], hop[1], a.tone); }
      a.seg = seg;
      const [x1, y1] = P(...a.chain[seg]), [x2, y2] = P(...a.chain[seg + 1]);
      const L = Math.hypot(x2 - x1, y2 - y1), ang = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
      const head = (k - seg) * (L + ribbonLen) - ribbonLen;
      if (!a.el) {
        a.el = h('g', { class: `dm-pkt t-${a.tone}${a.faded ? ' faded' : ''}${a.guess ? ' guess' : ''}` }, h('path', { class: 'dm-glow', d: wave }), h('path', { class: 'dm-wave', d: wave }), h('line', { class: 'dm-trail' }));
        gFx.append(a.el);
      }
      a.el.firstChild.setAttribute('transform', `translate(${x1} ${y1}) rotate(${ang}) translate(${head} 0)`);
      a.el.children[1].setAttribute('transform', `translate(${x1} ${y1}) rotate(${ang}) translate(${head} 0)`);
      const tr = a.el.children[2];
      tr.setAttribute('x1', x1); tr.setAttribute('y1', y1); tr.setAttribute('x2', x2); tr.setAttribute('y2', y2);
    }
    raf = requestAnimationFrame(tick);
  }
  const un1 = feed.on('packet', onPacket), un2 = service.on('change', onNet), un3 = prefs.get('netOnMap') === false ? () => {} : service.quick(true), unsub = () => { un1(); un2(); un3(); };
  const ro = new ResizeObserver(() => draw());
  requestAnimationFrame(() => { ro.observe(wrap); fit(); raf = requestAnimationFrame(tick); });
  wrap.destroy = () => { unsub(); ro.disconnect(); cancelAnimationFrame(raf); };
  return wrap;
}
