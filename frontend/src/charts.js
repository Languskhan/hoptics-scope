// Hoptics Scope — hand-made SVG charts (no external libs, no inline styles).
import { h, num, dist, prefs, linkQuality } from './core.js';

let gid = 0;
const nid = (p) => `${p}${++gid}`;

function extent(vals, pad = 0.08) {
  const v = vals.filter((x) => x != null && isFinite(x));
  if (!v.length) return [0, 1];
  let lo = Math.min(...v), hi = Math.max(...v);
  if (lo === hi) { lo -= 1; hi += 1; }
  const p = (hi - lo) * pad;
  return [lo - p, hi + p];
}

// Small trend line for tiles.
export function spark(values, { color = 'var(--c1)', w = 120, h: hh = 34 } = {}) {
  const v = values.filter((x) => x != null && isFinite(x));
  const id = nid('sp');
  if (v.length < 2) return h('svg', { class: 'spark', viewBox: `0 0 ${w} ${hh}`, preserveAspectRatio: 'none' });
  const [lo, hi] = extent(v, 0.15);
  const X = (i) => (i / (v.length - 1)) * w, Y = (x) => hh - ((x - lo) / (hi - lo)) * hh;
  const line = v.map((x, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(x).toFixed(1)}`).join('');
  return h('svg', { class: 'spark', viewBox: `0 0 ${w} ${hh}`, preserveAspectRatio: 'none' },
    h('defs', null, h('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, h('stop', { offset: 0, 'stop-color': color, 'stop-opacity': 0.35 }), h('stop', { offset: 1, 'stop-color': color, 'stop-opacity': 0 }))),
    h('path', { d: `${line}L${w} ${hh}L0 ${hh}Z`, fill: `url(#${id})` }),
    h('path', { d: line, fill: 'none', stroke: color, 'stroke-width': 1.6, 'vector-effect': 'non-scaling-stroke' }));
}

// Full time chart with hover crosshair. series: [{name, color, points:[[t,v]...]}]
// stack: series add up; each area sits on the one before it and the tooltip shows a total.
export function timeChart(series, { height = 220, unit = '', band = null, fmt = (v) => num(v, 1), stack = false } = {}) {
  // a reading that isn't a number is a gap, and one without a usable time is left out
  series = series.map((s) => ({ ...s, points: s.points.filter(([t]) => typeof t === 'number' && t > 0 && t < 8e12).map(([t, v]) => [t, typeof v === 'number' && isFinite(v) ? v : null]) }));
  if (stack) {
    const acc = new Map();
    series = series.map((s) => ({ ...s, points: s.points.map(([t, v]) => { if (v == null) return [t, null, null, null]; const b = acc.get(t) || 0, top = b + (isFinite(v) && v > 0 ? v : 0); acc.set(t, top); return [t, top, b, v]; }) }));
  }
  const W = 800, H = height, L = 46, R = 12, T = 14, B = 26;
  const all = series.flatMap((s) => s.points.map((p) => p[1]));
  const ts = series.flatMap((s) => s.points.map((p) => p[0]));
  const wrap = h('div', { class: 'chart' });
  if (!ts.length) { wrap.append(h('div', { class: 'empty', text: 'No data in this window yet' })); return wrap; }
  let [lo, hi] = extent(band ? [...all, band[0], band[1]] : all);
  if (stack) lo = 0;
  const t0 = Math.min(...ts), t1 = Math.max(...ts) || t0 + 1;
  const X = (t) => L + ((t - t0) / (t1 - t0 || 1)) * (W - L - R);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'tchart', role: 'img' });
  const defs = h('defs');
  svg.append(defs);
  for (let i = 0; i <= 4; i++) {
    const v = lo + ((hi - lo) * i) / 4, y = Y(v);
    svg.append(h('line', { x1: L, x2: W - R, y1: y, y2: y, class: 'grid' }), h('text', { x: L - 8, y: y + 4, class: 'axis', 'text-anchor': 'end', text: fmt(v) }));
  }
  for (let i = 0; i <= 4; i++) {
    const t = t0 + ((t1 - t0) * i) / 4;
    svg.append(h('text', { x: X(t), y: H - 6, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle', text: t1 - t0 > 129600 ? new Date(t * 1000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) : new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: prefs.get('clock24') ? false : undefined }) }));
  }
  if (band) svg.append(h('rect', { x: L, width: W - L - R, y: Y(band[1]), height: Math.max(1, Y(band[0]) - Y(band[1])), class: 'band' }));
  for (const s of series) {
    const pts = s.points.filter((p) => p[1] != null && isFinite(p[1]));
    if (!pts.length) continue;
    const id = nid('tg');
    defs.append(h('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, h('stop', { offset: 0, 'stop-color': s.color, 'stop-opacity': s.fill === false ? 0 : 0.28 }), h('stop', { offset: 1, 'stop-color': s.color, 'stop-opacity': 0 })));
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('');
    if (stack) svg.append(h('path', { d: `${d}${pts.slice().reverse().map((p) => `L${X(p[0]).toFixed(1)} ${Y(p[2]).toFixed(1)}`).join('')}Z`, fill: s.color, 'fill-opacity': 0.22 }));
    else if (s.fill !== false) svg.append(h('path', { d: `${d}L${X(pts.at(-1)[0])} ${H - B}L${X(pts[0][0])} ${H - B}Z`, fill: `url(#${id})` }));
    svg.append(h('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', class: 'line' }));
  }
  // hover
  const cross = h('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' });
  const dots = series.map((s) => h('circle', { r: 4, fill: s.color, class: 'hdot', visibility: 'hidden' }));
  svg.append(cross, ...dots);
  const tip = h('div', { class: 'tip', hidden: true });
  wrap.append(svg, tip);
  svg.addEventListener('pointermove', (ev) => {
    const r = svg.getBoundingClientRect();
    const t = t0 + (((ev.clientX - r.left) / r.width) * W - L) / (W - L - R) * (t1 - t0);
    clear(tip);
    tip.append(h('div', { class: 'tip-t', text: new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }));
    let shown = false;
    series.forEach((s, i) => {
      let best = null;
      for (const p of s.points) if (p[1] != null && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
      if (!best) return;
      shown = true;
      dots[i].setAttribute('cx', X(best[0])); dots[i].setAttribute('cy', Y(best[1])); dots[i].setAttribute('visibility', 'visible');
      cross.setAttribute('x1', X(best[0])); cross.setAttribute('x2', X(best[0]));
      tip.append(h('div', { class: 'tip-r' }, h('i', { class: 'sw', style: { background: s.color } }), h('span', { text: s.name }), h('b', { text: `${fmt(stack ? best[3] : best[1])}${unit}` })));
      if (stack && i === series.length - 1) tip.append(h('div', { class: 'tip-r tip-tot' }, h('span', { text: 'Total' }), h('b', { text: `${fmt(best[1])}${unit}` })));
    });
    cross.setAttribute('visibility', shown ? 'visible' : 'hidden');
    tip.hidden = !shown;
    const px = ev.clientX - r.left;
    tip.style.left = `${Math.min(r.width - 180, Math.max(0, px + 14))}px`;
  });
  svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); });
  return wrap;
}
function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

