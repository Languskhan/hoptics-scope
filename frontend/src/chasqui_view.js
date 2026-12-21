// Hoptics Chasqui page: the repeater as a team command post. The engine is chasqui.js; the rules are the P4 Console's.
// Every piece of team text (names, notes, labels, reports) is set with textContent only.
import { h, clear, icon, ago, dist, compass, clock, swap } from './core.js';
import { chat } from './chat.js';
import { chq, LG } from './chasqui.js';
import { dopplerMap } from './map.js';
import * as F from './chq_fmt.js';

const { ST } = F;
const TONE = { [ST.OK]: 'good', [ST.MOVE]: 'c1', [ST.RALLY]: 'warn', [ST.HELP]: 'bad', [ST.OUT]: 'mute', [ST.S1]: 'c3', [ST.S2]: 'c3', [ST.S3]: 'c3' };
const KIND_NAME = { RALLY: 'Rally point', HAZ: 'Hazard', WATER: 'Water', MED: 'Medical', CP: 'Checkpoint', NOTE: 'Note' };
const REPORT_NAME = { SPOT: 'Spot report', WELFARE: 'Welfare check', NEED: 'Need' };
const STALE = 15 * 60;                                                  // a runner quiet this long is shown dimmed

export function chasquiView(root, { drawer, closeDrawer, toast, go, home, radio }) {
  const hm = home?.();
  if (hm?.latitude && hm?.longitude) chq.setHome(hm.latitude, hm.longitude);
  chq.load();
  let shellFor = '', ui = null, frame = 0, filter = 'all', map = null, moved = false, placed = 0;
  const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
  const offA = chq.on('change', schedule), offB = chat.on('change', schedule);
  const tick = setInterval(schedule, 5000);                             // ages
  render();
  return () => { offA(); offB(); clearInterval(tick); cancelAnimationFrame(frame); map?.destroy?.(); };

  function render() {
    const s = chq.s, mode = !s.loaded ? 'loading' : s.on ? `team:${s.team}` : 'setup';
    if (mode !== shellFor) { shellFor = mode; map?.destroy?.(); map = null; moved = false; ui = null; clear(root).append(mode === 'loading' ? h('div', { class: 'empty big', text: 'Loading the team…' }) : s.on ? build() : setup()); }
    if (ui) paint();
  }
  // (function declarations: the view returns above, so a const here would never be set)
  function say(r, ok) { if (r?.ok) { if (ok) toast(ok); } else if (r?.text) toast(r.text); return r; }
  function linkGate() { const why = chq.canSend(); if (why) toast(why); return !why; }

  // ---------------- no team yet ----------------
  function setup() {
    const cName = h('input', { class: 'search', maxlength: 23, placeholder: 'e.g. SMF Ops', 'aria-label': 'New team name' });
    const jName = h('input', { class: 'search', maxlength: 23, placeholder: 'the team name, as given', 'aria-label': 'Team name to join' });
    const jCode = h('input', { class: 'search mono', maxlength: 40, placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XX', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Team code' });
    const cMsg = h('p', { class: 'fine', role: 'status' }), jMsg = h('p', { class: 'fine', role: 'status' });
    const create = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      create.disabled = true; cMsg.textContent = 'Creating…';
      const r = await chq.create(cName.value); create.disabled = false;
      cMsg.textContent = r.ok ? '' : r.text; if (r.ok) toast('Team created. Share its code with your runners (Code).');
    } }, icon('plus', 16), 'Create team');
    const join = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      join.disabled = true; jMsg.textContent = 'Joining…';
      const r = await chq.join(jName.value, jCode.value); join.disabled = false;
      jMsg.textContent = r.ok ? '' : r.text; if (r.ok) toast('Joined. Team messages the repeater hears show up here.');
    } }, icon('link', 16), 'Join team');
    return h('div', { class: 'chq-setup' },
      h('section', { class: 'card glass chq-hero' },
        h('div', { class: 'eyebrow', text: 'Hoptics Chasqui' }),
        h('h2', { text: 'Your team on the mesh, with no internet' }),
        h('p', { class: 'dim', text: 'Positions, status, NEED HELP, roll calls and markers, between this repeater, the P4 Console and Hoptics-MC handhelds. A team is a private MeshCore channel; its code is the key.' })),
      h('div', { class: 'chq-two' },
        h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Create a team' })),
          h('p', { class: 'muted', text: 'This repeater becomes the command post. Share the team code with your runners: on a handheld under Messages > CHASQUI TEAM, on the console under Chasqui > Join, or in any MeshCore app as a private channel.' }),
          h('div', { class: 'form one' }, h('label', null, 'Team name', cName)), create, cMsg),
        h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Join a team' })),
          h('p', { class: 'muted', text: 'Use the name and code from the command post (on the P4 Console: Chasqui > Code). This repeater then follows the team too, as a second command post.' }),
          h('div', { class: 'form one' }, h('label', null, 'Team name', jName), h('label', null, 'Team code', jCode)), join, jMsg)),
      h('p', { class: 'fine' }, icon('shield', 14), ' Listening needs nothing else: Scope reads the team\'s messages from what the repeater hears, and sends nothing. To send (status, roll call, markers), connect the companion in Chat. The team code is kept in Scope\'s settings, so anyone signed in to this openHop dashboard can see it.'));
  }

  // ---------------- in a team ----------------
  function build() {
    ui = {};
    ui.title = h('div', { class: 'chq-title' });
    ui.pills = h('div', { class: 'row gap wrap' });
    ui.status = h('div', { class: 'chq-st off', role: 'group', 'aria-label': 'Your status' });
    ui.help = h('div', { class: 'chq-alarm', role: 'alert', hidden: true });
    ui.rollLine = h('span', { class: 'muted chq-roll' });
    ui.runners = h('div', { class: 'chq-runners' });
    ui.marks = h('div', { class: 'chq-marks' });
    ui.traffic = h('div', { class: 'chq-log', role: 'log', 'aria-live': 'polite' });
    ui.filters = h('div', { class: 'row gap' });
    const msg = h('input', { class: 'search', maxlength: 140, placeholder: 'Message the team (plain chat)', 'aria-label': 'Message the team' });
    const sendMsg = async () => {
      const t = msg.value.trim();
      if (!t) return;
      if (t[0] === '^') { toast('Lines starting with ^ are Chasqui codes. Use the buttons above instead.'); return; }
      if (!linkGate()) return;
      const r = say(await chq.chat(t), 'Sent to the team');
      if (r?.ok) msg.value = '';
    };
    msg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendMsg(); } });
    const rollBtn = h('button', { class: 'btn primary sm', type: 'button', onclick: async () => { if (linkGate()) say(await chq.roll(), 'Roll call sent. Answers show next to each runner.'); } }, icon('bell', 14), 'Roll call');
    ui.mapBox = h('div', { class: 'chq-map' });
    const head = h('section', { class: 'card glass chq-bar' },
      h('div', { class: 'chq-bar-l' }, ui.title, ui.pills),
      h('div', { class: 'chq-bar-r' }, ui.status,
        h('div', { class: 'row gap' },
          h('button', { class: 'btn ghost sm', type: 'button', onclick: codeDrawer }, icon('eye', 14), 'Code'),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: leaveDrawer, text: 'Leave' }))));
    const dl = h('button', { class: 'btn ghost sm', type: 'button', onclick: download }, icon('copy', 14), 'Save log');
    return h('div', { class: 'chq' }, head, ui.help,
      h('div', { class: 'chq-grid' },
        h('section', { class: 'card glass chq-c-run' }, h('header', { class: 'card-h' }, h('h3', { text: 'Runners' }), rollBtn), ui.rollLine, ui.runners),
        h('section', { class: 'card glass chq-c-map' }, h('header', { class: 'card-h' }, h('h3', { text: 'Team map' }), h('span', { class: 'muted', text: 'Tap the map to drop a marker' })), ui.mapBox, legend()),
        h('div', { class: 'chq-c-side' },
          h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Actions' })),
            h('div', { class: 'chq-acts' },
              h('button', { class: 'btn', type: 'button', onclick: async () => { if (linkGate()) say(await chq.sharePos(), 'Position sent (the repeater\'s location).'); } }, icon('nodes', 16), 'Share position'),
              h('button', { class: 'btn', type: 'button', onclick: () => markDrawer() }, icon('plus', 16), 'Marker'),
              h('button', { class: 'btn', type: 'button', onclick: reportDrawer }, icon('edit', 16), 'Report'),
              h('button', { class: 'btn', type: 'button', onclick: labelsDrawer }, icon('settings', 16), 'Button names'))),
          h('section', { class: 'card glass' }, h('header', { class: 'card-h' }, h('h3', { text: 'Markers' })), ui.marks))),
      h('section', { class: 'card glass' },
        h('header', { class: 'card-h' }, h('h3', { text: 'Team traffic' }), h('div', { class: 'row gap' }, ui.filters, dl)),
        ui.traffic,
        h('div', { class: 'chq-compose' }, msg, h('button', { class: 'btn primary', type: 'button', onclick: sendMsg, 'aria-label': 'Send to the team' }, icon('send')))));
  }

  function paint() {
    const s = chq.s, now = Date.now() / 1000;
    // title and link state
    clear(ui.title).append(h('span', { class: 'eyebrow', text: 'Chasqui team' }), h('b', { text: s.team }));
    const linked = chat.s.status === 'online';
    const pills = [h('span', { class: 'pill good' }, h('i', { class: 'dot' }), 'Listening on the repeater'),
      // swaps its words when sound is allowed, but stays in place: the first tap must not move the buttons under it
      h('span', { class: 'pill chq-snd', title: 'Browsers play sound only after someone has tapped or clicked the page' },
        h('span', { class: 'chq-snd-off t-warn', text: 'Tap the page once so alarms can sound' }), h('span', { class: 'chq-snd-on t-good', text: 'Alarm sound on' }))];
    if (!linked) pills.push(h('span', { class: 'pill mute' }, 'Companion not linked'), h('button', { class: 'btn ghost sm', type: 'button', onclick: () => go('chat'), text: 'Connect to send' }));
    else if (s.chan >= 0) pills.push(h('span', { class: 'pill good' }, h('i', { class: 'dot' }), `Sending as ${chat.s.self?.name || chat.s.name}`));
    else if (s.chanErr) pills.push(h('span', { class: 'pill bad', title: s.chanErr, text: 'Team channel problem' }), h('button', { class: 'linkish', type: 'button', onclick: () => toast(s.chanErr), text: 'Why?' }));
    else pills.push(h('span', { class: 'pill warn', text: 'Team channel not on the companion' }),
      h('button', { class: 'btn sm', type: 'button', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; say(await chq.addToCompanion(), 'Team channel added to the companion'); b.disabled = false; } }, icon('plus', 14), `Add to ${chat.s.self?.name || chat.s.name}`));
    ui.pills = swap(ui.pills, h('div', { class: 'row gap wrap' }, pills));
    // my status buttons (the team's names), NEED HELP
    const sts = [ST.OK, ST.MOVE, ST.RALLY, ST.OUT, ST.S1, ST.S2, ST.S3].filter((x) => F.stOffered(s.labels, x));
    ui.status = swap(ui.status, h('div', { class: `chq-st${linked && s.chan >= 0 ? '' : ' off'}`, role: 'group', 'aria-label': 'Your status', title: linked && s.chan >= 0 ? null : 'Connect the companion to send' },
      sts.map((x) => h('button', { class: `btn sm st t-${TONE[x]}${s.mySt === x ? ' on' : ''}`, type: 'button', 'aria-pressed': String(s.mySt === x), onclick: async () => { if (linkGate()) say(await chq.setStatus(x), `Status ${F.stName(s.labels, x)} sent`); }, text: F.stName(s.labels, x) })),
      h('button', { class: `btn sm help${s.mySt === ST.HELP ? ' on' : ''}`, type: 'button', onclick: helpDrawer }, icon('alerts', 14), 'NEED HELP')));
    // the alarm: the newest runner calling for help
    const rs = chq.runners(), helping = rs.filter((r) => r.help && !r.me);
    if (helping.length && s.helpN > s.helpAck) {
      const r = helping[0], d = chq.distTo(r);
      ui.help.hidden = false;
      ui.help = swap(ui.help, h('div', { class: 'chq-alarm', role: 'alert' },
        icon('alerts', 22), h('div', { class: 'chq-alarm-t' }, h('b', null, 'NEED HELP: ', r.name, helping.length > 1 ? ` and ${helping.length - 1} more` : ''),
          h('span', { text: [r.note, ago(r.tSeen), d ? `${dist(d.km)} ${compass(d.deg)}` : 'no position'].filter(Boolean).join(' · ') })),
        r.hasPos ? h('button', { class: 'btn sm', type: 'button', onclick: () => map?.centerOn(r.lat, r.lon), text: 'Show on map' }) : null,
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => chq.ackHelp(), text: 'Acknowledge' })));
    } else ui.help.hidden = true;
    // runners
    const field = rs.filter((r) => !r.me && !r.post), answered = field.filter((r) => s.rollSeq && r.ansSeq === s.rollSeq).length, others = field.length;
    ui.rollLine.textContent = s.rollSeq ? `Roll call #${s.rollSeq} · ${answered} of ${others} answered · ${ago(s.rollT)}` : 'No roll call yet. A roll call asks every runner to answer with their status.';
    ui.runners = swap(ui.runners, h('div', { class: 'chq-runners' }, rs.length ? rs.map((r) => runnerRow(r, now)) : h('div', { class: 'empty', text: 'Nobody yet. Runners show up as their messages are heard: a status, a position or a roll-call answer.' })));
    // markers
    const ms = [...s.marks].sort((a, b) => b.t - a.t);
    ui.marks = swap(ui.marks, h('div', { class: 'chq-marks' }, ms.length ? ms.map((m) => markRow(m)) : h('div', { class: 'empty', text: 'No markers. Tap the map, or use Marker.' })));
    // traffic
    const F_ = { all: 'All', chasqui: 'Chasqui', chat: 'Chat', help: 'Help' };
    ui.filters = swap(ui.filters, h('div', { class: 'row gap' }, Object.entries(F_).map(([k, l]) => h('button', { class: `btn ghost sm${filter === k ? ' on' : ''}`, type: 'button', 'aria-pressed': String(filter === k), onclick: () => { filter = k; paint(); }, text: l }))));
    const rows = s.log.filter((e) => filter === 'all' || (filter === 'chat' ? e.kind === LG.CHAT : filter === 'help' ? e.kind === LG.HELP : e.kind !== LG.CHAT)).slice(0, 150);
    ui.traffic = swap(ui.traffic, h('div', { class: 'chq-log', role: 'log' }, rows.length ? rows.map(logRow) : h('div', { class: 'empty', text: 'Nothing heard from the team yet.' })));
    // map
    const nodes = rs.filter((r) => r.hasPos).map((r) => ({ pk: '', name: r.name, lat: r.lat, lon: r.lon, tone: TONE[r.st] || 'mute', cls: `chq-n${r.help ? ' chq-help' : ''}${now - r.tSeen > STALE ? ' chq-stale' : ''}`, always: true, r }));
    const marks = s.marks.map((m) => ({ lat: m.lat, lon: m.lon, kind: F.CHQ_MK[m.kind], label: m.label, m }));
    const at = s.home;
    if (!map && at) {
      map = dopplerMap({ me: { lat: at.lat, lon: at.lon }, nodes, marks, chip: false, radio: radio?.(), onNode: (n) => runnerDrawer(n.r), onMap: (lat, lon) => markDrawer(lat, lon), onMark: (x) => markInfo(x.m) });
      // you moved the map: a drag, the wheel or a zoom button (a tap to drop a marker doesn't count)
      let down = null;
      map.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; if (e.target.closest('.dmap-ctl')) moved = true; });
      map.addEventListener('pointermove', (e) => { if (down && e.buttons && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) moved = true; });
      map.addEventListener('pointerup', () => { down = null; });
      map.addEventListener('wheel', () => { moved = true; }, { passive: true });
      clear(ui.mapBox).append(map); placed = nodes.length + marks.length;
    } else if (map) {
      map.update({ nodes, marks });
      // fit the team in view as people and markers appear, until you move the map yourself
      if (!moved && nodes.length + marks.length > placed) map.fit();
      placed = nodes.length + marks.length;
    }
    else if (!ui.mapBox.firstChild) ui.mapBox.append(h('div', { class: 'empty big', text: 'Set your repeater location in openHop to see the team map.' }));
  }
  function runnerRow(r, now) {
    const d = chq.distTo(r), s = chq.s;
    const ans = s.rollSeq && r.ansSeq === s.rollSeq;
    const sub = [r.me ? 'this repeater' : r.post ? 'command post' : null, ago(r.tSeen), r.hops ? `${r.hops} hop${r.hops === 1 ? '' : 's'}` : 'direct', d ? `${dist(d.km)} ${compass(d.deg)}` : null, r.note].filter(Boolean).join(' · ');
    return h('button', { class: `chq-r${r.help ? ' help' : ''}${now - r.tSeen > STALE ? ' stale' : ''}`, type: 'button', onclick: () => runnerDrawer(r) },
      h('i', { class: `dot t-${TONE[r.st] || 'mute'}` }),
      h('span', { class: 'chq-r-t' }, h('b', { text: r.name }), h('small', { text: sub })),
      h('span', { class: `chq-r-st t-${TONE[r.st] || 'mute'}`, text: F.stName(s.labels, r.st) }),
      ans ? h('span', { class: 't-good', title: `Answered roll call #${s.rollSeq}` }, icon('check', 15)) : h('span', { class: 'chq-r-a' }));
  }
  function markRow(m) {
    const d = chq.s.home ? chq.distTo({ hasPos: true, lat: m.lat, lon: m.lon }) : null, k = F.CHQ_MK[m.kind];
    return h('button', { class: 'chq-m', type: 'button', onclick: () => markInfo(m) },
      h('span', { class: `chq-m-k k-${k.toLowerCase()}`, text: k[0] }),
      h('span', { class: 'chq-r-t' }, h('b', { text: m.label || KIND_NAME[k] }), h('small', { text: [KIND_NAME[k], m.mine ? 'yours' : m.owner, d ? `${dist(d.km)} ${compass(d.deg)}` : null].filter(Boolean).join(' · ') })));
  }
  function logRow(e) {
    const via = e.via === 'repeater' ? `heard by the repeater${e.hops ? `, ${e.hops} hop${e.hops === 1 ? '' : 's'}` : ''}${e.snr != null ? `, ${e.snr} dB` : ''}` : e.via === 'companion' ? 'via the companion' : '';
    return h('div', { class: `chq-l k-${e.kind}` },
      h('span', { class: 'mono dim', text: e.t ? clock(e.t) : '' }),
      h('b', { text: e.who }),
      h('span', { class: 'chq-l-t', text: e.text }),
      h('small', { class: 'muted', text: via }));
  }
  function legend() {
    const lab = chq.s.labels;
    return h('div', { class: 'legend row' }, [ST.OK, ST.MOVE, ST.RALLY, ST.HELP, ST.OUT].map((x) => h('div', { class: 'lg' }, h('i', { class: `dot t-${TONE[x]}` }), F.stName(lab, x))),
      h('div', { class: 'lg' }, h('i', { class: 'chq-m-k sm', text: 'M' }), 'marker'), h('div', { class: 'lg' }, h('i', { class: 'dot', style: { color: '#fff' } }), 'this repeater'));
  }

  // ---------------- drawers ----------------
  function runnerDrawer(r) {
    const s = chq.s, d = chq.distTo(r), now = Date.now() / 1000;
    drawer(r.name, h('div', null,
      h('div', { class: `verdict t-${TONE[r.st] || 'mute'}` }, h('b', { text: F.stName(s.labels, r.st) }), h('p', { text: r.note || (r.help ? 'Calling for help.' : 'No note.') })),
      h('dl', { class: 'kv' },
        [['Last heard', ago(r.tSeen)], ['How', r.via === 'repeater' ? 'heard by the repeater' : r.via === 'companion' ? 'through the companion' : '—'],
          ['Hops', r.hops ? String(r.hops) : 'direct'], ['SNR', r.snr != null ? `${r.snr} dB` : '—'],
          ['Position', r.hasPos ? `${F.ll(r.lat, r.lon)} (${ago(r.tPos)})` : 'none shared'], ['Distance', d ? `${dist(d.km)} ${compass(d.deg)} of the repeater` : '—'],
          ['Roll call', s.rollSeq ? (r.ansSeq === s.rollSeq ? `answered #${s.rollSeq}` : r.ansSeq ? `last answered #${r.ansSeq}` : 'not answered') : '—']].map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])),
      h('p', { class: 'fine', text: 'Names are claims inside the team: anyone with the team code can send as any name.' }),
      r.hasPos ? h('div', { class: 'row gap' }, h('button', { class: 'btn', type: 'button', onclick: () => { closeDrawer(); map?.centerOn(r.lat, r.lon); }, text: 'Show on map' }),
        h('button', { class: 'btn', type: 'button', onclick: () => markDrawer(r.lat, r.lon), text: 'Marker here' })) : null));
  }
  function markInfo(m) {
    const k = F.CHQ_MK[m.kind];
    drawer(m.label || KIND_NAME[k], h('div', null,
      h('dl', { class: 'kv' }, [['Kind', KIND_NAME[k]], ['Placed by', m.mine ? 'this repeater' : m.owner], ['Where', F.ll(m.lat, m.lon)], ['When', m.t ? clock(m.t) : '—']].map(([a, b]) => [h('dt', { text: a }), h('dd', { text: b })])),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn', type: 'button', onclick: () => { closeDrawer(); map?.centerOn(m.lat, m.lon); }, text: 'Show on map' }),
        m.mine ? h('button', { class: 'btn', type: 'button', onclick: async () => { if (!linkGate()) return; const r = await chq.unmark(m.id); say(r, 'Marker removed for the team'); if (r.ok) closeDrawer(); }, text: 'Remove for the team' }) : null),
      m.mine ? null : h('p', { class: 'fine', text: 'Only whoever placed a marker can remove it.' })));
  }
  function markDrawer(lat, lon) {
    const hm2 = chq.s.home, at = Number.isFinite(lat) ? [lat, lon] : hm2 ? [hm2.lat, hm2.lon] : null;
    const kind = h('select', { class: 'select', 'aria-label': 'Kind' }, F.CHQ_MK.map((k, i) => h('option', { value: i, text: KIND_NAME[k] })));
    const label = h('input', { class: 'search', maxlength: 24, placeholder: 'e.g. Spring by the oak', 'aria-label': 'Label' });
    const where = h('input', { class: 'search mono', value: at ? F.ll(at[0], at[1]) : '', placeholder: '38.70120,-121.18050', 'aria-label': 'Position' });
    const msg = h('p', { class: 'fine', role: 'status' });
    drawer('Drop a marker', h('div', null,
      h('p', { class: 'muted', text: 'The marker goes to everyone on the team and shows on their maps. Tap the map to place one at that spot.' }),
      h('div', { class: 'form one' }, h('label', null, 'Kind', kind), h('label', null, 'Label (optional, 24 characters)', label), h('label', null, 'Position (latitude,longitude)', where)),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const ll = F.parseLL(where.value.trim().replace(/\s+/g, ''));
        if (!ll) { msg.textContent = 'Position: two numbers like 38.70120,-121.18050 (up to 5 decimals).'; return; }
        if (!linkGate()) return;
        const r = await chq.mark(Number(kind.value), ll[0], ll[1], label.value);
        if (r.ok) { closeDrawer(); toast('Marker sent to the team'); } else msg.textContent = r.text;
      } }, icon('send', 16), 'Send to team'), msg));
    label.focus();
  }
  function reportDrawer() {
    const kind = h('select', { class: 'select', 'aria-label': 'Kind' }, F.CHQ_RP.map((k, i) => h('option', { value: i, text: REPORT_NAME[k] })));
    const text = h('textarea', { class: 'search', rows: 3, maxlength: 79, placeholder: 'What to report (79 characters)', 'aria-label': 'Report' });
    const msg = h('p', { class: 'fine', role: 'status' });
    drawer('Send a report', h('div', null,
      h('div', { class: 'form one' }, h('label', null, 'Kind', kind), h('label', null, 'Report', text)),
      h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        if (!linkGate()) return;
        const r = await chq.report(Number(kind.value), text.value);
        if (r.ok) { closeDrawer(); toast('Report sent to the team'); } else msg.textContent = r.text;
      } }, icon('send', 16), 'Send to team'), msg));
    text.focus();
  }
  function helpDrawer() {
    const note = h('input', { class: 'search', maxlength: 47, placeholder: 'What happened (optional)', 'aria-label': 'Note' });
    const msg = h('p', { class: 'fine', role: 'status' });
    drawer('Send NEED HELP?', h('div', null,
      h('div', { class: 'verdict t-bad' }, h('b', { text: 'Every runner\'s radio sounds an alarm.' }), h('p', { text: 'It carries the repeater\'s location, if openHop has one. To clear it, send another status.' })),
      h('div', { class: 'form one' }, h('label', null, 'Note', note)),
      h('button', { class: 'btn help', type: 'button', onclick: async () => {
        if (!linkGate()) return;
        const r = await chq.help(note.value);
        if (r.ok) { closeDrawer(); toast('NEED HELP sent to the team'); } else msg.textContent = r.text;
      } }, icon('alerts', 16), 'Send NEED HELP'), msg));
  }
  function labelsDrawer() {
    const s = chq.s, slots = F.CHQ_LABEL_ST;
    const ins = slots.map((st, i) => h('input', { class: 'search', maxlength: 10, value: s.labels[i] || '', placeholder: F.CHQ_ST[st], disabled: !s.created, 'aria-label': `Name for ${F.CHQ_ST[st]}` }));
    const msg = h('p', { class: 'fine', role: 'status' });
    drawer('Status button names', h('div', null,
      h('p', { class: 'muted', text: s.created
        ? 'Names for this team\'s status buttons, up to 10 characters each (letters, numbers, spaces). Leave one empty for its usual word. S1 to S3 show only once named. NEED HELP can\'t be renamed. The names go to every runner.'
        : 'The command post that created the team sets these. They arrive with its roll calls and show here as soon as they are heard.' }),
      h('div', { class: 'form chq-names' }, slots.map((st, i) => h('label', null, F.CHQ_ST[st], ins[i]))),
      s.created ? h('div', { class: 'row gap' },
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          if (!linkGate()) return;
          const r = await chq.setLabels(ins.map((x) => x.value.trim()));
          if (r.ok) { closeDrawer(); toast('Button names sent to the team'); } else msg.textContent = r.text;
        } }, icon('send', 16), 'Send to team'),
        h('button', { class: 'btn ghost', type: 'button', onclick: () => ins.forEach((x) => { x.value = ''; }), text: 'Clear all' })) : null, msg));
  }
  function codeDrawer() {
    const c = chq.code(); if (!c) return;
    const copy = (t, what) => navigator.clipboard?.writeText(t).then(() => toast(`${what} copied`), () => toast('Copy not allowed here'));
    drawer('Team code', h('div', null,
      h('p', { class: 'muted', text: 'Share it the way you would share a radio password: in person, or over a channel you trust. Anyone with it can read the team and send as any name.' }),
      h('div', { class: 'chq-code' }, h('small', { text: 'Team' }), h('b', { text: c.name }), h('small', { text: 'Code' }), h('b', { class: 'mono', text: c.code })),
      h('div', { class: 'row gap' }, h('button', { class: 'btn', type: 'button', onclick: () => copy(c.code, 'Code') }, icon('copy', 14), 'Copy code')),
      h('div', { class: 'sub' }, h('h4', { text: 'How runners join' }),
        h('ul', { class: 'chq-howto' },
          h('li', { text: 'Hoptics-MC handheld: More > Messages > CHASQUI TEAM, type the team name and the code.' }),
          h('li', { text: 'P4 Console: Chasqui > Join, the same name and code.' }),
          h('li', { text: 'Any MeshCore app: add a private channel with the team name and this key in hex:' }))),
      h('div', { class: 'chq-code' }, h('small', { text: 'Key (hex)' }), h('b', { class: 'mono', text: c.hex })),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => copy(c.hex, 'Key') }, icon('copy', 14), 'Copy key')));
  }
  function leaveDrawer() {
    const s = chq.s, linked = chat.s.status === 'online';
    const rm = h('input', { type: 'checkbox', checked: linked && s.chan >= 0, disabled: !(linked && s.chan >= 0) });
    drawer(`Leave ${s.team}?`, h('div', null,
      h('p', { text: 'This repeater stops following the team: the runners, markers and log on this page are cleared. The team itself carries on, and you can join again with its code.' }),
      h('label', { class: 'row gap' }, rm, linked && s.chan >= 0 ? `Also remove the team channel from ${chat.s.name}` : 'The team channel on the companion (if any) stays until you remove it in the MeshCore app.'),
      h('div', { class: 'row gap' }, h('button', { class: 'btn primary', type: 'button', onclick: async () => {
        const r = await chq.leave({ fromCompanion: rm.checked });
        closeDrawer(); toast(r.ok ? `Left the team.${r.text || ''}` : r.text);
      }, text: 'Leave team' }), h('button', { class: 'btn ghost', type: 'button', onclick: closeDrawer, text: 'Stay' }))));
  }
  function download() {
    const blob = new Blob([chq.exportLog()], { type: 'text/csv' }), a = h('a', { href: URL.createObjectURL(blob), download: `chasqui-${chq.s.team.replace(/[^A-Za-z0-9_-]+/g, '_')}-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}
