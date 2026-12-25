// Hoptics Network: what your region's observers hear (CoreScope feed or an MQTT broker), from the Scope service.
import { h, clear, swap, typingIn, icon, api, feed, typeName, PAYLOAD_KEY, num, ago, clock, dist, linkQuality, saveConfig } from './core.js';
import { spark } from './charts.js';
import { brokerDrawer } from './broker.js';
import { SERVERS } from './servers.js';

const TYPE_NUM = { req: 0, resp: 1, dm: 2, ack: 3, advert: 4, grp: 5, gdata: 6, anon: 7, path: 8, trace: 9, multi: 10, ctrl: 11, raw: 15 };
export const netState = { snap: null, err: '' };

export async function loadNet() {
  try {
    const r = await api('/api/plugins/runtime?id=hoptics.scope');
    netState.snap = r?.exists ? r.runtime?.network || null : null;
    netState.err = r?.exists ? '' : 'The Scope service has not reported yet. Make sure Hoptics Scope is started on the Plugins page.';
  } catch (e) { netState.err = e.message; }
  return netState.snap;
}

const heardHere = () => new Set(feed.state.packets.map((p) => String(p.packet_hash || '').toUpperCase().slice(0, 16)));
const stateTone = (s) => ({ live: 'good', connecting: 'warn', failed: 'bad' }[s] || '');
const stateText = (n) => (!n || n.settings?.net_source === 'off' ? 'Off' : { live: 'Live', connecting: 'Connecting…', failed: 'Not connected' }[n.state] || n.state);
const srcText = (st) => (st?.net_source === 'mqtt' ? `MQTT · ${st.mqtt_host}` : st?.net_source === 'corescope' ? `CoreScope · ${hostOf(st.net_url)}` : 'Off');
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u || ''); } };
const nameOf = (n, id) => (n.observers || []).find((o) => o.id === id)?.name || id;

