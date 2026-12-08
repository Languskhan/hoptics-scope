// Hoptics Scope — hand-made SVG charts (no external libs, no inline styles).
import { h, num, dist } from './core.js';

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
export function timeChart(series, { height = 220, unit = '', band = null, fmt = (v) => num(v, 1) } = {}) {
  const W = 800, H = height, L = 46, R = 12, T = 14, B = 26;
  const all = series.flatMap((s) => s.points.map((p) => p[1]));
  const ts = series.flatMap((s) => s.points.map((p) => p[0]));
  const wrap = h('div', { class: 'chart' });
  if (!ts.length) { wrap.append(h('div', { class: 'empty', text: 'No data in this window yet' })); return wrap; }
  const [lo, hi] = extent(band ? [...all, band[0], band[1]] : all);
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
    svg.append(h('text', { x: X(t), y: H - 6, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle', text: new Date(t * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }));
  }
  if (band) svg.append(h('rect', { x: L, width: W - L - R, y: Y(band[1]), height: Math.max(1, Y(band[0]) - Y(band[1])), class: 'band' }));
  for (const s of series) {
    const pts = s.points.filter((p) => p[1] != null && isFinite(p[1]));
    if (!pts.length) continue;
    const id = nid('tg');
    defs.append(h('linearGradient', { id, x1: 0, y1: 0, x2: 0, y2: 1 }, h('stop', { offset: 0, 'stop-color': s.color, 'stop-opacity': s.fill === false ? 0 : 0.28 }), h('stop', { offset: 1, 'stop-color': s.color, 'stop-opacity': 0 })));
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('');
    if (s.fill !== false) svg.append(h('path', { d: `${d}L${X(pts.at(-1)[0])} ${H - B}L${X(pts[0][0])} ${H - B}Z`, fill: `url(#${id})` }));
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
      tip.append(h('div', { class: 'tip-r' }, h('i', { class: 'sw', style: { background: s.color } }), h('span', { text: s.name }), h('b', { text: `${fmt(best[1])}${unit}` })));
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
  const svg = h('svg', { viewBox: `0 0 ${size} ${size}`, class: 'radar', role: 'img', 'aria-label': 'Neighbour scope' });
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
    const tone = n.snr == null ? 'mute' : n.snr >= 0 ? 'good' : n.snr >= -7 ? 'warn' : 'bad';
    const g = h('g', { class: `rd-node t-${tone}${n.onClick ? ' clickable' : ''}`, tabindex: n.onClick ? 0 : null, onclick: n.onClick, onkeydown: (e) => { if (e.key === 'Enter') n.onClick?.(); } },
      n.zero ? h('circle', { cx: C + Math.cos(rad) * rr, cy: C + Math.sin(rad) * rr, r: 9, class: 'rd-halo' }) : null,
      h('circle', { cx: C + Math.cos(rad) * rr, cy: C + Math.sin(rad) * rr, r: n.repeater ? 4.5 : 3.2, class: 'rd-dot' }),
      h('title', { text: `${n.name} · ${n.snr ?? '?'} dB` }));
    svg.append(g);
  }
  svg.append(h('circle', { cx: C, cy: C, r: 5, class: 'rd-me' }), h('circle', { cx: C, cy: C, r: 12, class: 'rd-me-ring' }));
  return svg;
}