// Horizontal bars; items: [{label, value, tone, onClick}]
export function bars(items, { fmt = (v) => num(v) } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value || 0));
  return h('div', { class: 'bars' }, items.map((it) =>
    h(it.onClick ? 'button' : 'div', { class: `bar-row${it.onClick ? ' clickable' : ''}`, onclick: it.onClick, type: it.onClick ? 'button' : null },
      h('span', { class: 'bar-l', text: it.label }),
      h('span', { class: 'bar-track' }, h('span', { class: `bar-fill t-${it.tone || 'c1'}`, style: { width: `${((it.value || 0) / max) * 100}%` } })),
      h('span', { class: 'bar-v', text: fmt(it.value) }))));
}

// Ring gauge 0..1
export function ring(pct, { label = '', sub = '', tone = 'c1', size = 112 } = {}) {
  const r = 44, c = 2 * Math.PI * r, p = Math.max(0, Math.min(1, pct || 0));
  return h('div', { class: 'ring', style: { width: `${size}px` } },
    h('svg', { viewBox: '0 0 100 100' },
      h('circle', { cx: 50, cy: 50, r, class: 'ring-bg' }),
      h('circle', { cx: 50, cy: 50, r, class: `ring-fg t-${tone}`, 'stroke-dasharray': `${(c * p).toFixed(1)} ${c.toFixed(1)}`, transform: 'rotate(-90 50 50)' })),
    h('div', { class: 'ring-c' }, h('b', { text: label }), h('small', { text: sub })));
}