export function networkView(root, { drawer, home }) {
  const body = h('div', { class: 'cards' }, h('div', { class: 'skel span2' }));
  root.append(body);
  let open = null;   // which drawer is showing, so a refresh can redraw it
  let picked = null; // region codes ticked on the page but not saved yet (null = as saved)

  function obsDrawer(o) {
    const me = open = { kind: 'obs', id: o.id, busy: false };
    const n = netState.snap, lq = linkQuality(o.snr_avg);
    const pk = (n.recent || []).filter((r) => r.heard.some((x) => x.id === o.id));
    const mine = new Set(n.settings?.net_mine || []);
    const msg = h('p', { class: 'fine' });
    const toggle = h('button', { class: o.mine ? 'btn ghost' : 'btn primary', type: 'button', onclick: async () => {
      toggle.disabled = true; msg.textContent = 'Saving…'; me.busy = true;   // refreshes leave the drawer alone until this is done
      if (o.mine) mine.delete(o.id); else mine.add(o.id);
      // no restart: the service applies it live, so the feed stays connected and the page doesn't blank out
      try { await saveConfig({ net_mine: [...mine] }, { restart: false }); msg.textContent = 'Saved.'; setTimeout(() => { me.busy = false; refresh(); }, 2000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; toggle.disabled = false; me.busy = false; }
    } }, icon('shield'), o.mine ? 'Not one of mine' : 'Mark as one of my boards');
    drawer(o.name || o.id, h('div', null,
      h('div', { class: `verdict t-${lq.tone}` }, h('b', { text: `${num(o.n)} reports · average SNR ${num(o.snr_avg, 1)} dB` }), h('p', { text: `Last heard ${ago(o.last)}. ${o.mine ? 'One of your boards.' : ''}` })),
      h('dl', { class: 'kv' }, [['Observer key', o.id], ['Region', o.region === '?' ? 'Unknown' : o.region], ['Last SNR', o.snr == null ? '—' : `${num(o.snr, 1)} dB`], ['Last RSSI', o.rssi == null ? '—' : `${num(o.rssi)} dBm`], ['First seen', clock(o.first)], ['Last seen', clock(o.last)]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v })])),
      h('div', { class: 'sub' }, h('h4', { text: `Recent packets it heard · ${pk.length}` }), pk.length ? h('div', { class: 'ptable' }, pk.slice(0, 20).map((r) => pktRow(r, heardHere()))) : h('p', { class: 'fine', text: 'None of the last 60 packets.' })),
      h('div', { class: 'row gap' }, toggle), msg));
  }

  function pktDrawer(r) {
    open = { kind: 'pkt', id: r.hash };
    const n = netState.snap, here = heardHere().has(r.hash);
    drawer(`${typeName(TYPE_NUM[r.type] ?? r.type)} · heard by ${r.heard.length}`, h('div', null,
      h('div', { class: `verdict t-${here ? 'good' : 'c1'}` }, h('b', { text: here ? 'Your repeater heard this one too' : 'Your repeater has not heard this one' }),
        h('p', { text: `${r.heard.length} observer${r.heard.length === 1 ? '' : 's'} reported it. ${r.hops} hop${r.hops === 1 ? '' : 's'} so far, ${r.hsz}-byte path hashes.` })),
      h('div', { class: 'sub' }, h('h4', { text: 'Heard by' }), h('div', { class: 'ptable' }, r.heard.map((x) => {
        const lq = linkQuality(x.snr);
        return h('div', { class: 'prow nrow2' }, h('span', { text: nameOf(n, x.id) }),
          h('span', { class: 'sig' }, h('span', { class: `sigbar t-${lq.tone}` }, h('i', { style: { width: `${lq.pct * 100}%` } })), h('span', { class: 'mono', text: x.snr == null ? '—' : `${num(x.snr, 1)} dB` })),
          h('span', { class: 'mono dim', text: `${x.hops} hop${x.hops === 1 ? '' : 's'}` }));
      }))),
      r.path?.length ? h('div', { class: 'sub' }, h('h4', { text: 'Path so far' }), h('p', { class: 'mono', text: r.path.join(' → ') })) : null,
      h('dl', { class: 'kv' }, [['Packet hash', r.hash], ['First reported', clock(r.t)], ['Length', `${r.len} bytes`]].map(([k, v]) => [h('dt', { text: k }), h('dd', { class: 'mono', text: v })]))));
  }

  const pktRow = (r, here) => h('button', { class: 'prow nrow3', type: 'button', onclick: () => pktDrawer(r) },
    h('span', { class: 'mono dim', text: clock(r.t) }),
    h('span', null, h('span', { class: `tag k-${PAYLOAD_KEY[TYPE_NUM[r.type]] || 'raw'}`, text: typeName(TYPE_NUM[r.type] ?? r.type) })),
    h('span', { class: 'dim', text: `${r.hops} hop${r.hops === 1 ? '' : 's'}` }),
    h('span', { text: `${r.heard.length} heard` }),
    h('span', null, here.has(r.hash) ? h('span', { class: 'pill good sm', text: 'Here too' }) : h('span', { class: 'pill sm', text: 'Not here' })));

  const openBroker = () => { open = null; brokerDrawer({ drawer, saveConfig, onSaved: () => setTimeout(refresh, 6000) }); };

  function sourceDrawer() {
    open = null;
    const st = netState.snap?.settings || {};
    const f = (k, v, attrs = {}) => h('input', { class: 'search', name: k, value: v ?? '', autocomplete: 'off', ...attrs });
    let src = st.net_source || 'off';
    const url = f('url', st.net_url || '', { 'aria-label': 'Feed address', placeholder: "wss:// address of your region's CoreScope", maxlength: 200 });
    const host = f('host', st.mqtt_host, { 'aria-label': 'Broker address', maxlength: 120 });
    const port = f('port', st.mqtt_port ?? 8883, { inputmode: 'numeric', 'aria-label': 'Port', maxlength: 5 });
    const path = f('path', st.mqtt_path || '/mqtt', { 'aria-label': 'WebSocket path', maxlength: 80 });
    const user = f('user', st.mqtt_user, { 'aria-label': 'User name', maxlength: 128 });
    const pass = f('pass', '', { type: 'password', 'aria-label': 'Password', maxlength: 256, placeholder: st.mqtt_pass_set ? 'Saved (leave empty to keep)' : '' });
    const topic = f('topic', st.mqtt_topic || 'meshcore/+/+/packets', { 'aria-label': 'Topic', maxlength: 160 });
    let tr = st.mqtt_transport || 'tls';
    const trSeg = h('div', { class: 'seg' });
    const paintTr = () => clear(trSeg).append(...[['tls', 'TLS'], ['wss', 'WebSocket (TLS)'], ['tcp', 'Plain TCP']].map(([v, l]) => h('button', { type: 'button', class: tr === v ? 'on' : '', text: l, onclick: () => { tr = v; port.value = { tls: 8883, wss: 443, tcp: 1883 }[v]; paint(); } })));
    paintTr();
    const msg = h('p', { class: 'fine' });
    const fields = h('div');
    const srcSeg = h('div', { class: 'seg' });
    const paint = () => {
      paintTr();
      clear(srcSeg).append(...[['off', 'Off'], ['corescope', 'CoreScope feed'], ['mqtt', 'MQTT broker']].map(([v, l]) => h('button', { type: 'button', class: src === v ? 'on' : '', text: l, onclick: () => { src = v; paint(); } })));
      clear(fields).append(...(src === 'corescope' ? [
        h('p', { class: 'fine', text: 'The public live feed a CoreScope server shares with its map. It carries what every observer in that region uploads, your Hoptics boards included. Read-only.' }),
        h('div', { class: 'form one' }, h('label', null, 'Feed address', url)),
        h('p', { class: 'fine', text: 'Pick one for your area, or type another address. None is chosen for you.' }),
        h('div', { class: 'row gap' }, SERVERS.map((s) => h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { url.value = s.url; }, text: s.area })))]
        : src === 'mqtt' ? [
          h('p', { class: 'fine', text: 'For a broker that lets you read observer packets. Many shared observer brokers only accept uploads; if yours refuses, Scope says so.' }),
          h('div', { class: 'row gap' }, h('span', { class: 'fine', text: 'No broker of your own yet?' }), h('button', { class: 'btn ghost sm', type: 'button', onclick: openBroker, text: 'Make my own broker' })),
          h('div', { class: 'form' }, h('label', null, 'Broker address', host), h('label', null, 'Port', port), h('label', null, 'User name', user), h('label', null, 'Password', pass), h('label', null, 'Topic', topic), tr === 'wss' ? h('label', null, 'WebSocket path', path) : h('span')),
          h('div', { class: 'setting' }, h('span', { text: 'Connection' }), trSeg),
          tr === 'tcp' ? h('p', { class: 'fine t-warn', text: 'Plain TCP is not encrypted. Scope only sends a password this way to a broker on your own network.' }) : null]
          : [h('p', { class: 'fine', text: 'Hoptics Network is off. Nothing is fetched.' })]).filter(Boolean));
    };
    paintTr(); paint();
    const save = async () => {
      const patch = { net_source: src };
      if (src === 'corescope') {
        if (!/^wss?:\/\/[\w.-]+(:\d{1,5})?(\/[\w./~-]*)?$/i.test(url.value.trim())) { msg.textContent = "Enter your region's CoreScope address, like wss://scope.example.org/ws"; return; }
        patch.net_url = url.value.trim();
        if (/scope\.sacmesh\.org/i.test(patch.net_url) && !(st.net_regions || []).length) patch.net_regions = ['SMF'];
      }
      if (src === 'mqtt') {
        const p = parseInt(port.value, 10);
        if (!/^[\w.:-]{1,120}$/.test(host.value.trim()) || !(p > 0 && p < 65536)) { msg.textContent = 'Enter the broker address and a port from 1 to 65535.'; return; }
        Object.assign(patch, { mqtt_host: host.value.trim(), mqtt_port: p, mqtt_transport: tr, mqtt_path: path.value.trim() || '/mqtt', mqtt_user: user.value.trim(), mqtt_topic: topic.value.trim() || 'meshcore/+/+/packets' });
        if (pass.value) patch.mqtt_pass = pass.value;
      }
      msg.textContent = 'Saving…';
      try { await saveConfig(patch); msg.textContent = 'Saved. The service restarts and connects within a few seconds.'; setTimeout(refresh, 6000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
    };
    drawer('Hoptics Network source', h('div', null,
      h('div', { class: 'setting' }, h('span', { text: 'Source' }), srcSeg), fields,
      h('div', { class: 'row gap' }, h('button', { class: 'btn primary', type: 'button', onclick: save, text: 'Save' }), st.mqtt_pass_set ? h('button', { class: 'btn ghost', type: 'button', onclick: async () => { msg.textContent = 'Removing…'; try { await saveConfig({ mqtt_pass: '' }); msg.textContent = 'Password removed.'; } catch (e) { msg.textContent = e.message; } }, text: 'Forget saved password' }) : null),
      msg,
      h('ul', { class: 'checks' }, ['Read-only: Scope never publishes anything or sends on the mesh because of this', 'Connections are encrypted and certificates are checked (plain connections only on your own network)', 'The service opens no port; only signed-in openHop users see the results', 'The password is kept in the plugin settings on the repeater and is never shown on this page'].map((t) => h('li', { text: t })))));
  }

  function draw() {
    const n = netState.snap, st = n?.settings || {};
    const on = n && st.net_source !== 'off';
    const head = h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Hoptics Network' }),
      h('div', { class: 'row gap' }, h('span', { class: `pill ${stateTone(n?.state)}` }, h('i', { class: 'dot' }), stateText(n)),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: sourceDrawer }, icon('settings', 14), 'Source'))),
    netState.err ? h('div', { class: 'verdict t-warn' }, h('b', { text: 'Service' }), h('p', { text: netState.err })) : null,
    n?.error && n.state !== 'live' ? h('div', { class: 'verdict t-bad' }, h('b', { text: srcText(st) }), h('p', { text: n.error })) : null);
    if (!on) {
      head.append(h('div', { class: 'empty big' }, h('p', { text: 'See what your region\'s observers hear, your Hoptics boards included, next to what your repeater hears.' }),
        h('div', { class: 'row gap center' }, h('button', { class: 'btn primary', type: 'button', onclick: sourceDrawer, text: 'Choose a source' }),
          h('button', { class: 'btn ghost', type: 'button', onclick: openBroker, text: 'Make my own broker' }))));
      put([head]);
      return;
    }
    const here = heardHere(), rec = n.recent || [];
    const both = rec.filter((r) => here.has(r.hash)).length;
    const pm = (n.per_min || []).map((x) => x[1]);
    head.append(h('div', { class: 'mini-stats five' },
      stat('Source', srcText(st)), stat('Reports / min', num(pm.length > 1 ? pm[pm.length - 2] : pm[0] || 0)), stat('Observers', num(n.observers.length)),
      stat('Packets', num(n.unique)), stat('Your repeater heard', rec.length ? `${Math.round((both / rec.length) * 100)}%` : '—')),
    ...(pm.length > 1 ? [spark(pm, { w: 600, h: 40 })] : []),
    h('p', { class: 'fine', text: `${n.state === 'live' && n.since ? `Connected ${ago(n.since)}. ` : ''}${num(n.reports)} reports and ${num(n.unique)} packets counted${n.began ? ` since Scope's service started ${ago(n.began)}` : ''}${n.skipped ? `, ${num(n.skipped)} skipped in busy bursts` : ''}.` }));

    const regCard = regionsCard(n, st);
    const mine = n.observers.filter((o) => o.mine);
    const mineCard = h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'My Hoptics boards' }), h('span', { class: 'muted', text: `${mine.length} heard` })),
      (st.net_mine || []).length
        ? h('div', { class: 'ptable' }, (st.net_mine || []).map((id) => { const o = n.observers.find((x) => x.id === id); return o ? obsRow(o) : h('div', { class: 'prow nrow4' }, h('span', { class: 'mono', text: id }), h('span', { class: 'dim', text: 'not heard yet' })); }))
        : h('p', { class: 'fine', text: 'Tap one of your observers below and choose "Mark as one of my boards" to pin it here.' }));
    const obsCard = h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: `Observers · ${n.observers.length}` }), h('span', { class: 'muted', text: 'Newest first' })),
      n.observers.length ? h('div', { class: 'ptable scroll' }, n.observers.slice(0, 80).map(obsRow)) : h('div', { class: 'empty', text: 'Waiting for the first report…' }));
    const pktCard = h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Latest packets across the region' }), h('span', { class: 'muted', text: 'Tap one to see who heard it' })),
      rec.length ? h('div', { class: 'ptable' }, rec.slice(0, 40).map((r) => pktRow(r, here))) : h('div', { class: 'empty', text: 'Waiting for packets…' }));
    put([head, regCard, mineCard, obsCard, pktCard]);
  }

  // Timed refreshes swap only the sections that changed, keep list scroll, and skip one you're typing in.
  let timed = false;
  function put(secs) {
    const prev = [...body.children];
    if (prev.length !== secs.length) { clear(body).append(...secs); return; }
    secs.forEach((s, i) => { if (!(timed && typingIn(prev[i]))) swap(prev[i], s); });
  }

  function regionsCard(n, st) {
    const saved = st.net_regions || [];
    const on = new Set(picked ?? saved);
    const me = home?.();
    const km = (r) => (me?.latitude != null && r.lat != null ? kmBetween(me.latitude, me.longitude, r.lat, r.lon) : null);
    const regs = (n.regions || []).map((r) => ({ ...r, km: km(r) }))
      .sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9) || b.observers - a.observers);
    const changed = picked && (picked.length !== saved.length || picked.some((c) => !saved.includes(c)));
    const msg = h('p', { class: 'fine' });
    const set = (codes) => { picked = [...codes].sort(); draw(); };
    const near = regs.filter((r) => r.km != null);
    const chip = (r) => h('button', { type: 'button', class: `rchip${on.size === 0 || on.has(r.code) ? ' on' : ''}`, 'aria-pressed': String(on.size === 0 || on.has(r.code)),
      title: r.name, onclick: () => { const nx = new Set(on.size === 0 ? regs.map((x) => x.code) : on); if (nx.has(r.code)) nx.delete(r.code); else nx.add(r.code); set(nx.size === regs.length ? [] : nx); } },
      h('b', { text: r.code === '?' ? 'Unknown' : r.code }), r.name && r.name !== r.code && r.code !== '?' ? h('span', { text: r.name }) : null,
      h('small', { text: [r.observers ? `${r.observers} obs` : '', r.km != null ? dist(r.km) : ''].filter(Boolean).join(' · ') }));
    const save = async () => {
      msg.textContent = 'Saving…';
      try { await saveConfig({ net_regions: picked || [] }); picked = null; msg.textContent = 'Saved. The service restarts with the new regions in a few seconds.'; setTimeout(refresh, 6000); }
      catch (e) { msg.textContent = `Could not save: ${e.message}`; }
    };
    return h('section', { class: 'card glass span2' }, h('header', { class: 'card-h' }, h('h3', { text: 'Regions' }),
      h('span', { class: 'muted', text: on.size ? `${on.size} of ${regs.length} on` : `All ${regs.length} on` })),
    regs.length ? h('div', { class: 'rchips' }, regs.map(chip)) : h('p', { class: 'fine', text: n.directory_error ? `Region list unavailable: ${n.directory_error}` : 'Regions appear once the feed has reported.' }),
    h('div', { class: 'row gap' },
      near.length ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set([near[0].code]), text: `Only nearest (${near[0].code})` }) : null,
      near.length ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set(near.filter((r) => r.km <= NEAR_KM).map((r) => r.code)), text: `Nearby (within ${dist(NEAR_KM)})` }) : null,
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => set([]), text: 'All regions' }),
      changed ? h('button', { class: 'btn primary sm', type: 'button', onclick: save, text: 'Save regions' }) : null),
    h('p', { class: 'fine', text: `${saved.length ? `Showing ${saved.join(', ')} only` : 'Showing every region'}.${n.filtered ? ` ${num(n.filtered)} reports from other regions left out.` : ''} Distances are from your repeater.` }), msg);
  }

  function obsRow(o) {
    const lq = linkQuality(o.snr_avg);
    return h('button', { class: 'prow nrow4', type: 'button', onclick: () => obsDrawer(o) },
      h('span', null, o.mine ? h('b', { class: 't-c2', text: '◆ ' }) : null, o.name || o.id),
      h('span', { class: 'sig' }, h('span', { class: `sigbar t-${lq.tone}` }, h('i', { style: { width: `${lq.pct * 100}%` } })), h('span', { class: 'mono', text: o.snr_avg == null ? '—' : `${num(o.snr_avg, 1)} dB` })),
      h('span', { class: 'mono dim', text: num(o.n) }),
      h('span', { class: 'dim', text: ago(o.last) }));
  }

  function refresh() {
    return loadNet().then(() => {
      if (!root.isConnected) return;
      if (!document.querySelector('.drawer.open')) { open = null; timed = true; try { draw(); } finally { timed = false; } return; }
      if (open?.kind === 'obs' && !open.busy) { const o = netState.snap?.observers.find((x) => x.id === open.id); if (o) obsDrawer(o); }
    });
  }
  refresh();
  const t = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 5000);
  return () => clearInterval(t);
}

const NEAR_KM = 161;   // 100 miles
function kmBetween(a, b, c, d) { const R = 6371, r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) * r) / 2), y = (c - a) * r; return R * Math.sqrt(x * x + y * y); }
const stat = (l, v) => h('div', { class: 'mini' }, h('span', { text: l }), h('b', { text: v }));
