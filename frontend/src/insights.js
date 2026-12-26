// Hoptics Insights — the page: what uses the airtime, whether a change helped, and the channels heard nearby.
// Everything is read from this repeater's own records. Nothing here transmits.
import { h, clear, api, minutes, saveConfig, service, prefs, randomId, typeName, PAYLOAD_KEY, num, ago, clock } from './core.js';
import { timeChart } from './charts.js';
import { pathOf } from './reachlib.js';
import { airTally, airFrom, airSum, radioOf, changeWindow, sides, compare, mergePeers, median, channelsHeard, tidyChannel, KNOWN, DAY } from './insightlib.js';

const TABS = [['air', 'Airtime'], ['change', 'Before and after'], ['chan', 'Channels']];
const S = { tab: 'air', air: new Map(), hours: 24, chans: null, chHours: 24, open: '', cmp: new Map() };
const BATCH = 500, AIR_MAX = 24000, CHAN_MAX = 8000, MAX_CHANGES = 50;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${num(x * 100, x && x < 0.0995 ? 1 : 0)}%`;
const snr = (v) => (v == null ? '—' : `${num(Math.abs(v) < 0.05 ? 0 : v, 1)} dB`);
const when = (t) => `${new Date(t * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(t, false)}`;

export function insightsView(root, { stats, neighbours }) {
  const alive = () => root.isConnected; let token = 0;
  const tabs = h('div', { class: 'seg', role: 'tablist' }), body = h('div', { class: 'view' });
  root.append(h('div', { class: 'toolbar glass' }, tabs, h('span', { class: 'muted', text: "From your repeater's own records. Nothing here transmits." })), body);
  const minis = (list, cls = '') => h('div', { class: `mini-stats ${cls}` }, list.map(([l, v]) => h('div', { class: 'mini' }, h('span', { text: l }), h('b', { text: v }))));
  const fail = (box, e, again) => clear(box).append(h('div', { class: 'verdict t-warn' }, h('b', { text: "That didn't work" }), h('p', { text: e.message }), h('button', { class: 'btn ghost sm', type: 'button', onclick: again, text: 'Try again' })));
  const slow = () => h('p', { class: 'dim', text: 'Reading your repeater\'s records. This can take 10 seconds or more on a small Pi.' });
  const pick = (list, cur, fn) => h('div', { class: 'seg' }, list.map(([v, l]) => h('button', { type: 'button', class: v === cur ? 'on' : '', 'aria-pressed': String(v === cur), text: l, onclick: () => fn(v) })));
  const card = (title, right, ...kids) => h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: title }), right), ...kids);

  // Scope's service on the Pi adds these up from openHop's own records (hoptics_scope_chan.py). Waits until its counts are
  // the ones we need; null when it has none to give, and then openHop's API is asked instead.
  async function fromPi(live, ready) {
    for (let i = 0; i < 80; i++) {
      const c = (i ? await service.load() : service.st.snap || await service.load())?.channels;
      if (!live() || !c || c.state === 'none') return null;
      if (c.state === 'ok' && await ready(c, i)) return c;
      await wait(1500);
    }
    throw new Error("Scope's service is still counting. Try again in a minute.");
  }
  // openHop holds a whole answer in memory, and a small Pi has little: ask for a few packets at a time, newest first.
  // True when everything was read, false when it stopped at `max`.
  async function packetsBack(path, from, to, max, live, add) {
    const key = (r) => r.id ?? `${r.timestamp}|${r.packet_hash}|${r.transmitted}`; let end = to, got = 0, seen = new Set();
    while (got < max) {
      const rows = await api(`${path}limit=${BATCH}&start_timestamp=${from}&end_timestamp=${end}`, { timeout: 45000 });
      if (!live()) return false;
      if (!Array.isArray(rows)) throw new Error("openHop's packet list wasn't understood.");
      const fresh = rows.filter((r) => !seen.has(key(r)));       // the last batch's final moment is read again, so nothing is skipped
      add(fresh); got += fresh.length;
      if (rows.length < BATCH) return true;
      if (!fresh.length) return false;
      end = rows[rows.length - 1].timestamp; seen = new Set(rows.filter((r) => r.timestamp === end).map(key));
      await wait(100);
    }
    return false;
  }

  // ---------- airtime ----------
  function airTab(box) {
    const my = token, live = () => alive() && token === my;
    const load = async (hours, force) => {
      S.hours = hours; paintBox(null);
      try {
        let c = S.air.get(hours);
        if (!c || force || Date.now() - c.at > 300000) {
          const here = () => live() && S.hours === hours, radio = radioOf(stats()?.config?.radio), same = (x) => String(x.radio) === String(radio);
          const p = await fromPi(here, async (x, i) => {
            if (!('air' in x)) return true;                        // an older service is still running
            if (!i && !same(x)) await saveConfig(() => ({ air_radio: radio }), { restart: false });
            return same(x);
          });
          if (!here()) return;
          let T, whole;
          if (p?.air) { const from = p.at - hours * 3600; T = airFrom(p.air[hours], from, p.at, p.oldest); whole = p.oldest <= from + T.step; }
          else {
            const to = Math.floor(Date.now() / 1000), from = to - hours * 3600; T = airTally(from, to, stats()?.config?.radio, 24);
            whole = await packetsBack('/api/bulk_packets?', from, to, AIR_MAX, here, T.add); if (!here()) return;
          }
          c = { T, whole, at: Date.now() }; S.air.set(hours, c);
        }
        if (live() && S.hours === hours) paintBox(c);
      } catch (e) { if (live()) fail(box, e, () => load(hours, true)); }
    };
    const COL = ['var(--c1)', '#9b8cff', '#ff8fb1', '#3ee08f', '#7f8ea3'];
    function paintBox(c) {
      const seg = pick([[1, '1h'], [6, '6h'], [24, '24h']], S.hours, (v) => load(v));
      if (!c) { clear(box).append(card('What uses the air', seg, h('div', { class: 'skel' }), slow())); return; }
      const r = airSum(c.T, c.whole);
      if (!c.T.n) { clear(box).append(card('What uses the air', seg, h('div', { class: 'empty big', text: "No packets in this time. If that surprises you, see Help: the radio settings may not match your local mesh." }))); return; }
      const top = r.types.slice(0, 4), rest = new Set(r.types.slice(4).map((t) => t.type)), slot = c.T.step * 10;   // % of each slot
      const start = c.whole ? 0 : Math.ceil((c.T.oldest - c.T.from) / c.T.step), bins = c.T.bins.map((b, i) => [c.T.from + (i + 0.5) * c.T.step, b]).slice(start);
      const lines = [...top.map((t, i) => ({ name: typeName(t.type), color: COL[i], points: bins.map(([at, b]) => [at, (b.get(t.type) || 0) / slot]) })),
        ...(rest.size ? [{ name: 'Everything else', color: COL[4], points: bins.map(([at, b]) => [at, [...rest].reduce((a, k) => a + (b.get(k) || 0), 0) / slot]) }] : [])];
      const odd = r.types.filter((t) => t.share >= 0.1).map((t) => [t.share - t.count, t]).sort((a, b) => b[0] - a[0])[0]?.[1], first = r.types[0], say = odd && odd.share - odd.count >= 0.05 ? odd : first;
      const name = (t) => `${typeName(t.type)} packets`;
      clear(box).append(
        minis([['Channel in use', pct(r.busy)], ['Packets heard', pct(r.heard)], ['Sent by you', pct(r.sent)], ['Repeat copies', pct(r.copies)]]),
        h('div', { class: 'view' },
          card('What uses the air', seg,
            h('p', { class: 'lead', text: `${name(say)} are ${pct(say.count)} of the packets and ${pct(say.share)} of the airtime.` }),
            h('div', { class: 'in-air' }, h('div', { class: 'in-row head' }, h('span', { text: 'Type' }), h('span', { text: 'Share of airtime' }), h('span'), h('span', { text: 'Packets' })),
              r.types.map((t) => h('div', { class: 'in-row' }, h('span', null, h('span', { class: `tag k-${PAYLOAD_KEY[t.type] || 'raw'}`, text: t.type < 0 ? 'Unknown' : typeName(t.type) })),
                h('span', { class: 'bar-track' }, h('i', { class: 'bar-fill', style: { width: `${Math.max(0.5, t.share * 100)}%` } })), h('span', { class: 'mono', text: pct(t.share) }), h('span', { class: 'mono dim', text: num(t.n) })))),
            c.whole ? null : h('p', { class: 'fine', text: `This covers the newest ${num(c.T.n)} packets, back to ${when(c.T.oldest)}. Anything older isn't stored, or was too much to count.` }),
            h('p', { class: 'fine', text: "Airtime is how long each packet held the channel, worked out from its length and your radio settings. Repeat copies are the same packets heard again from other repeaters, as a share of what you heard. It counts only what your repeater could hear and send." })),
          card(S.hours === 24 ? 'Through the day' : 'Over time', h('span', { class: 'muted', text: '% of the time' }), timeChart(lines, { stack: true, unit: '%', fmt: (v) => num(v, 1), height: 240 }),
            h('div', { class: 'legend row' }, lines.map((l) => h('div', { class: 'lg' }, h('i', { class: 'wv', style: { background: l.color } }), l.name))))));
    }
    load(S.hours);
  }

  // ---------- before and after ----------
  const cleanList = (l) => (Array.isArray(l) ? l : []).filter((x) => x && typeof x.id === 'string' && typeof x.text === 'string' && Number.isFinite(x.t)).slice(0, MAX_CHANGES).map((x) => ({ id: x.id.slice(0, 24), t: x.t, text: x.text.slice(0, 120) })).sort((a, b) => b.t - a.t);
  function changeTab(box) {
    const my = token, live = () => alive() && token === my; let list = [];
    const local = (t) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const what = h('input', { class: 'search', maxlength: 120, placeholder: 'New antenna, moved to the roof…', 'aria-label': 'What you changed' });
    const at = h('input', { class: 'search', type: 'datetime-local', value: local(Date.now()), 'aria-label': 'When you changed it' });
    const msg = h('p', { class: 'fine', role: 'status' }), log = h('div', { class: 'in-log' }), out = h('div', { class: 'view' });
    // Saved, then read back a moment later: another tab or device saving at the same instant could have written over it.
    const store = async (fn, ok) => {
      for (let i = 0; i < 4; i++) {
        await saveConfig((b) => ({ changes: cleanList(fn(cleanList(b.changes))) }), { restart: false });
        await new Promise((r) => setTimeout(r, 700));
        const r = await api('/api/plugins/settings?id=hoptics.scope'); list = cleanList(r?.config?.changes);
        if (ok(list)) return;
      }
      throw new Error('something else keeps saving at the same time. Try again.');
    };
    const add = async () => {
      const text = what.value.trim(), t = new Date(at.value).getTime() / 1000;
      if (!text) { what.focus(); return; }
      if (!Number.isFinite(t) || t > Date.now() / 1000 + 120) { msg.textContent = 'Pick a time that has already passed.'; return; }
      if (list.length >= MAX_CHANGES) { msg.textContent = `The log holds ${MAX_CHANGES} changes. Delete an old one first.`; return; }
      btn.disabled = true; msg.textContent = 'Saving…';
      try { const id = randomId(); await store((l) => [{ id, t: Math.round(t), text }, ...l.filter((y) => y.id !== id)], (l) => l.some((y) => y.id === id)); what.value = ''; msg.textContent = 'Saved.'; S.open = id; paintLog(); show(); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
      btn.disabled = false;
    };
    const btn = h('button', { class: 'btn primary', type: 'button', onclick: add, text: 'Add to the log' });
    what.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    function del(x) {
      const b = h('button', { class: 'btn ghost sm', type: 'button', text: 'Delete', onclick: async () => {
        if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Delete it?'; setTimeout(() => { b.dataset.sure = ''; b.textContent = 'Delete'; }, 4000); return; }
        try { await store((l) => l.filter((y) => y.id !== x.id), (l) => !l.some((y) => y.id === x.id)); if (S.open === x.id) S.open = ''; if (live()) { paintLog(); show(); } } catch (e) { msg.textContent = `Could not delete: ${e.message}`; }
      } }); return b;
    }
    function paintLog() {
      clear(log).append(...(list.length ? list.map((x) => h('div', { class: `in-ch${x.id === S.open ? ' on' : ''}` }, h('button', { class: 'in-pick', type: 'button', onclick: () => { S.open = x.id; paintLog(); show(); } }, h('b', { text: x.text }), h('small', { text: when(x.t) })), del(x)))
        : [h('div', { class: 'empty', text: 'Nothing logged yet. Add a change you already made: openHop usually keeps a month of history.' })]));
    }
    async function show(force) {
      const x = list.find((y) => y.id === S.open), now = Date.now() / 1000; clear(out); if (!x) return;
      const w = changeWindow(x.t, now), head = (right) => [x.text, h('span', { class: 'muted', text: right })];
      if (!w.days) { out.append(card(...head(when(x.t)), h('div', { class: 'verdict t-c1' }, h('b', { text: 'Too soon to tell' }), h('p', { text: `Come back after ${when(x.t + DAY)}. It compares whole days, because the mesh is busier at some hours than others.` })))); return; }
      out.append(card(...head('Adding it up'), h('div', { class: 'skel' }), slow()));
      const still = () => live() && S.open === x.id;
      try {
        let c = S.cmp.get(x.id);
        if (!c || force || c.t !== x.t || c.days !== w.days) { c = { ...(await gather(x, w, now, still) || {}), t: x.t, days: w.days }; if (!c.r) return; S.cmp.set(x.id, c); }
        if (still()) draw(x, w, c);
      } catch (e) { if (still()) fail(out, e, () => show(true)); }
    }
    // one small question at a time: this runs on a Pi
    async function gather(x, w, now, still) {
      const hours = Math.ceil((now - w.from) / 3600) + 1, near = neighbours().filter((n) => n.repeater);
      const L = (await api('/api/neighbor_links?limit=500').catch((e) => { throw /404/.test(e.message) ? new Error('This needs openHop 1.1.2 or newer. Update it from the openHop dashboard.') : e; }))?.links || [];
      const use = L.filter((l) => l && /^[0-9a-f]{2,8}$/i.test(l.peer_hash || '')).sort((a, b) => (b.sample_count || 0) - (a.sample_count || 0)).slice(0, 20), peers = [];
      for (const l of use) {
        const d = await api(`/api/neighbor_link_history?peer_hash=${l.peer_hash}&path_hash_size=${+l.path_hash_size || 1}&hours=${hours}&bucket_seconds=3600&limit=5000`, { timeout: 30000 });
        if (!still()) return null;
        const m = near.filter((n) => n.pk.toLowerCase().startsWith(l.peer_hash.toLowerCase())), best = m.length === 1 ? m[0] : m.filter((n) => n.zero).length === 1 ? m.find((n) => n.zero) : null;
        peers.push({ id: best ? best.pk : l.peer_hash.toUpperCase(), name: best ? best.name.trim() : `Code ${l.peer_hash.toUpperCase()}`, guess: !!best && m.length > 1, ...sides(d?.buckets, w, x.t) });
      }
      const N = ((await api(`/api/noise_floor_history?hours=${hours}`, { timeout: 45000 }))?.history || []).filter((p) => Number.isFinite(p?.noise_floor_dbm));
      if (!still()) return null;
      const noise = { before: median(N.filter((p) => p.timestamp >= w.from && p.timestamp < x.t).map((p) => p.noise_floor_dbm)), after: median(N.filter((p) => p.timestamp > x.t && p.timestamp <= w.to).map((p) => p.noise_floor_dbm)) };
      const c0 = await minutes.between(w.from, x.t), c1 = await minutes.between(x.t, w.to);
      if (!still()) return null;
      const day = (n) => (n == null ? null : n / w.days);
      return { r: compare(mergePeers(peers), noise), noise, heard: { before: day(c0), after: day(c1) } };
    }
    function draw(x, w, { r, noise, heard }) {
      const d1 = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), 1)} dB`, order = { both: 0, new: 1, lost: 2, few: 3 };
      const word = r.d == null ? 'It needs at least 20 readings from two or more of the same neighbours on both sides of the change.' : `Your usual neighbours come in ${Math.abs(r.d) < 0.05 ? 'at the same strength' : `${num(Math.abs(r.d), 1)} dB ${r.d > 0 ? 'stronger' : 'weaker'}`} (middle of ${num(r.both)}).`;
      clear(out).append(card(x.text, h('span', { class: 'muted', text: `${w.days === 1 ? '1 day' : `${w.days} days`} each side of ${when(x.t)}` }),
        h('div', { class: `verdict t-${r.tone}` }, h('b', { text: r.title }), h('p', { text: word }), r.noisier != null && r.noisier >= 3 ? h('p', { text: `The noise floor rose ${num(r.noisier, 1)} dB, which can hide weak nodes. Look for something new nearby that makes noise.` }) : null),
        minis([['Signal change', r.d == null ? '—' : d1(r.d)], ['Noise floor', noise.before == null || noise.after == null ? '—' : `${num(noise.before)} → ${num(noise.after)} dBm`], ['Packets a day', `${num(heard.before)} → ${num(heard.after)}`], ['New / not heard since', `${num(r.fresh)} / ${num(r.lost)}`]], 'in-two'),
        h('div', { class: 'in-cmp' }, h('div', { class: 'in-row head' }, h('span', { text: 'Neighbour' }), h('span', { text: 'Before' }), h('span', { text: 'After' }), h('span', { text: 'Change' })),
          [...r.rows].sort((a, b) => order[a.state] - order[b.state] || (b.d ?? 0) - (a.d ?? 0)).map((p) => h('div', { class: 'in-row' }, h('span', { text: p.name + (p.guess ? ' ?' : '') }), h('span', { class: 'mono dim', text: snr(p.before.snr) }), h('span', { class: 'mono', text: snr(p.after.snr) }),
            h('span', { class: `mono ${p.d == null ? 'rc-none' : p.d >= 1.5 ? 't-good' : p.d <= -1.5 ? 't-warn' : ''}`, text: p.d != null ? d1(p.d) : { new: 'new', lost: 'not heard', few: 'too few' }[p.state] })))),
        h('p', { class: 'fine', text: `Signal is how well you hear them (SNR), averaged from the packets they passed to you. Weather, their own changes and traffic move it too, so look for most neighbours moving the same way. For how well they hear you, use Reach: Test a node.` })));
    }
    box.append(h('div', { class: 'rc-grid in-grid' }, out, h('div', { class: 'view' },
      card('Log a change', null, h('div', { class: 'form one' }, h('label', null, 'What changed', what), h('label', null, 'When', at)), btn, msg),
      card('Your changes', null, log))));
    clear(log).append(h('div', { class: 'skel' }));
    api('/api/plugins/settings?id=hoptics.scope').then((r) => { if (!live()) return; list = cleanList(r?.config?.changes); if (!list.some((x) => x.id === S.open)) S.open = list[0]?.id || ''; paintLog(); show(); if (!list.length) out.append(card('Did it help?', null, h('p', { class: 'lead', text: 'Log a change to your antenna, spot or settings, and Scope compares the week before with the week after.' }), h('ul', { class: 'checks' }, ['How strongly you hear the same neighbours, before and after', 'Whether the noise floor moved', 'Who is new, and who you no longer hear'].map((t) => h('li', { text: t }))))); }).catch((e) => { if (live()) fail(log, e, paint); });
  }

  // ---------- channels ----------
  function chanTab(box) {
    const my = token, live = () => alive() && token === my;
    const names = (v) => [...new Set((Array.isArray(v) ? v : []).map(tidyChannel).filter(Boolean))].slice(0, 60);
    let mine = [], own = [], raw = null;
    const q = h('input', { class: 'search', maxlength: 31, placeholder: '#yourtown', 'aria-label': 'Channel name' });
    // names live in Scope's settings, so the service can use them and every browser shows the same
    const setNames = async (change) => { await saveConfig((c) => { mine = names(change(names(c.chan_names))); return { chan_names: mine, chan_own: own }; }, { restart: false }); };
    async function start() {
      draw(null);
      try {
        const [cfg, comp] = await Promise.all([api('/api/plugins/settings?id=hoptics.scope'), api('/api/companion/channels').catch(() => null)]), c = cfg?.config || {}, local = names(prefs.get('chanNames'));
        mine = names(c.chan_names); own = Array.isArray(comp) ? names(comp.map((x) => String(x?.name || '')).filter((n) => n.startsWith('#'))) : names(c.chan_own);
        if (local.some((n) => !mine.includes(n)) || own.join() !== names(c.chan_own).join()) await setNames((l) => [...l, ...local]);
        if (local.length) prefs.set('chanNames', []);
        if (live()) await load(S.chHours);
      } catch (e) { if (live()) fail(box, e, start); }
    }
    // the service's counts, once they use the names we have now
    const counted = (hours) => fromPi(() => live() && S.chHours === hours, async (c, i) => {
      if (i % 5 === 4) { const k = (await api('/api/plugins/settings?id=hoptics.scope'))?.config || {}; mine = names(k.chan_names); own = names(k.chan_own); }   // changed from another browser
      return c.windows && [...(c.names || [])].sort().join() === [...new Set([...mine, ...own])].sort().join();
    });
    const load = async (hours) => {
      S.chHours = hours; draw(null);
      try {
        const c = await counted(hours); if (!live() || S.chHours !== hours) return;
        if (c) { const w = c.windows[hours]; draw({ hours, since: c.since, at: c.at, ...w, L: w.rows.map(([name, code, n, hops, last, slots]) => ({ name, code, n, hops, last, slots: slots.map((v) => +v || 0) })) }); return; }
        const now = Date.now() / 1000;
        if (raw?.hours !== hours || now - raw.now > 300) {
          const rows = [], here = () => live() && S.chHours === hours, whole = await packetsBack('/api/filtered_packets?type=5&', Math.floor(now - hours * 3600), Math.floor(now), CHAN_MAX, here, (l) => rows.push(...l));
          if (!here()) return;
          raw = { rows: rows.reverse(), hours, now, whole };                // oldest first, so a message counts from when it was first heard
        }
        if (!live() || S.chHours !== hours) return;
        const regions = (service.st.snap?.network?.settings?.net_regions || []).map(tidyChannel).filter(Boolean);
        const L = channelsHeard(raw.rows, [...new Set([...KNOWN, ...regions, ...own, ...mine])], { now: raw.now, hours, pathOf }), named = L.filter((c) => c.name).length;
        draw({ hours, at: raw.now, since: raw.whole ? 0 : +raw.rows[0]?.timestamp || 0, L, named, unknown: L.length - named, n: L.reduce((a, c) => a + c.n, 0) });
      } catch (e) { if (live() && S.chHours === hours) fail(box, e, () => load(hours)); }
    };
    const change = async (fn) => { try { draw(null); await setNames(fn); if (live()) await load(S.chHours); } catch (e) { if (live()) fail(box, e, start); } };
    const add = () => { const n = tidyChannel(q.value); if (!n) { q.focus(); q.select(); return; } q.value = ''; change((l) => [n, ...l]); };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    function draw(d) {
      const seg = pick([[24, '24h'], [72, '3d'], [168, '7d']], S.chHours, load);
      if (!d) { clear(box).append(card('Channels heard', seg, h('div', { class: 'skel' }), slow())); return; }
      const { L } = d, top = Math.max(1, ...L.flatMap((c) => c.slots)), part = d.since > d.at - d.hours * 3600 + 3600, missing = mine.filter((n) => !L.some((c) => c.name === n));
      const spark = (s) => h('svg', { class: 'in-sp', viewBox: '0 0 96 22', preserveAspectRatio: 'none', 'aria-hidden': 'true' }, s.map((v, i) => (v ? h('rect', { x: i * 4, width: 3, y: 22 - Math.max(2, (v / top) * 22), height: Math.max(2, (v / top) * 22), rx: 1 }) : null)));
      const row = (c) => h('div', { class: 'in-row' }, h('span', { class: c.name ? '' : 'rc-none', title: c.name ? '' : 'Only its 1-byte code is known. More than one channel can share a code.', text: c.name || `Unknown (code ${c.code})` }), spark(c.slots), h('span', { class: 'mono', text: num(c.n) }), h('span', { class: 'mono dim', text: num(c.hops, c.hops % 1 ? 1 : 0) }), h('span', { class: 'dim', text: ago(c.last) }));
      clear(box).append(minis([['Channels named', num(d.named)], ['Unknown codes', num(d.unknown)], ['Messages heard', num(d.n)], ['Busiest', L.find((c) => c.name)?.name || '—']]),
        ...(part ? [h('div', { class: 'verdict t-warn' }, h('p', { text: `These counts only go back to ${when(d.since)}, not the full ${d.hours === 24 ? '24 hours' : `${d.hours / 24} days`}. Anything older isn't stored, or was too much to count.` }))] : []),
        h('div', { class: 'rc-two' }, card('Channels heard', seg, L.length ? h('div', { class: 'in-chan' }, h('div', { class: 'in-row head' }, h('span', { text: 'Channel' }), h('span', { text: 'When' }), h('span', { text: 'Heard' }), h('span', { text: 'Hops' }), h('span', { text: 'Last' })), L.map(row)) : h('div', { class: 'empty big', text: 'No channel messages heard in this time.' }),
          d.named + d.unknown > L.length ? h('p', { class: 'fine', text: `The ${L.length} busiest of ${d.named + d.unknown}.` }) : null),
        card('Know a channel?', null, h('p', { class: 'dim', text: 'Channels are heard as a code. Add a name people use near you, and Scope checks whether it matches.' }), h('div', { class: 'row gap' }, q, h('button', { class: 'btn ghost', type: 'button', onclick: add, text: 'Add' })),
          mine.length ? h('div', { class: 'chips' }, mine.map((n) => h('button', { class: 'chip', type: 'button', title: 'Remove', onclick: () => change((l) => l.filter((y) => y !== n)), text: `${n} ×` }))) : null,
          missing.length ? h('p', { class: 'fine', text: `Not heard in this time: ${missing.join(', ')}` }) : null,
          h('p', { class: 'fine', text: 'Scope recognises channels by name only. It never opens or shows a message here, and private channels stay unknown. Hops is the usual distance travelled before reaching you.' }))));
    }
    start();
  }

  function paint() {
    token += 1;
    clear(tabs).append(...TABS.map(([v, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(S.tab === v), class: S.tab === v ? 'on' : '', text: l, onclick: () => { S.tab = v; paint(); } })));
    clear(body); ({ air: airTab, change: changeTab, chan: chanTab })[S.tab](body);
  }
  paint();
  return () => { token += 1; };
}