// Radar scope: nodes [{deg, km, snr, name, zero, onClick}] around center.
export function radar(nodes, { size = 420, maxKm, sweep = true } = {}) {
  const C = size / 2, Rr = C - 18;
  const far = maxKm || Math.max(5, ...nodes.map((n) => n.km || 0));
  const scale = (km) => Math.sqrt(Math.min(1, km / far)) * Rr;   // sqrt spreads close nodes
  const svg = h('svg', { viewBox: `0 0 ${size} ${size}`, class: 'radar', role: 'img', 'aria-label': 'Node scope' });
  const id = nid('rd');
  svg.append(h('defs', null,
    h('radialGradient', { id: `${id}bg` }, h('stop', { offset: 0, 'stop-color': '#0f2a35', 'stop-opacity': 0.9 }), h('stop', { offset: 1, 'stop-color': '#05080d', 'stop-opacity': 0.2 })),
    h('linearGradient', { id: `${id}sw`, x1: 0, y1: 0, x2: 1, y2: 0 }, h('stop', { offset: 0, 'stop-color': '#3cf5c4', 'stop-opacity': 0 }), h('stop', { offset: 1, 'stop-color': '#3cf5c4', 'stop-opacity': 0.35 }))));
  svg.append(h('circle', { cx: C, cy: C, r: Rr, fill: `url(#${id}bg)`, class: 'rd-edge' }));
  [0.25, 0.5, 0.75, 1].forEach((f) => {
    const km = far * f * f;
    svg.append(h('circle', { cx: C, cy: C, r: Rr * f, class: 'rd-ring' }));
    svg.append(h('text', { x: C + 4, y: C - Rr * f + 12, class: 'rd-lab', text: dist(km) }));
  });
  for (let a = 0; a < 360; a += 30) {
    const rad = (a - 90) * Math.PI / 180;
    svg.append(h('line', { x1: C, y1: C, x2: C + Math.cos(rad) * Rr, y2: C + Math.sin(rad) * Rr, class: 'rd-spoke' }));
  }
  ['N', 'E', 'S', 'W'].forEach((l, i) => { const rad = (i * 90 - 90) * Math.PI / 180; svg.append(h('text', { x: C + Math.cos(rad) * (Rr + 10), y: C + Math.sin(rad) * (Rr + 10) + 4, class: 'rd-card', 'text-anchor': 'middle', text: l })); });
  if (sweep) svg.append(h('g', { class: 'rd-sweep', style: { animationDelay: `${-(Date.now() % 6000) / 1000}s` } }, h('path', { d: `M${C} ${C}L${C + Rr} ${C}A${Rr} ${Rr} 0 0 0 ${C + Rr * Math.cos(-0.6)} ${C + Rr * Math.sin(-0.6)}Z`, fill: `url(#${id}sw)` })));
  for (const n of nodes) {
    if (n.km == null || n.deg == null) continue;
    const rad = (n.deg - 90) * Math.PI / 180, rr = scale(n.km);
    const tone = linkQuality(n.snr).tone;
    const g = h('g', { class: `rd-node t-${tone}${n.onClick ? ' clickable' : ''}`, tabindex: n.onClick ? 0 : null, onclick: n.onClick, onkeydown: (e) => { if (e.key === 'Enter') n.onClick?.(); } },
      n.zero ? h('circle', { cx: C + Math.cos(rad) * rr, cy: C + Math.sin(rad) * rr, r: 9, class: 'rd-halo' }) : null,
      h('circle', { cx: C + Math.cos(rad) * rr, cy: C + Math.sin(rad) * rr, r: n.repeater ? 4.5 : 3.2, class: 'rd-dot' }),
      h('title', { text: `${n.name} · ${n.snr ?? '?'} dB` }));
    svg.append(g);
  }
  svg.append(h('circle', { cx: C, cy: C, r: 5, class: 'rd-me' }), h('circle', { cx: C, cy: C, r: 12, class: 'rd-me-ring' }));
  return svg;
}

