// Hoptics Reach — the replay map: one packet spreading from repeater to repeater as LoRa chirps, on a map you can zoom.
import { h, prefs } from './core.js';
import { placed } from './reachlib.js';

const TILE = 256;
const wx = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const wy = (lat, z) => { const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z; };

// f = follow(...) from reachlib; ref = { lat, lon, name } the rings are drawn around; onStep(time, depth) as it plays.
export function replayMap({ f, ref, onStep, onPick }) {
  const wrap = h('div', { class: 'rp' }), tiles = h('div', { class: 'dmap-tiles' });
  const cv = h('canvas', { class: 'rp-cv', role: 'img', 'aria-label': `Map of the packet: ${f.hops.length} repeaters, ${f.observers.length} observers` });
  const useTiles = prefs.get('tiles') === true;
  const btn = (t, l, fn) => h('button', { class: 'dmap-btn', type: 'button', 'aria-label': l, onclick: fn, text: t });
  wrap.append(tiles, cv, h('div', { class: 'dmap-ctl' }, btn('+', 'Zoom in', () => zoom(1)), btn('−', 'Zoom out', () => zoom(-1)), btn('FIT', 'Fit the whole trip', () => { fit(); draw(); })));
  wrap.append(useTiles ? h('div', { class: 'dmap-attr', text: '© OpenStreetMap contributors' }) : '');
  if (!useTiles) wrap.classList.add('grid');
  const g = cv.getContext('2d');
  const last = Math.max(1, f.depth, ...f.observers.map((o) => (o.via || o.path).length + 1));
  let W = 0, H = 0, z = 9, cx = 0, cy = 0, time = 0, play = false, prev = 0, raf = 0, sel = null, ready = false;
  const css = getComputedStyle(document.documentElement), col = (v, d) => css.getPropertyValue(v).trim() || d;
  // chirps take your accent colour; observers and the picked route always stand apart from it
  const acc = prefs.get('accent'), C1 = col('--c1', '#5fe1ff'), C2 = acc === 'mint' ? '#8fd0ff' : '#3cf5c4', HOT = acc === 'amber' ? '#c3b5ff' : '#ffb84d';
  const P = (p) => [wx(p.lon, z) - cx + W / 2, wy(p.lat, z) - cy + H / 2];
  const spots = [...f.hops, ...f.observers, ...(placed(ref) ? [ref] : [])].filter(placed);
  // the point a line to this repeater starts or ends at: its own place, or the nearest known place before it
  const at = (n) => { for (let x = n, i = 0; x && i < 64; x = x.up, i++) if (placed(x)) return x; return placed(ref) ? ref : null; };

  function fit() {
    if (!spots.length) return;
    const la = spots.map((p) => p.lat), lo = spots.map((p) => p.lon), a = [Math.min(...la), Math.max(...la)], b = [Math.min(...lo), Math.max(...lo)];
    const left = innerWidth > 760 ? Math.min(190, W * 0.28) : 0;      // keep clear of the numbers
    for (z = 14; z > 2; z -= 0.25) if (wx(b[1], z) - wx(b[0], z) < W - left - 90 && wy(a[0], z) - wy(a[1], z) < H - 90) break;
    cx = (wx(b[0], z) + wx(b[1], z)) / 2 - left / 2; cy = (wy(a[0], z) + wy(a[1], z)) / 2;
  }
  const seen = new Map();
  function drawTiles() {
    const zi = Math.max(1, Math.round(z)), sc = 2 ** (z - zi), keep = new Set(), T = TILE * sc;
    for (let x = Math.floor((cx - W / 2) / T); x <= Math.floor((cx + W / 2) / T); x++) for (let y = Math.floor((cy - H / 2) / T); y <= Math.floor((cy + H / 2) / T); y++) {
      if (y < 0 || y >= 2 ** zi) continue;
      const k = `${zi}/${((x % 2 ** zi) + 2 ** zi) % 2 ** zi}/${y}`, id = `${k}|${x}`; keep.add(id);
      let im = seen.get(id);
      if (!im) { im = h('img', { alt: '', draggable: 'false', referrerpolicy: 'strict-origin-when-cross-origin', src: `https://tile.openstreetmap.org/${k}.png` }); seen.set(id, im); tiles.append(im); }
      Object.assign(im.style, { left: `${x * T - cx + W / 2}px`, top: `${y * T - cy + H / 2}px`, width: `${T + 0.5}px`, height: `${T + 0.5}px` });
    }
    for (const [k, im] of seen) if (!keep.has(k)) { im.remove(); seen.delete(k); }
  }
  function chirp(a, b, k, c) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 4) return;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L, R = Math.min(46, L), s = k * (L + R) - R; let on = false;
    g.beginPath();
    for (let i = 0; i <= 60; i++) { const u = i / 60, x = s + u * R; if (x < 0 || x > L) continue; const y = Math.sin(u * u * 34) * 5 * Math.sin(Math.PI * u), X = a[0] + ux * x - uy * y, Y = a[1] + uy * x + ux * y; on ? g.lineTo(X, Y) : g.moveTo(X, Y); on = true; }
    g.strokeStyle = c; g.lineWidth = 6; g.globalAlpha = 0.2; g.stroke(); g.lineWidth = 1.8; g.globalAlpha = 1; g.stroke();
  }
  const perKm = () => { const y0 = wy(ref.lat, z), y1 = wy(ref.lat + 0.1, z); return (y0 - y1) / 11.12; };
  function draw() {
    if (!W) return;
    if (useTiles) drawTiles();
    g.clearRect(0, 0, W, H); g.font = '12px system-ui'; g.setLineDash([]);
    if (placed(ref)) {
      const m = P(ref), km = prefs.get('units') === 'km', unit = km ? 1 : 1.609344, k = perKm() * unit;
      const step = [1, 2, 5, 10, 25, 50, 100, 200, 500].find((s) => s * k > 70) || 1000;
      for (let i = 1; i <= 6; i++) { const r = i * step * k; if (r > Math.hypot(W, H)) break; g.beginPath(); g.arc(m[0], m[1], r, 0, 7); g.strokeStyle = 'rgba(95,225,255,.13)'; g.lineWidth = 1; g.stroke(); g.fillStyle = '#8b9bb0'; g.fillText(`${i * step} ${km ? 'km' : 'mi'}`, m[0] + 5, m[1] + r - 5); }
    }
    const hot = sel ? sel.via || sel.path : null, onHot = (n) => hot?.includes(n.code);
    for (const n of f.hops) {
      const k = time - n.d + 1; if (k <= 0) continue;
      const A = n.up ? at(n.up) : placed(f.origin) ? f.origin : null, B = at(n); if (!A || !B || A === B) continue;
      const a = P(A), b = P(B);
      if (k < 1) { chirp(a, b, k, C1); continue; }
      g.beginPath(); g.moveTo(...a); g.lineTo(...b); g.setLineDash(n.guess || !placed(n) ? [3, 4] : []);
      g.strokeStyle = C1; g.globalAlpha = hot ? 0.14 : 0.4; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1; g.setLineDash([]);
    }
    if (hot) {                                    // the route really reported for the picked observer
      const pts = hot.map((c, i) => [f.by.get(c), i + 1]).filter(([n, d]) => n && placed(n) && time >= d);
      g.beginPath(); pts.forEach(([n], i) => (i ? g.lineTo(...P(n)) : g.moveTo(...P(n))));
      if (placed(sel) && time >= hot.length + 1) { pts.length ? g.lineTo(...P(sel)) : 0; }
      g.strokeStyle = HOT; g.lineWidth = 2.6; g.stroke();
    }
    for (const n of f.hops) {
      if (!placed(n) || time < n.d) continue;
      const [x, y] = P(n), a = time - n.d; g.beginPath(); g.arc(x, y, 3, 0, 7); g.fillStyle = onHot(n) ? HOT : C1; g.fill();
      if (a < 0.8 && play) { g.beginPath(); g.arc(x, y, 3 + a * 22, 0, 7); g.globalAlpha = 0.8 - a; g.strokeStyle = C1; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1; }
    }
    for (const o of f.observers) {
      if (!placed(o) || time < o.path.length + 1) continue;
      const [x, y] = P(o), s = o === sel ? 6.5 : 4; g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillStyle = o === sel ? HOT : C2; g.fillRect(-s, -s, 2 * s, 2 * s); g.restore();
    }
    if (placed(ref)) { const [x, y] = P(ref); g.beginPath(); g.arc(x, y, 5, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(x, y, 11, 0, 7); g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.stroke(); }
    onStep?.(time, last, play);
  }
  function tick(now) {
    raf = 0; if (!play || !wrap.isConnected) return;
    time = Math.min(last, time + Math.min(0.05, (now - prev) / 1000) * Math.max(1.1, last / 14)); prev = now;
    if (time >= last) play = false;
    draw(); if (play) raf = requestAnimationFrame(tick);
  }
  function zoom(d, px = W / 2, py = H / 2) { const nz = Math.max(2, Math.min(16, z + d)), k = 2 ** (nz - z); cx = (cx - W / 2 + px) * k - px + W / 2; cy = (cy - H / 2 + py) * k - py + H / 2; z = nz; draw(); }
  cv.addEventListener('wheel', (e) => { e.preventDefault(); const r = cv.getBoundingClientRect(); zoom(e.deltaY < 0 ? 0.5 : -0.5, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  const pts = new Map(); let pinch = 0, moved = 0;
  cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; });
  cv.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
    if (pts.size === 1) { cx -= dx; cy -= dy; draw(); return; }
    const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]), r = cv.getBoundingClientRect();
    if (pinch && d) zoom(Math.log2(d / pinch), (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
    pinch = d;
  });
  const up = (e) => {
    if (e.type === 'pointerup' && pts.size === 1 && moved < 6 && onPick) {
      const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const near = f.observers.filter((o) => placed(o) && time >= o.path.length + 1).map((o) => { const q = P(o); return [Math.hypot(q[0] - x, q[1] - y), o]; }).sort((a, b) => a[0] - b[0])[0];
      if (near && near[0] < 18) onPick(near[1]);
    }
    pts.delete(e.pointerId); if (pts.size < 2) pinch = 0;
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  const ro = new ResizeObserver(() => {
    const r = wrap.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); W = r.width; H = r.height; if (!W) return;
    cv.width = W * d; cv.height = H * d; g.setTransform(d, 0, 0, d, 0, 0); if (!ready) { fit(); ready = true; } draw();
  });
  ro.observe(wrap);
  const still = () => prefs.get('motion') === false || matchMedia('(prefers-reduced-motion: reduce)').matches;
  Object.assign(wrap, {
    play(on = !play) { if (on && time >= last) time = 0; if (on && still()) { time = last; on = false; } play = on; prev = performance.now(); cancelAnimationFrame(raf); draw(); if (play) raf = requestAnimationFrame(tick); },
    seek(k) { play = false; time = k * last; draw(); },
    pick(o) { sel = o; draw(); },
    destroy() { play = false; cancelAnimationFrame(raf); ro.disconnect(); },
  });
  return wrap;
}
