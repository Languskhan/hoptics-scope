// Hoptics Reach — the page: follow a packet, test a node, who hears you, and everything you've sent.
// The Scope service does the asking (see hoptics_scope_reach.py); without a server the page still works from what
// your own repeater heard. All names from the mesh are set as text.
import { h, clear, icon, api, linkQuality, feed, service, saveConfig, prefs, randomId, self, typeName, PAYLOAD_KEY, num, ago, clock, dist, compass } from './core.js';
import { follow, sentLog, sentWords, testVerdict, testLine, readAdvert, pathOf, placed, kmBetween, bearing } from './reachlib.js';
import { traceBytes, thereAndBack, traceLegs } from './insightlib.js';
import { replayMap } from './replay.js';
import { SERVERS } from './servers.js';
import { chat } from './chat.js';

const TABS = [['follow', 'Follow a packet'], ['test', 'Test a node'], ['links', 'Who hears you'], ['log', 'TX log'], ['trace', 'Trace a route']];
const S = { tab: 'follow', hash: '', packets: null, log: [], done: new Map(), links: new Map(), test: null, target: null };
// What observers said about packets you sent, kept while the page is open: hash -> { hops, obs, all }.
// The live count covers text messages for 15 minutes; a full lookup (tapping a row) replaces it.
const heard = new Map();
function noteHeard(hash, x) { const k = hash.toUpperCase(), was = heard.get(k); if (was?.all && !x.all) return; heard.delete(k); heard.set(k, x.all ? x : { ...x, obs: Math.max(x.obs, was?.obs || 0) }); if (heard.size > 1000) heard.delete(heard.keys().next().value); }
service.on('change', (snap) => {
  const m = snap?.network?.msgs;
  if (!m || typeof m !== 'object' || Array.isArray(m)) return;
  for (const [k, e] of Object.entries(m).slice(0, 1000)) if (/^[0-9A-F]{16}$/i.test(k) && Array.isArray(e) && Number.isInteger(e[0]) && e[0] > 0) noteHeard(k, { hops: 0, obs: Math.min(e[0], 999), all: false });
});
export function openInReach(hash) { S.tab = 'follow'; S.hash = String(hash || '').toLowerCase().slice(0, 16); }