// Shared floating tip for the charts below: tipFor(wrap) -> {show(ev, rows), hide()}.
function tipFor(wrap) {
  const tip = h('div', { class: 'tip', hidden: true });
  wrap.append(tip);
  return {
    show(ev, title, rows = []) {
      clear(tip);
      tip.append(h('div', { class: 'tip-t', text: title }), ...rows.map(([k, v, tone]) => h('div', { class: 'tip-r' }, tone ? h('i', { class: `sw bg-${tone}` }) : null, h('span', { text: k }), h('b', { text: v }))));
      tip.hidden = false;
      const r = wrap.getBoundingClientRect();
      tip.style.left = `${Math.min(r.width - 190, Math.max(0, ev.clientX - r.left + 14))}px`;
      tip.style.top = `${Math.max(0, ev.clientY - r.top + 14)}px`;
    },
    hide() { tip.hidden = true; },
  };
}
const hover = (el, tip, title, rows) => { el.addEventListener('pointermove', (e) => tip.show(e, title, rows)); el.addEventListener('pointerleave', () => tip.hide()); };
const act = (el, fn) => { if (!fn) return el; el.classList.add('clickable'); el.setAttribute('tabindex', 0); el.setAttribute('role', 'button'); el.addEventListener('click', fn); el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } }); return el; };

// Week heatmap: points [[unixSec, value]] averaged into weekday x hour cells (local time). One hue, darker = lower.
export function heatmap(points, { fmt = (v) => num(v, 1), unit = '', label = 'Average' } = {}) {
  const sum = Array.from({ length: 7 }, () => new Array(24).fill(0)), cnt = Array.from({ length: 7 }, () => new Array(24).fill(0));
  for (const [t, v] of points) {
    if (v == null || !isFinite(v)) continue;
    const d = new Date(t * 1000), wd = (d.getDay() + 6) % 7, hr = d.getHours();
    sum[wd][hr] += v; cnt[wd][hr] += 1;
  }
  const avg = sum.map((r, i) => r.map((v, j) => (cnt[i][j] ? v / cnt[i][j] : null)));
  const vals = avg.flat().filter((v) => v != null);
  const wrap = h('div', { class: 'chart' });
  if (!vals.length) { wrap.append(h('div', { class: 'empty', text: 'Not enough history yet. Check back after a day or two.' })); return wrap; }
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const W = 800, L = 44, B = 22, cw = (W - L) / 24, ch = 26, H = ch * 7 + B;
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'tchart heat', role: 'img', 'aria-label': `${label} by hour and day` });
  const tip = tipFor(wrap);
  avg.forEach((row, d) => {
    svg.append(h('text', { x: L - 8, y: d * ch + ch / 2 + 4, class: 'axis', 'text-anchor': 'end', text: days[d] }));
    row.forEach((v, hr) => {
      const c = h('rect', { x: L + hr * cw + 1, y: d * ch + 1, width: cw - 2, height: ch - 2, rx: 4, class: v == null ? 'hm-none' : 'hm-cell', 'fill-opacity': v == null ? null : (0.1 + 0.9 * (v - lo) / span).toFixed(2) });
      hover(c, tip, `${days[d]} ${String(hr).padStart(2, '0')}:00`, [[label, v == null ? 'No data' : `${fmt(v)}${unit}`]]);
      svg.append(c);
    });
  });
  for (let hr = 0; hr < 24; hr += 3) svg.append(h('text', { x: L + hr * cw + cw / 2, y: H - 6, class: 'axis', 'text-anchor': 'middle', text: `${String(hr).padStart(2, '0')}:00` }));
  wrap.prepend(svg);
  wrap.append(h('div', { class: 'hm-key' }, h('span', { text: `${fmt(lo)}${unit}` }), h('i'), h('span', { text: `${fmt(hi)}${unit}` })));
  return wrap;
}

// Sankey: everything heard -> forwarded or dropped -> why dropped. reasons [{label, value, onClick}]
export function sankey({ total, forwarded, reasons }) {
  const wrap = h('div', { class: 'chart' });
  const dropped = reasons.reduce((a, r) => a + (r.value || 0), 0);
  total = Math.max(total || 0, forwarded + dropped);
  if (!total) { wrap.append(h('div', { class: 'empty', text: 'No packets in this window yet' })); return wrap; }
  const W = 560, H = 320, T = 22, NW = 10, x1 = 70, x2 = 250, x3 = 400, gap2 = 34, gap3 = 8;
  const rs = reasons.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  const k = (H - T - 8 - gap2 - Math.max(0, rs.length - 1) * gap3) / total;
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'tchart sankey', role: 'img', 'aria-label': 'Where packets went' });
  const tip = tipFor(wrap);
  const band = (xa, ya, xb, yb, hh, tone, title, rows, fn) => {
    const m = (xa + xb) / 2;
    const p = h('path', { d: `M${xa} ${ya}C${m} ${ya} ${m} ${yb} ${xb} ${yb}L${xb} ${yb + hh}C${m} ${yb + hh} ${m} ${ya + hh} ${xa} ${ya + hh}Z`, class: `sk-link t-${tone}` });
    hover(p, tip, title, rows); svg.append(act(p, fn));
  };
  const pct = (v) => `${num((v / total) * 100, 1)}%`;
  const fH = forwarded * k, dY = T + fH + gap2;
  band(x1 + NW, T, x2, T, fH, 'c1', 'Forwarded', [['Packets', num(forwarded)], ['Share', pct(forwarded)]]);
  band(x1 + NW, T + fH, x2, dY, dropped * k, 'c3', 'Not passed on', [['Packets', num(dropped)], ['Share', pct(dropped)]]);
  let src = dY, y3 = dY, lastLab = -99;
  const labs = [];
  rs.forEach((r) => {
    const hh = r.value * k;
    band(x2 + NW, src, x3, y3, hh, 'c3', r.label, [['Packets', num(r.value)], ['Share of drops', `${num((r.value / Math.max(1, dropped)) * 100, 1)}%`]], r.onClick);
    svg.append(act(h('rect', { x: x3, y: y3, width: NW, height: Math.max(2, hh), rx: 3, class: 'sk-node t-c3' }), r.onClick));
    const ly = Math.max(y3 + hh / 2 + 4, lastLab + 16); lastLab = ly;
    labs.push(h('text', { x: x3 + NW + 8, y: ly, class: 'sk-lab' }, h('tspan', { text: `${r.label} ` }), h('tspan', { class: 'sk-v', text: num(r.value) })));
    src += hh; y3 += hh + gap3;
  });
  svg.append(
    h('rect', { x: x1, y: T, width: NW, height: total * k, rx: 3, class: 'sk-node t-mute' }),
    h('rect', { x: x2, y: T, width: NW, height: Math.max(2, fH), rx: 3, class: 'sk-node t-c1' }),
    h('rect', { x: x2, y: dY, width: NW, height: Math.max(2, dropped * k), rx: 3, class: 'sk-node t-c3' }),
    h('text', { x: x1 - 10, y: T + (total * k) / 2, class: 'sk-lab', 'text-anchor': 'end' }, h('tspan', { text: 'Heard' })),
    h('text', { x: x1 - 10, y: T + (total * k) / 2 + 18, class: 'sk-v', 'text-anchor': 'end', text: num(total) }),
    h('text', { x: x2, y: T - 8, class: 'sk-lab' }, h('tspan', { text: 'Forwarded ' }), h('tspan', { class: 'sk-v', text: `${num(forwarded)} · ${pct(forwarded)}` })),
    h('text', { x: x2, y: dY - 8, class: 'sk-lab' }, h('tspan', { text: 'Not passed on ' }), h('tspan', { class: 'sk-v', text: `${num(dropped)} · ${pct(dropped)}` })),
    ...labs);
  wrap.prepend(svg);
  return wrap;
}

// Node tone: link quality, or grey when unheard for a day.
export const nodeTone = (n) => (n.last && Date.now() / 1000 - n.last > 86400 ? 'mute' : linkQuality(n.snr).tone);

// Honeycomb: every neighbour as one hex, coloured by link quality. nodes [{name, snr, last, onClick}]
export function honeycomb(nodes, { cols = 18 } = {}) {
  const wrap = h('div', { class: 'chart' });
  if (!nodes.length) { wrap.append(h('div', { class: 'empty', text: 'No nodes heard yet' })); return wrap; }
  const r = 20, w = Math.sqrt(3) * r, rows = Math.ceil(nodes.length / cols);
  const W = cols * w + w / 2 + 4, H = r * 2 + (rows - 1) * r * 1.5 + 4;
  const svg = h('svg', { viewBox: `0 0 ${W.toFixed(0)} ${H.toFixed(0)}`, class: 'tchart honey', role: 'img', 'aria-label': 'Nodes by link quality' });
  const tip = tipFor(wrap), word = { good: 'Good link', warn: 'Marginal', bad: 'Poor', mute: 'Stale or no signal' };
  nodes.forEach((n, i) => {
    const row = Math.floor(i / cols), c = i % cols, cx = w / 2 + c * w + (row % 2 ? w / 2 : 0) + 2, cy = r + row * r * 1.5 + 2;
    const pts = [0, 1, 2, 3, 4, 5].map((k) => { const a = Math.PI / 3 * k - Math.PI / 6; return `${(cx + (r - 1.5) * Math.cos(a)).toFixed(1)},${(cy + (r - 1.5) * Math.sin(a)).toFixed(1)}`; }).join(' ');
    const tone = nodeTone(n);
    const p = h('polygon', { points: pts, class: `hx t-${tone}` });
    hover(p, tip, n.name, [['Link', word[tone], tone], ['SNR', n.snr == null ? '—' : `${num(n.snr, 1)} dB`], ['Last heard', n.lastText || '—']]);
    svg.append(act(p, n.onClick));
  });
  wrap.prepend(svg);
  return wrap;
}