const server = () => service.st.snap?.reach?.server || '';
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const echoes = (n) => `${num(n)} ${n === 1 ? 'echo' : 'echoes'}`;
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? '' : 's'}`;

// One question to the service at a time. The page saves it in the plugin's settings and reads the answer from its report.
let line = Promise.resolve();
function ask(kind, body, { step, secs = 45, live = () => true } = {}) {
  const run = async () => {
    if (!live()) return null;
    const id = randomId(), end = Date.now() + secs * 1000;
    await saveConfig({ reach_ask: { id, kind, ...body } }, { restart: false });
    while (Date.now() < end && live()) {
      await wait(900);
      const sn = await service.load(), r = sn?.reach?.results?.[id];
      if (sn && !sn.reach) throw new Error('The Scope service is an older version. Restart Hoptics Scope on the Plugins page.');
      if (!r) continue;
      if (r.error) throw new Error(r.error);
      step?.(r);
      if (r.done) return r;
    }
    if (!live()) return null;
    throw new Error('No answer from the Scope service. Try again.');
  };
  const p = line.then(run, run); line = p.catch(() => {}); return p;
}

export function reachView(root, { drawer, go, nodes, stats }) {
  const alive = () => root.isConnected;
  const rep = () => stats()?.config?.repeater || {};
  const home = () => { const r = rep(); return { name: stats()?.config?.node_name || 'Your repeater', lat: r.latitude ?? null, lon: r.longitude ?? null }; };
  const sf = () => stats()?.config?.radio?.spreading_factor || 9;
  const known = nodes();
  const tabs = h('div', { class: 'seg', role: 'tablist' }), src = h('span', { class: 'muted' }), body = h('div', { class: 'view' });
  root.append(h('div', { class: 'toolbar glass' }, tabs, src), body);
  let map = null, token = 0;                       // token: a newer view of the tab makes older answers stop drawing

  // what a path code could be: the server's answer when it is certain, else your repeater's own list (nearer, so likelier)
  const look = (places) => (code) => {
    const own = known.filter((n) => n.repeater && n.pk.toLowerCase().startsWith(code.toLowerCase()));
    const p = places?.[code], c = (p?.c || []).map(([name, lat, lon]) => ({ name, lat, lon }));
    if (p?.sure) return { list: c, sure: true };
    if (own.length && (!c.length || p.n > c.length)) return { list: own, sure: !p && own.length === 1 && code.length > 2 };
    return { list: c, sure: false };
  };
  const words = (e, names) => { const w = sentWords(names, heard.get(e.hash), !!server()); return h('span', { class: w.ok ? 'rc-names' : 'rc-none' }, w.main, w.sub ? h('small', { text: w.sub }) : null); };
  const minis = (list) => h('div', { class: 'mini-stats' }, list.map(([l, v]) => h('div', { class: 'mini' }, h('span', { text: l }), h('b', { text: v }))));
  const errBox = (t, retry) => h('div', { class: 'verdict t-warn' }, h('b', { text: "That didn't work" }), h('p', { text: t }), retry ? h('button', { class: 'btn ghost sm', type: 'button', onclick: retry, text: 'Try again' }) : null);

  // a loading box that says what it's waiting on once the server is slow
  const waiting = (what) => { const t = h('p', { class: 'dim' }), box = h('div', { class: 'rc-wait' }, h('div', { class: 'skel' }), t), t0 = Date.now(); const i = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); if (s > 2 && !box.isConnected) clearInterval(i); else if (s >= 4) t.textContent = `Waiting for ${hostOf(server()) || 'the server'} ${what}. ${s} seconds so far; a busy server can take up to a minute.`; }, 1000); return box; };

  // ---------- picking a server: never chosen for anyone ----------
  function serverCard(why) {
    if (!service.st.snap) return h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: "Scope's service isn't answering" })), h('p', { class: 'dim', text: `${service.st.err || 'No report yet.'} Reach needs it to look packets up.` }), h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { await service.load(); if (alive()) paint(); }, text: 'Try again' }));
    const msg = h('p', { class: 'fine' }), sn = service.st.snap?.network?.settings;
    const pick = async (s, b) => {
      b.disabled = true; msg.textContent = 'Saving…';
      try { await saveConfig({ net_source: 'corescope', net_url: s.url, net_regions: [] }); msg.textContent = `Set to ${s.name}. The service restarts; this takes about 10 seconds.`; for (let i = 0; i < 20 && alive(); i++) { await wait(1500); await service.load(); if (server()) { paint(); return; } } b.disabled = false; msg.textContent = "Saved, but the service hasn't come back yet. Check it on the Plugins page."; }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; b.disabled = false; }
    };
    return h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Pick a server for your area' })),
      h('p', { class: 'dim', text: why }),
      h('div', { class: 'rchips' }, SERVERS.map((s) => h('button', { class: 'rchip on', type: 'button', onclick: (e) => pick(s, e.currentTarget) }, h('b', { text: s.area }), h('span', { text: s.name }), h('small', { text: hostOf(s.url) })))),
      h('p', { class: 'fine', text: `These are public servers run by local mesh groups. Reach only reads from them.${sn?.net_source === 'mqtt' ? ' Picking one replaces your MQTT broker on the Network page.' : ''}` }),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => go('network'), text: 'Use another CoreScope address' }), msg);
  }

  // ---------- the packet log ----------
  async function loadPackets(force) {
    if (!S.packets || force || Date.now() - (S.readAt || 0) > 600000) {      // read again after a while: the live feed only holds so many
      const l = await api('/api/recent_packets?limit=1000', { timeout: 30000 });
      S.packets = Array.isArray(l) ? l : []; S.readAt = Date.now();
    }
    const has = new Set(S.packets.map((p) => `${p.packet_hash}|${p.timestamp}`));
    S.packets = [...feed.state.packets.filter((p) => !has.has(`${p.packet_hash}|${p.timestamp}`)), ...S.packets].slice(0, 2500);
    const near = home();
    S.log = sentLog(S.packets, self.key).map((e) => {
      const to = e.next.map((n) => { const r = follow({ reports: [{ o: '', n: '', s: null, p: [n.code] }], look: look(null), at: near }).hops[0]; return { ...n, name: r?.name.trim() || n.code, guess: r?.guess !== false, km: r ? kmBetween(near, r) : null }; });
      const kms = to.filter((x) => x.km != null).map((x) => x.km);
      return { ...e, to, km: kms.length ? Math.max(...kms) : null };
    });
  }
  const own = (hash) => { const H = hash.toUpperCase(); return [...(S.packets || []), ...feed.state.packets].filter((p) => String(p.packet_hash || '').toUpperCase().slice(0, 16) === H && !(p.transmitted && p.original_path == null)); };
  const localReports = (hash) => own(hash).map((p) => ({ o: 'ME', n: home().name, s: p.snr ?? null, p: p.route === 0 || p.route === 1 ? pathOf(p.original_path) : [] }));

  // server's answer (or none) + what this repeater heard -> the drawing's data
  function build(hash, pk, { target = null } = {}) {
    const obs = pk?.observers || {}, key8 = self.key.toUpperCase();
    const mineKey = key8.length >= 8 ? (pk?.reports || []).find((r) => r.o.startsWith(key8))?.o : null;
    const isSelf = target && key8.length >= 8 && target.key?.toUpperCase().startsWith(key8);
    const f = follow({ reports: [...(pk?.reports || []), ...localReports(hash).map((r) => ({ ...r, o: mineKey || 'ME' }))], look: look(pk?.places), me: self.key, at: home(), origin: pk?.origin || target,
      seen: (o) => (o === 'ME' || o === mineKey ? { ...home(), region: obs[o]?.[0] } : obs[o] ? { region: obs[o][0], lat: obs[o][1], lon: obs[o][2] } : null) });
    // your own repeater isn't one of the observers it reached
    if (pk || isSelf) { f.observers = f.observers.filter((o) => o.key !== 'ME' && o.key !== mineKey); f.via = f.observers.filter((o) => o.via).length; }
    if (isSelf) f.direct = f.direct.filter((d) => d.name !== home().name);
    f.origin = pk?.origin || target;
    return f;
  }

  // ---------- the replay ----------
  function stage(f, { ref, auto = true } = {}) {
    map?.destroy();
    if (!f.hops.length && !f.observers.length) return h('div', { class: 'empty big', text: 'No route to draw for this packet yet.' });
    const nums = ['repeaters carried it', 'observers heard it', `${prefs.get('units') === 'km' ? 'km' : 'miles'}, farthest`, 'hops'].map((t) => { const b = h('b', { text: '0' }); return [b, h('div', null, b, h('span', { text: t }))]; });
    const play = h('button', { class: 'btn primary', type: 'button', onclick: () => map.play() }), range = h('input', { type: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Replay position', oninput: () => map.seek(range.value / 1000) });
    const chips = h('ol', { class: 'rp-hops' }), line2 = h('p', { class: 'dim' });
    const at = placed(ref) ? ref : home(), u = prefs.get('units') === 'km' ? 1 : 0.621371;
    const sorted = [...f.observers].sort((a, b) => (b.km ?? -1) - (a.km ?? -1));
    const sel = h('select', { class: 'select', 'aria-label': 'Who heard it', onchange: () => pick(sorted[sel.value]) }, sorted.map((o, i) => h('option', { value: i, text: [o.name, o.km == null ? 'no location' : dist(o.km), o.region].filter(Boolean).join(' · ') })));
    function pick(o) {
      if (!o) return;
      sel.value = sorted.indexOf(o);
      const c = o.via || o.path, mi = f.mine ? c.indexOf(f.mine.code) : -1, after = c.length - 1 - mi;
      line2.textContent = f.own ? (c.length ? `${plural(c.length, 'repeater')} carried it there from you.` : 'It heard you directly.') : !c.length ? 'Heard straight from the sender.' : mi >= 0 ? after ? `${plural(after, 'repeater')} after yours carried it there.` : 'It heard your repeater directly.' : `${plural(c.length, 'repeater')} carried it there. This route didn't use yours.`;
      let was = placed(f.origin) ? f.origin : null;
      clear(chips).append(...c.map((k) => { const n = f.by.get(k) || { code: k, guess: true }, d = kmBetween(was, n); was = n; return h('li', { class: `${n.me ? 'me' : ''}${n.guess ? ' q' : ''}`, title: n.guess ? `${k}: more than one repeater could have this code` : k }, n.me ? home().name : n.name || k, h('small', { text: d == null ? (n.guess && !n.name ? 'unknown repeater' : '') : `${dist(d)} hop` })); }),
        h('li', { class: 'end' }, o.name, h('small', { text: 'observer' })));
      map.pick(o);
    }
    map = replayMap({ f, ref: at, onPick: pick, onStep: (t, last, on) => {
      const ob = f.observers.filter((o) => t >= o.path.length + 1), k = Math.max(0, ...ob.map((o) => o.km || 0), ...f.hops.filter((n) => t >= n.d && !n.guess).map((n) => kmBetween(placed(f.origin) ? f.origin : at, n) || 0));
      [f.hops.filter((n) => t >= n.d).length, ob.length, Math.round(k * u), Math.max(0, Math.min(f.depth, Math.floor(t)))].forEach((v, i) => { nums[i][0].textContent = i === 2 && !k ? '–' : num(v); });
      range.value = (t / last) * 1000; clear(play).append(icon(on ? 'pause' : 'play', 16), on ? 'Pause' : t >= last ? 'Replay' : 'Play');
    } });
    const m = map; requestAnimationFrame(() => { if (m.isConnected) { if (auto) m.play(true); else m.seek(1); } });
    const out = h('div', { class: 'rp-box' }, h('div', { class: 'rp-stage' }, map, h('div', { class: 'rp-nums' }, nums.map((x) => x[1]))),
      h('div', { class: 'rp-ctl' }, play, range),
      f.observers.length ? h('div', { class: 'rp-route' }, h('div', null, h('label', { class: 'fine' }, 'Who heard it', sel), line2), chips) : null,
      h('p', { class: 'fine', text: `Routes are real and slowed down to watch. ${f.hops.some((n) => n.guess) ? 'A dashed line or box is a likely guess: that short code fits more than one repeater. ' : ''}Counts are the least it did: a node that heard it but didn't repeat or report it can't show up.` }));
    if (sorted.length) pick(sorted.find((o) => o.via) || sorted[0]);
    return out;
  }

  // ---------- follow a packet ----------
  function followTab(box) {
    const my = token, view = h('section', { class: 'card glass' }), list = h('div', { class: 'ptable scroll' });
    const q = h('input', { class: 'search', placeholder: '16-character hash', maxlength: 16, 'aria-label': 'Packet hash' });
    const show = async (hash, force) => {
      S.hash = hash; paintList();
      const title = (t) => h('header', { class: 'card-h' }, h('h3', { text: t }), h('span', { class: 'mono dim', text: hash.toUpperCase() }));
      const draw = (pk, note) => {
        const sent = S.log.find((e) => e.hash.toLowerCase() === hash), f = build(hash, pk); f.own = !!sent?.own;
        if (pk) { noteHeard(hash, { hops: f.hops.length, obs: f.observers.length, all: true }); paintList(); }
        const kind = pk ? pk.type : own(hash)[0]?.type;
        const when = pk?.t ? Date.parse(pk.t) / 1000 : own(hash).at(-1)?.timestamp;
        clear(view).append(title(`${kind == null || kind < 0 ? 'Packet' : typeName(kind)}${when ? ` · ${clock(when)}` : ''}`),
          f.own && (f.observers.length || f.hops.length) ? h('p', { class: 'lead', text: pk ? `You sent this. ${plural(f.observers.length, 'observer')} heard it.` : `You sent this. Your repeater heard ${plural(sent.to.length, 'repeater')} pick it up from you.` }) :
            f.mine && f.observers.length ? h('p', { class: 'lead', text: pk ? `${f.via} of ${plural(f.observers.length, 'observer')} got it by a route through your repeater${f.regions.length > 1 ? `, across ${f.regions.length} regions` : ''}.` : `Your repeater heard ${plural(f.hops.filter((n) => n.up?.me).length, 'repeater')} pick it up from you.` }) : pk ? h('p', { class: 'lead', text: sent ? 'Your repeater sent this on, but every report took another route.' : 'No report shows this one going through your repeater.' }) : '',
          note || '', pk && !pk.flood ? h('p', { class: 'fine', text: "This packet was sent along a set route, so it doesn't list who carried it. Only the observers are shown." }) : '', stage(f));
      };
      const c = S.done.get(hash);
      if (c && !force && Date.now() - c.at < 60000) return draw(c.pk);
      if (!server()) return draw(null);
      clear(view).append(title('Looking it up'), waiting('to look up this packet'));
      try {
        const r = await ask('packet', { hash }, { live: () => alive() && token === my && S.hash === hash });
        if (!r || token !== my || S.hash !== hash) return;
        S.done.set(hash, { pk: r.packet, at: Date.now() }); if (S.done.size > 30) S.done.delete(S.done.keys().next().value);
        draw(r.packet);
      } catch (e) { if (token === my && S.hash === hash && alive()) draw(null, errBox(`${e.message} Showing only what your repeater heard.`, () => show(hash, true))); }
    };
    function paintList() {
      const rows = S.log.slice(0, 60);
      clear(list).append(...(rows.length ? rows.map((e) => h('button', { class: `prow rc-row${e.hash.toLowerCase() === S.hash ? ' on' : ''}`, type: 'button', onclick: () => show(e.hash.toLowerCase()) },
        h('span', { class: 'mono dim', text: clock(e.t, false) }), h('span', null, h('span', { class: `tag k-${PAYLOAD_KEY[e.type] || 'raw'}`, text: typeName(e.type) })), words(e, e.to.length ? [echoes(e.to.length)] : []))) : [h('div', { class: 'empty', text: 'Nothing passed on yet. Packets show here as your repeater sends them.' })]));
    }
    const goHash = () => { const v = q.value.trim().toLowerCase(); if (/^[0-9a-f]{16}$/.test(v)) show(v); else { q.focus(); q.select(); } };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') goHash(); });
    box.append(h('div', { class: 'rc-grid' }, view, h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Packets you sent on' }), h('span', { class: 'muted', text: 'Tap one to follow it' })),
      h('div', { class: 'row gap' }, q, h('button', { class: 'btn ghost', type: 'button', onclick: goHash, text: 'Follow' })), list,
      h('p', { class: 'fine', text: 'An echo is your repeater hearing another one pass your packet on. "Not heard back" is normal and doesn\'t mean it was lost: tap it to see who got it.' }))));
    clear(view).append(h('div', { class: 'skel' }));
    loadPackets().then(() => {
      if (token !== my) return;
      paintList();
      const now = Date.now() / 1000, best = S.log.find((e) => e.to.length && now - e.t > 20) || S.log[0], h0 = S.hash || best?.hash.toLowerCase();
      if (h0) show(h0); else clear(view).append(h('div', { class: 'empty big', text: 'Nothing to follow yet. As soon as your repeater passes a packet on, you can follow it here.' }));
    }).catch((e) => { if (token === my) clear(view).append(errBox(e.message, paint)); });
    const first = setInterval(() => { const on = list.querySelector('.on'); if (on) { clearInterval(first); list.scrollTop = on.offsetTop - list.offsetTop - 80; } }, 200);
    if (!server()) box.append(serverCard('Without a server, Reach shows what your own repeater hears: who picked up its packets directly. A server adds the full trip, as reported by observers across your region.'));
    let t = 0; const un = feed.on('packet', () => { clearTimeout(t); t = setTimeout(() => { if (token === my) loadPackets().then(paintList).catch(() => {}); }, 3000); });
    return () => { un(); clearTimeout(t); clearInterval(first); };
  }

  // ---------- test a node ----------
  const TKEY = 'hoptics.scope.reach.tests';
  const past = () => { try { const o = JSON.parse(localStorage.getItem(TKEY) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } };
  const remember = (name, x) => { const o = past(), l = Array.isArray(o[name]) ? o[name] : []; delete o[name]; o[name] = [...l, x].slice(-8); const keys = Object.keys(o); while (keys.length > 20) delete o[keys.shift()]; try { localStorage.setItem(TKEY, JSON.stringify(o)); } catch { /* storage may be blocked */ } };
  function testTab(box) {
    const my = token, me = home();
    let mode = S.target || 'self', run = 0;
    const seg = h('div', { class: 'seg' }), form = h('div'), out = h('div', { class: 'view' }), names = h('datalist', { id: 'rc-names' }, known.slice(0, 400).map((n) => h('option', { value: n.name })));
    const q = h('input', { class: 'search', list: 'rc-names', maxlength: 64, placeholder: 'Its name, or the start of its key', 'aria-label': 'Node name or key' });
    const start = h('button', { class: 'btn primary', type: 'button', onclick: () => begin() });
    const paintForm = () => {
      clear(seg).append(...[['self', 'This repeater'], ['other', 'Another node']].map(([v, l]) => h('button', { type: 'button', class: mode === v ? 'on' : '', text: l, onclick: () => { mode = S.target = v; paintForm(); } })));
      clear(start).append(mode === 'self' ? 'Send one advert and listen' : 'Start listening');
      clear(form).append(mode === 'self' ? h('p', { class: 'dim', text: `Sends one flood advert from ${me.name}, then watches who picks it up.` }) : h('div', { class: 'rc-form' }, h('p', { class: 'dim', text: 'Any MeshCore node: a new repeater, a handheld, a friend\'s. Type its name exactly as you set it, even if it has never been on the air.' }), q, names));
    };
    async function begin(pick) {
      const no = ++run, live = () => alive() && token === my && run === no, typed = q.value.trim();
      const self1 = mode === 'self';
      if (!self1 && !pick && typed.length < 2) { q.focus(); return; }
      const same = known.filter((n) => n.name.toLowerCase() === typed.toLowerCase() || n.pk.toLowerCase() === typed.toLowerCase());
      const target = self1 ? { name: me.name, key: self.key.toLowerCase(), lat: me.lat, lon: me.lon } : pick || (same.length === 1 ? { name: same[0].name, key: same[0].pk.toLowerCase(), lat: same[0].lat, lon: same[0].lon } : { name: typed, key: '', lat: null, lon: null });
      const t0 = Date.now() / 1000 - 1, state = { r: null, hash: '', sent: false, end: Date.now() + 120000, note: '' };
      const status = h('div'), result = h('div', { class: 'view' }), stop = h('button', { class: 'btn ghost sm', type: 'button', text: 'Stop', onclick: () => { run += 1; un(); clearInterval(tm); if (server()) ask('stop', {}, { secs: 2 }).catch(() => {}); finish(); } });
      start.disabled = true; clear(out).append(status, result);
      // this repeater's own ears: an advert from that key or name (its own come back as echoes)
      const un = feed.on('packet', (p) => {
        if (p.type !== 4 || state.hash || p.timestamp < t0) return;
        const a = readAdvert(p.payload);
        if (a && (target.key ? a.key.startsWith(target.key) : a.name.toLowerCase() === target.name.toLowerCase())) { state.hash = String(p.packet_hash).toLowerCase().slice(0, 16); if (!target.key) Object.assign(target, a); state.end = Math.min(state.end, Date.now() + 45000); show(); }
      });
      const advert = async () => {
        if (!self1 || state.sent) return;
        state.sent = true;
        const r = await chat.onAir('flood', () => { state.out = true; return api('/api/send_advert', { method: 'POST', body: { mode: 'flood' }, timeout: 15000 }); }, { still: live });
        if (!r.sent) {                     // held back by the shared cooldown: end this test and say why
          if (!live()) return;
          run += 1; un(); clearInterval(tm); if (server()) ask('stop', {}, { secs: 2 }).catch(() => {});
          start.disabled = false; clear(status); clear(result).append(errBox(r.text, () => begin(pick))); return;
        }
        if (!r.ok) state.note = `openHop didn't confirm the advert: ${r.text}`;
        show();
      };
      const facts = () => {
        const hash = state.r?.packet?.hash || state.hash; if (!hash) return null;
        const o = state.r?.node || state.r?.packet?.origin, tg = { ...target, ...(o ? { name: o.name || target.name, key: o.key, ...(placed(o) ? { lat: o.lat, lon: o.lon } : {}) } : {}) };
        if (!placed(tg)) { tg.lat = null; tg.lon = null; }
        const f = build(hash, state.r?.packet || null, { target: tg }), lr = self1 ? [] : localReports(hash).sort((a, b) => a.p.length - b.p.length || (b.s ?? -99) - (a.s ?? -99));
        // your repeater is one of the listeners: count it once, as "local"
        if (lr.length) f.direct = f.direct.filter((d) => d.name !== me.name);
        return { f, tg, local: lr.length ? { snr: lr[0].s, hops: lr[0].p.length } : null };
      };
      const beside = (x) => x.f.direct.filter((d) => d.km != null && d.km < 0.25).length;      // about 800 feet: your own other boards
      let sig = '';
      function show(done = false) {
        if (!live() && !done) return;
        const x = facts(), left = Math.max(0, Math.round((state.end - Date.now()) / 1000));
        clear(status).append(done ? '' : h('div', { class: `verdict t-${x ? 'good' : 'c1'}` }, h('b', { text: x ? 'Heard it. Collecting reports…' : self1 ? (state.out ? 'Advert sent. Listening…' : 'Getting ready…') : `Listening. Now send a flood advert from ${target.name}` }),
          h('p', { text: `${self1 || x ? '' : 'In the MeshCore app: Advert, then Flood. '}${left} seconds left.${state.note ? ` ${state.note}` : ''}` }), stop));
        if (!x) return;
        const s = JSON.stringify([x.f.hops.length, x.f.observers.length, x.local, done]); if (s === sig) return; sig = s;
        const ln = testLine(x.f, x.local, beside(x)), v = testVerdict(x.f, { sf: sf(), local: x.local, server: !!server(), beside: beside(x) }), prev = (past()[x.tg.name] || []).at(done ? -2 : -1);
        if (!done && v.tone === 'bad') return;      // no report yet isn't an answer yet
        const vs = (k, unit) => { if (!prev || typeof prev[k] !== 'number' || ln[k] == null) return ''; const d = ln[k] - prev[k]; const t = unit ? dist(Math.abs(d)) : num(Math.abs(d)); return Math.abs(d) < (unit ? 0.2 : 1) ? ' (same as last time)' : ` (${t} ${d > 0 ? 'more' : 'less'} than last time)`; };
        const near = [...x.f.direct, ...(x.local?.hops === 0 ? [{ name: me.name, km: kmBetween(x.tg, me), guess: false, snr: x.local.snr }] : [])].sort((a, b) => (b.km ?? -1) - (a.km ?? -1));
        clear(result).append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: x.tg.name || 'Node test' }), h('span', { class: 'muted', text: done ? `Tested ${clock(Date.now() / 1000)}` : 'So far' })),
          h('div', { class: `verdict t-${v.tone}` }, h('b', { text: v.title }), h('ul', null, [`Heard directly by ${num(ln.direct)}${vs('direct')}${beside(x) ? `, plus ${num(beside(x))} right next to it` : ''}`, `${plural(ln.repeats, 'repeater')} passed it on${vs('repeats')}`, server() ? `${plural(ln.observers, 'observer')} reported it${vs('observers')}` : null, ln.km != null ? `Farthest: ${dist(ln.km)}${vs('km', true)}` : 'Distances need a location set on the node'].filter(Boolean).map((t) => h('li', { text: t })))),
          v.tips.length ? h('div', { class: 'sub' }, h('h4', { text: 'What to try' }), h('ul', { class: 'checks' }, v.tips.map((t) => h('li', { text: t })))) : null,
          near.length ? h('div', { class: 'sub' }, h('h4', { text: 'Heard it directly' }), h('div', { class: 'ptable' }, near.slice(0, 40).map((d) => h('div', { class: 'prow rc-near' }, h('span', { text: `${d.name}${d.guess ? ' (likely)' : ''}` }), h('span', { class: 'mono dim', text: d.km == null ? '' : dist(d.km) }), h('span', { class: 'mono', text: d.snr == null ? 'repeated it' : `${num(d.snr, 1)} dB` }))))) : null,
          h('p', { class: 'fine', text: 'Repeaters on MeshCore 1.16 and newer stop passing adverts on after 8 hops unless their owner changes it, so this shows local reach. For the full distance, send a channel message and follow it.' })),
        done ? h('section', { class: 'card glass' }, stage(x.f, { ref: x.tg })) : '');
      }
      function finish(err) {
        start.disabled = false; clear(status);
        if (err && !facts()) { clear(result).append(errBox(err, () => begin(pick))); return; }
        const x = facts(), v = x ? null : testVerdict(null, { sf: sf(), server: !!server() });
        if (!x) { clear(result).append(h('div', { class: `verdict t-${v.tone}` }, h('b', { text: v.title }), h('ul', null, v.tips.map((t) => h('li', { text: t }))))); if (!alive()) return; return; }
        remember(x.tg.name, { t: Math.round(Date.now() / 1000), ...testLine(x.f, x.local, beside(x)) }); sig = ''; show(true);
      }
      const tm = setInterval(() => { if (!live()) { un(); clearInterval(tm); return; } show(); if (!server() && Date.now() > state.end) { un(); clearInterval(tm); finish(); } }, 1000);
      show();
      if (!server()) { await advert(); return; }
      try {
        const r = await ask('test', target.key.length === 64 ? { key: target.key } : { q: (target.key || target.name).slice(0, 40) }, { secs: 200, live, step: (r1) => { state.r = r1; if (r1.until) state.end = r1.until * 1000; state.note = r1.note || ''; if (r1.state) advert(); show(); } });
        if (!live() || !r) return;
        un(); clearInterval(tm);
        if (r.choose) {
          start.disabled = false; clear(status);
          clear(result).append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Which one is it?' })), h('div', { class: 'ptable' }, r.choose.map((n) => h('button', { class: 'prow rc-near', type: 'button', onclick: () => begin(n) }, h('span', { text: n.name || 'No name' }), h('span', { class: 'mono dim', text: n.key.slice(0, 8) }), h('span', { class: 'dim', text: n.last ? `seen ${ago(Date.parse(n.last) / 1000)}` : '' }))))));
          return;
        }
        finish();
      } catch (e) { if (live()) { un(); clearInterval(tm); finish(e.message); } }
    }
    // before the first test: what the answer will hold, and how past tests went
    const intro = () => {
      const old = Object.entries(past()).map(([name, l]) => [name, Array.isArray(l) ? l.at(-1) : null]).filter(([, x]) => x && Number.isFinite(x.t)).sort((a, b) => b[1].t - a[1].t).slice(0, 5);
      clear(out).append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: "What you'll get" })),
        h('div', { class: 'rc-get' }, [['A plain answer', 'Working well, getting out, barely getting out, or nobody heard it, and what to try next.'], ['Who heard it', 'Every radio that heard it directly, with distance and signal.'], ['How far it went', 'The repeaters that passed it on, replayed on the map.'], ['Better or worse', 'Change the antenna or the spot, test again, and see the difference.']].map(([t, d]) => h('div', null, h('b', { text: t }), h('span', { text: d })))),
        h('p', { class: 'fine', text: 'It takes up to 2 minutes, and sends at most one advert.' })),
        old.length ? h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Last tests' }), h('span', { class: 'muted', text: 'Kept in this browser' })), h('div', { class: 'ptable' }, old.map(([name, x]) => h('div', { class: 'prow rc-old' }, h('span', { text: name }), h('span', { class: 'dim', text: ago(x.t) }), h('span', { text: `${num(x.direct)} direct · ${plural(+x.repeats || 0, 'repeater')}${Number.isFinite(x.km) ? ` · ${dist(x.km)}` : ''}` }))))) : '');
    };
    paintForm(); intro();
    box.append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Is this node getting out?' }), seg), form, h('div', { class: 'row gap rc-go' }, start)), out);
    if (!server()) box.append(serverCard('Without a server, a test only shows what your own repeater hears. A server shows everyone who heard the node.'));
    return () => { run += 1; };
  }

  // ---------- who hears you ----------
  async function whoAmI(live) {
    if (self.full) return self.full;
    const r = await ask('find', { q: self.key.length >= 8 ? self.key : home().name }, { live });
    const m = (r?.nodes || []).filter((n) => n.key.startsWith(self.key.toLowerCase()) && (self.key.length >= 8 || n.name === home().name));
    if (m.length !== 1) throw new Error("This server doesn't know your repeater yet. It will once an observer has heard its advert.");
    return (self.full = m[0]);
  }
  function linksTab(box) {
    const my = token, live = () => alive() && token === my, view = h('div', { class: 'view' });
    if (!server()) { box.append(serverCard('This page needs a server: it counts what observers across your region reported over the last few days.')); return null; }
    const q = h('input', { class: 'search', maxlength: 40, placeholder: 'Another node\'s name', 'aria-label': 'Node name' });
    const load = async (node, force) => {
      clear(view).append(waiting('to add up the links'));
      try {
        const n = node || await whoAmI(live); if (!n) return;
        let c = S.links.get(n.key);
        if (!c || force || Date.now() - c.at > 600000) { const r = await ask('links', { key: n.key }, { live, secs: 60 }); if (!r) return; c = { r, at: Date.now() }; S.links.set(n.key, c); }
        if (live()) draw(n, c.r, !node);
      } catch (e) { if (live()) clear(view).append(errBox(e.message, () => load(node, true))); }
    };
    const find = async () => {
      const v = q.value.trim(); if (v.length < 2) { q.focus(); return; }
      clear(view).append(waiting('to find that node'));
      try { const r = await ask('find', { q: v }, { live }); if (!r || !live()) return; if (r.nodes.length === 1) { load(r.nodes[0]); return; }
        clear(view).append(h('section', { class: 'card glass' }, r.nodes.length ? h('div', { class: 'ptable' }, r.nodes.map((n) => h('button', { class: 'prow rc-near', type: 'button', onclick: () => load(n) }, h('span', { text: n.name || 'No name' }), h('span', { class: 'mono dim', text: n.key.slice(0, 8) }), h('span', { class: 'dim', text: n.role })))) : h('div', { class: 'empty', text: 'No node with that name on this server.' })));
      } catch (e) { if (live()) clear(view).append(errBox(e.message, find)); }
    };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') find(); });
    function draw(n, r, mine) {
      const at = placed(n) ? n : mine ? home() : null, L = r.links.map((l) => ({ ...l, km: kmBetween(at, l) })), who = mine ? 'you' : n.name;
      const far = L.filter((l) => l.they && l.km != null).sort((a, b) => b.km - a.km)[0], top = Math.max(10, ...L.map((l) => Math.max(l.we, l.they)));
      const w = (v) => ({ width: `${v ? Math.max(1.5, (v / top) * 66) : 0}%` });
      const lk = (l) => { const quiet = l.obs && !l.we && l.they, odd = !quiet && Math.max(l.we, l.they) >= 20 && Math.max(l.we, l.they) >= 5 * Math.max(1, Math.min(l.we, l.they)); return h('div', { class: 'rc-lk' }, h('div', { class: 'l' }, h('i', { style: w(l.they) }), num(l.they)), h('div', { class: `n${odd ? ' t-warn' : ''}` }, l.name || l.key, h('small', { text: `${quiet ? 'observer · ' : ''}${l.km == null ? 'no location' : dist(l.km)}` })), h('div', { class: 'r' }, quiet ? h('span', { class: 'rc-none', title: 'An observer that reports what it hears. No repeat from it was seen in this time, so there is nothing to count.', text: 'listening only' }) : [h('i', { style: w(l.we) }), num(l.we)])); };
      clear(view).append(
        r.known ? '' : h('div', { class: 'verdict t-warn' }, h('b', { text: "This node's path code isn't unique here" }), h('p', { text: 'Its links can\'t be told apart from another node\'s, so none are counted.' })),
        minis([['Links', num(L.length + r.more)], ['Both ways', num(L.filter((l) => l.we && l.they).length)], ['Farthest that heard', far ? dist(far.km) : '—'], ['Observers in range', num(r.direct.length)]]),
        h('div', { class: 'rc-two' }, h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: r.days === 1 ? 'Last 24 hours' : `Last ${r.days} days` }), h('span', { class: 'muted', text: r.partial ? 'Busy node: a partial count' : hostOf(server()) })),
          h('div', { class: 'rc-lk head' }, h('div', { class: 'l', text: `They heard ${who}` }), h('div', { class: 'n', text: 'Repeater' }), h('div', { class: 'r', text: mine ? 'You heard them' : 'It heard them' })),
          h('div', { class: 'rc-links scroll' }, L.length ? L.map(lk) : h('div', { class: 'empty', text: 'No links reported yet.' })),
          h('p', { class: 'fine', text: "Listening only: an observer that wasn't seen repeating anything in this time, so there's nothing to hear back. Orange: one side is heard at least five times more than the other. That's a place to look, not proof of a fault, because traffic doesn't flow evenly." })),
        h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Which way the signal gets out' })), at ? rose(L, at) : h('div', { class: 'empty', text: 'Needs a location set on the node.' }),
          h('p', { class: 'fine', text: 'The farthest repeater that heard it directly, by direction. A short wedge can mean blocked terrain, or just no repeaters out there.' }))));
    }
    box.append(h('div', { class: 'row gap' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => load(null), text: 'My repeater' }), q, h('button', { class: 'btn ghost', type: 'button', onclick: find, text: 'Check' })), view);
    load(null); return null;
  }
  function rose(L, at) {
    const sec = Array(16).fill(null), km = prefs.get('units') === 'km', u = km ? 1 : 0.621371;
    for (const l of L) if (l.they && l.km != null) { const i = Math.round(bearing(at, l) / 22.5) % 16; if (!sec[i] || l.km > sec[i].km) sec[i] = l; }
    const max = Math.max(1, ...sec.map((l) => (l ? l.km * u : 0))), step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => max / s <= 4) || 1000, top = Math.ceil(max / step) * step, k = 145 / top;
    const pt = (r, a) => [180 + r * Math.sin(a * Math.PI / 180), 180 - r * Math.cos(a * Math.PI / 180)].map((v) => v.toFixed(1));
    const s = h('svg', { class: 'rc-rose', viewBox: '0 0 360 360', role: 'img', 'aria-label': 'Farthest direct reach by direction' });
    for (let r = step; r <= top; r += step) s.append(h('circle', { cx: 180, cy: 180, r: r * k, class: 'ring' }), h('text', { x: 184, y: 180 + r * k - 4, text: `${r} ${km ? 'km' : 'mi'}` }));
    sec.forEach((l, i) => { if (!l) return; const r = Math.max(4, l.km * u * k), a = i * 22.5; s.append(h('path', { d: `M180 180L${pt(r, a - 10).join(' ')}A${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${pt(r, a + 10).join(' ')}Z`, class: 'wedge' }, h('title', { text: `${compass(a)}: ${l.name || l.key}, ${dist(l.km)}` }))); });
    ['N', 'E', 'S', 'W'].forEach((t, i) => { const [x, y] = pt(166, i * 90); s.append(h('text', { x, y: +y + 5, class: 'dir', 'text-anchor': 'middle', text: t })); });
    return s;
  }

  // ---------- everything you've sent ----------
  function logTab(box) {
    const my = token, view = h('div', { class: 'view' }); box.append(view);
    const csv = () => {
      const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s) && isNaN(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };   // names come from the mesh: never let one run as a formula
      const rows = [['time_utc', 'packet', 'type', 'picked_up_by', 'count', 'farthest_km'], ...S.log.map((e) => [new Date(e.t * 1000).toISOString(), e.hash, typeName(e.type), e.to.map((x) => x.name).join('; '), e.to.length, e.km == null ? '' : e.km.toFixed(1)])];
      const a = h('a', { href: URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })), download: 'hoptics-reach-log.csv' }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
    const draw = () => {
      if (token !== my) return;
      const L = S.log, got = L.filter((e) => e.to.length), far = [...got].filter((e) => e.km != null).sort((a, b) => b.km - a.km)[0], tally = new Map();
      got.forEach((e) => e.to.forEach((x) => { const t = tally.get(x.name) || { ...x, c: 0 }; t.c += 1; t.guess = t.guess && x.guess; tally.set(x.name, t); }));
      const who = [...tally.values()].sort((a, b) => b.c - a.c).slice(0, 8), top = who[0]?.c || 1;
      const list = view.querySelector('.scroll'), y = list?.scrollTop || 0, rows = S.only ? got : L;
      clear(view).append(minis([['Flood packets sent', num(L.length)], ['Heard back', L.length ? `${Math.round((got.length / L.length) * 100)}%` : '—'], ['Echoes each time', got.length ? num(got.reduce((a, e) => a + e.to.length, 0) / got.length, 1) : '—'], ['Farthest echo', far ? dist(far.km) : '—']]),
        h('div', { class: 'rc-two' }, h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: L.length ? `Since ${clock(L.at(-1).t, false)}` : 'Sent packets' }), h('div', { class: 'row gap' }, h('div', { class: 'seg' }, [[false, 'All'], [true, 'Heard back']].map(([v, l]) => h('button', { type: 'button', class: !!S.only === v ? 'on' : '', 'aria-pressed': String(!!S.only === v), text: l, onclick: () => { S.only = v; draw(); } }))), h('button', { class: 'btn ghost sm', type: 'button', disabled: !L.length, onclick: csv, text: 'Download CSV' }))),
          h('div', { class: 'ptable scroll rc-log' }, rows.length ? rows.slice(0, 300).map((e) => h('button', { class: 'prow rc-tx', type: 'button', onclick: () => { S.hash = e.hash.toLowerCase(); S.tab = 'follow'; paint(); } },
            h('span', { class: 'mono dim', text: clock(e.t) }), h('span', null, h('span', { class: `tag k-${PAYLOAD_KEY[e.type] || 'raw'}`, text: typeName(e.type) })), words(e, e.to.map((x) => x.name + (x.guess ? '?' : ''))), h('span', { class: 'mono', text: e.km == null ? '' : dist(e.km) }))) : h('div', { class: 'empty', text: L.length ? 'No echoes heard yet.' : 'Nothing sent yet.' }))),
        h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Who echoes you most' })), who.length ? h('div', { class: 'rc-who' }, who.map((x) => h('div', null, h('span', { text: x.name + (x.guess ? '?' : '') }), h('span', { class: 'mono dim', text: `${num(x.c)} · ${x.km == null ? 'no location' : dist(x.km)}` }), h('i', { style: { width: `${(x.c / top) * 100}%` } })))) : h('div', { class: 'empty', text: 'No echoes yet.' }),
          h('p', { class: 'fine', text: 'From your repeater\'s own log, no server needed: it hears the next repeater pass your packet on. "Not heard back" doesn\'t mean nobody got it, only that your repeater didn\'t hear it repeated. A ? marks a likely guess: more than one repeater could have that code.' }))));
      const l2 = view.querySelector('.scroll'); if (l2) l2.scrollTop = y;
    };
    view.append(h('div', { class: 'skel' }));
    loadPackets(true).then(draw).catch((e) => clear(view).append(errBox(e.message, paint)));
    const t = setInterval(() => { if (document.visibilityState === 'visible') loadPackets().then(draw).catch(() => {}); }, 15000);
    return () => clearInterval(t);
  }

  // ---------- trace a route: one packet along an exact path, and the signal at every step ----------
  function traceTab(box) {
    const my = token, live = () => alive() && token === my, mode = stats()?.config?.mesh?.path_hash_mode, size = traceBytes(mode);
    const reps = known.filter((n) => n.repeater && /^[0-9a-f]{64}$/i.test(n.pk)), direct = reps.filter((n) => n.zero).sort((a, b) => (b.lately - a.lately) || (b.snr ?? -99) - (a.snr ?? -99));
    const code = (n) => n.pk.slice(0, size * 2).toUpperCase(), nameOf = (c) => (self.key.toUpperCase().startsWith(c) || c === S.meCode ? home().name : route.find((n) => code(n) === c)?.name.trim() || c);
    let route = (S.route || []).map((pk) => reps.find((n) => n.pk === pk)).filter(Boolean), busy = false;
    const q = h('input', { class: 'search', list: 'rc-reps', maxlength: 64, placeholder: 'Repeater name', 'aria-label': 'Repeater to add' }), names = h('datalist', { id: 'rc-reps' }, reps.slice(0, 500).map((n) => h('option', { value: n.name })));
    const chips = h('div', { class: 'chips' }), quick = h('div', { class: 'chips' }), out = h('div', { class: 'view' }), msg = h('p', { class: 'fine', role: 'status' });
    const go1 = h('button', { class: 'btn primary', type: 'button', onclick: () => send(), text: 'Send one trace' });
    const add = (n) => { if (!n || route.length >= 6) { msg.textContent = n ? 'Six repeaters is the most for one trace.' : ''; return; } if (route.at(-1) === n) return; msg.textContent = ''; route.push(n); draw(); };
    const typed = () => { const v = q.value.trim().toLowerCase(); if (!v) return; const m = reps.filter((n) => n.name.trim().toLowerCase() === v || (v.length >= 4 && n.pk.toLowerCase().startsWith(v))); if (m.length === 1) { q.value = ''; add(m[0]); } else msg.textContent = m.length ? 'More than one repeater has that name. Type the start of its key instead.' : "Your repeater hasn't heard a repeater with that name."; };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') typed(); });
    function draw() {
      S.route = route.map((n) => n.pk);
      clear(chips).append(h('span', { class: 'chip c1', text: home().name }), ...route.map((n, i) => h('button', { class: 'chip', type: 'button', title: 'Remove', onclick: () => { route.splice(i, 1); draw(); }, text: `→ ${n.name.trim()} ×` })), route.length ? h('span', { class: 'chip c1', text: '→ and back the same way' }) : h('span', { class: 'rc-none', text: 'Pick the first repeater below' }));
      clear(quick).append(...direct.filter((n) => n !== route.at(-1)).slice(0, 10).map((n) => h('button', { class: 'chip', type: 'button', onclick: () => add(n), text: `+ ${n.name.trim()}` })));
      go1.disabled = busy || !route.length;
      if (route.length && !route[0].zero) msg.textContent = `Your repeater hasn't heard ${route[0].name.trim()} directly, so the first step may fail.`;
    }
    async function send() {
      const codes = thereAndBack(route.map(code)), first = route.map((n) => n.name.trim()).join(', '); if (!codes.length || busy) return;
      const secs = Math.min(45, 10 + 3 * codes.length); busy = true; draw();
      clear(out).append(h('section', { class: 'card glass' }, h('div', { class: 'verdict t-c1' }, h('b', { text: 'Sending a trace and waiting for it to come back…' }), h('p', { text: `${codes.length + 1} radio steps, up to ${secs} seconds.` }))));
      const a = await chat.onAir('trace', () => api('/api/trace', { method: 'POST', body: { path: codes, path_hash_mode: mode === 1 || mode === 2 ? mode : 0, timeout: secs }, timeout: (secs + 8) * 1000 }), { busy: secs, still: live });
      if (!a.sent) { busy = false; if (live()) { clear(out).append(h('div', { class: 'verdict t-warn' }, h('b', { text: 'Not sent' }), h('p', { text: a.text }))); draw(); } return; }
      const r = a.value, err = !a.ok ? a.text : Array.isArray(r?.path) ? '' : r?.error || 'No answer came back.';
      if (live()) {
        if (r && !err) result(traceLegs(r), r.rtt_ms);
        else clear(out).append(h('section', { class: 'card glass' }, /404/.test(err) ? h('div', { class: 'verdict t-warn' }, h('b', { text: 'Needs a newer openHop' }), h('p', { text: 'This openHop version has no trace feature. Update it from the openHop dashboard.' }))
          : h('div', { class: 'verdict t-warn' }, h('b', { text: 'It didn\'t come back' }), h('p', { text: /timeout|abort/i.test(err) ? `One step out of ${codes.length + 1} was missed. A trace isn't retried, so one lost packet ends it.` : err }), h('ul', null, ['Try once more: a single miss means little.', first.includes(',') ? `Then try ${route[0].name.trim()} alone, and add the others one at a time to find the weak step.` : `${route[0].name.trim()} may not hear you, even though you hear it.`, size > 1 ? `Some repeaters have repeating turned off. Ones older than MeshCore 1.11 can't answer a trace with ${size}-byte codes.` : 'Some repeaters have repeating turned off.'].map((t) => h('li', { text: t }))))));
      }
      await wait(10000); busy = false; if (live()) draw();      // leave the air free between traces
    }
    function result(legs, ms) {
      const weak = legs.filter((l) => l.snr != null).sort((a, b) => a.snr - b.snr)[0], limit = { 7: -7.5, 8: -10, 9: -12.5, 10: -15, 11: -17.5, 12: -20 }[sf()] ?? -12.5, spare = weak ? weak.snr - limit : null;
      S.meCode = legs[0]?.from;
      clear(out).append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'The route works' }), h('span', { class: 'muted', text: `There and back in ${num(ms / 1000, 1)} s` })),
        weak ? h('div', { class: `verdict t-${spare < 3 ? 'warn' : 'good'}` }, h('b', { text: `Weakest step: ${nameOf(weak.from)} to ${nameOf(weak.to)}` }), h('p', { text: `${num(weak.snr, 1)} dB. SF${sf()} stops working near ${limit} dB, so there ${spare < 3 ? 'is little to spare' : `is ${num(spare)} dB to spare`}.` })) : null,
        h('div', { class: 'ptable' }, legs.map((l) => { const lq = linkQuality(l.snr); return h('div', { class: `prow rc-leg${l === weak ? ' on' : ''}` }, h('span', { text: `${nameOf(l.from)} → ${nameOf(l.to)}` }), h('span', { class: `mono t-${lq.tone}`, text: l.snr == null ? '—' : `${num(l.snr, 1)} dB` }), h('span', { class: 'dim', text: lq.label })); })),
        h('p', { class: 'fine', text: 'Each line is how well the second one heard the first. The two directions often differ. One trace is a snapshot, so run it a few times before moving an antenna.' })));
    }
    draw();
    box.append(h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Trace a route' })), h('p', { class: 'dim', text: 'Sends one small packet along the repeaters you pick and back, and shows the signal at every step. It transmits only when you press the button.' }), chips,
      h('div', { class: 'sub' }, h('h4', { text: route.length ? 'Add the next one' : 'Repeaters you hear directly' }), quick, h('div', { class: 'row gap rc-go' }, q, names, h('button', { class: 'btn ghost', type: 'button', onclick: typed, text: 'Add' }))), h('div', { class: 'row gap rc-go' }, go1), msg), out);
    return null;
  }

  let undo = null;
  function paint() {
    undo?.(); undo = null; map?.destroy(); map = null; token += 1;
    clear(tabs).append(...TABS.map(([v, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(S.tab === v), class: S.tab === v ? 'on' : '', text: l, onclick: () => { S.tab = v; paint(); } })));
    clear(src).append(server() ? `Reports from ${hostOf(server())}` : service.st.snap ? 'No server set' : '');
    clear(body);
    undo = { follow: followTab, test: testTab, links: linksTab, log: logTab, trace: traceTab }[S.tab](body) || null;
  }
  body.append(h('div', { class: 'skel' }));
  (service.st.snap ? Promise.resolve() : service.load()).then(() => { if (alive()) paint(); });
  return () => { undo?.(); map?.destroy(); token += 1; };
}