// Link quality scatter: SNR vs RSSI, quadrants explain the RF. nodes [{name, snr, rssi, repeater, onClick}]
export function linkScatter(nodes) {
  const wrap = h('div', { class: 'chart' });
  const pts = nodes.filter((n) => isFinite(n.snr) && isFinite(n.rssi));
  if (!pts.length) { wrap.append(h('div', { class: 'empty', text: 'No signal reports yet' })); return wrap; }
  const W = 800, H = 340, L = 46, R = 12, T = 12, B = 40;
  const x0 = -130, x1 = -40, y0 = -20, y1 = 15;
  const X = (v) => L + ((Math.max(x0, Math.min(x1, v)) - x0) / (x1 - x0)) * (W - L - R), Y = (v) => T + (1 - (Math.max(y0, Math.min(y1, v)) - y0) / (y1 - y0)) * (H - T - B);
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, class: 'tchart scat', role: 'img', 'aria-label': 'Link quality: SNR against RSSI' });
  const tip = tipFor(wrap);
  for (let v = -120; v <= -40; v += 20) svg.append(h('line', { x1: X(v), x2: X(v), y1: T, y2: H - B, class: 'grid' }), h('text', { x: X(v), y: H - B + 16, class: 'axis', 'text-anchor': 'middle', text: v }));
  for (let v = -20; v <= 10; v += 10) svg.append(h('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'grid' }), h('text', { x: L - 8, y: Y(v) + 4, class: 'axis', 'text-anchor': 'end', text: v }));
  svg.append(h('line', { x1: X(-100), x2: X(-100), y1: T, y2: H - B, class: 'quad' }), h('line', { x1: L, x2: W - R, y1: Y(0), y2: Y(0), class: 'quad' }),
    h('text', { x: L + 8, y: T + 16, class: 'q-lab', text: 'Quiet but clean' }), h('text', { x: W - R - 8, y: T + 16, class: 'q-lab', 'text-anchor': 'end', text: 'Strong and clean' }),
    h('text', { x: L + 8, y: H - B - 8, class: 'q-lab', text: 'Weak and noisy' }), h('text', { x: W - R - 8, y: H - B - 8, class: 'q-lab', 'text-anchor': 'end', text: 'Loud but noisy' }),
    h('text', { x: L + (W - L - R) / 2, y: H - 4, class: 'axis', 'text-anchor': 'middle', text: 'RSSI, dBm' }),
    h('text', { x: 12, y: T + (H - T - B) / 2, class: 'axis', 'text-anchor': 'middle', transform: `rotate(-90 12 ${T + (H - T - B) / 2})`, text: 'SNR, dB' }));
  for (const n of pts) {
    const c = h('circle', { cx: X(n.rssi).toFixed(1), cy: Y(n.snr).toFixed(1), r: 6, class: `sc-dot t-${n.repeater ? 'c1' : 'c3'}` });
    hover(c, tip, n.name, [[n.repeater ? 'Repeater' : 'Companion / room', '', n.repeater ? 'c1' : 'c3'], ['RSSI', `${num(n.rssi)} dBm`], ['SNR', `${num(n.snr, 1)} dB`]]);
    svg.append(act(c, n.onClick));
  }
  wrap.prepend(svg);
  wrap.append(h('div', { class: 'lg' }, h('span', null, h('i', { class: 'sw bg-c1' }), 'Repeaters'), h('span', null, h('i', { class: 'sw bg-c3' }), 'Companions and rooms')));
  return wrap;
}
