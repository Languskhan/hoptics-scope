// Hoptics Chasqui v1.1 message format and team codes: a line-for-line port of the P4 Console's main/chq_fmt.h
// (also used by Hoptics-MC), so Scope, the console and the handhelds read and write exactly the same lines.
// Lengths are counted in UTF-8 bytes, as on the radios. Anything that doesn't parse exactly is ordinary chat.
//   ^P <lat>,<lon> <ST>                 position + status
//   ^S <ST> [note]                      status only
//   ^H <lat>,<lon>|- [note]             needs help (where, if known)
//   ^R <seq>                            roll call, from the command post (seq 1..999)
//   ^A <seq> <ST> [<lat>,<lon>]         answer to roll call <seq>
//   ^M <id> <KIND> <lat>,<lon> [label]  marker added or moved (id: 3 of 0-9 a-z, the sender's own)
//   ^M <id> DEL                         marker removed
//   ^T <REPORT> <text>                  short report
//   ^L <n>|<n>|<n>|<n>|<n>|<n>|<n>      the team's names for the status buttons (from the command post)

export const CQ = { NONE: 0, POS: 1, STAT: 2, HELP: 3, ROLL: 4, ANS: 5, MARK: 6, UNMARK: 7, REPORT: 8, LABELS: 9 };
export const ST = { OK: 0, MOVE: 1, RALLY: 2, HELP: 3, OUT: 4, S1: 5, S2: 6, S3: 7 };
export const CHQ_ST = ['OK', 'MOVE', 'RALLY', 'HELP', 'OUT', 'S1', 'S2', 'S3'];
export const CHQ_MK = ['RALLY', 'HAZ', 'WATER', 'MED', 'CP', 'NOTE'];
export const CHQ_RP = ['SPOT', 'WELFARE', 'NEED'];
export const CHQ_NOTE = 48;             // buffer sizes as in C: the text itself is one byte less
export const CHQ_LABEL = 10;
export const CHQ_LABELS = 7;
export const CHQ_LABEL_ST = [ST.OK, ST.MOVE, ST.RALLY, ST.OUT, ST.S1, ST.S2, ST.S3];
const NOTE_BUF = CHQ_NOTE + 32;         // a report may be longer than a note

const enc = new TextEncoder();
export const utf8len = (s) => enc.encode(s).length;
const cpLen = (cp) => (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);

// a status's name to show: the team's name for it when the command post gave one, else its token
export function stName(labels, st) {
  if (!Number.isInteger(st) || st < 0 || st >= CHQ_ST.length) return '?';
  for (let i = 0; labels && i < CHQ_LABELS; i++) if (CHQ_LABEL_ST[i] === st && labels[i]) return labels[i];
  return CHQ_ST[st];
}
// S1-S3 are offered only once named; HELP has its own button
export const stOffered = (labels, st) => Number.isInteger(st) && st >= 0 && st < CHQ_ST.length && st !== ST.HELP && (st < ST.S1 || stName(labels, st) !== CHQ_ST[st]);

// printable text and whole characters only; control characters become spaces; cut to n-1 UTF-8 bytes on a boundary.
// U+FFFD (what the decoder makes of a broken byte sequence) is dropped, as the C code drops broken sequences.
export function clean(src, n) {
  let out = '', used = 0;
  for (const ch of String(src ?? '')) {
    const cp = ch.codePointAt(0);
    if (cp === 0xFFFD) continue;
    const c = cp < 0x20 || cp === 0x7F ? ' ' : ch, l = cp < 0x20 || cp === 0x7F ? 1 : cpLen(cp);
    if (used + l > n - 1) break;
    out += c; used += l;
  }
  return out;
}
export function idOk(s) { return typeof s === 'string' && /^[0-9a-z]{3}$/.test(s); }

// "38.67851,-121.22580" -> [lat, lon]. No exponents, no spaces, at most 5 decimals, real coordinates, not 0,0.
export function parseLL(s) {
  if (typeof s !== 'string' || utf8len(s) > 24) return null;
  const c = s.indexOf(',');
  if (c <= 0 || c === s.length - 1) return null;
  if (!/^[0-9.,-]+$/.test(s)) return null;
  for (const part of [s.slice(0, c), s.slice(c + 1)]) {
    let p = 0, d = 0, f = -1;
    if (part[p] === '-') p++;
    for (; p < part.length; p++) {
      const ch = part[p];
      if (ch === '.') { if (f >= 0) return null; f = 0; } else if (ch === '-' || ch === ',') return null; else if (f >= 0) f++; else d++;
    }
    if (d < 1 || d > 3 || f === 0 || f > 5) return null;
  }
  const la = Number(s.slice(0, c)), lo = Number(s.slice(c + 1));
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  if (!(Math.abs(la) > 1e-6 || Math.abs(lo) > 1e-6)) return null;
  return [la, lo];
}
const word = (w, tab) => tab.indexOf(w);
const digits = (w) => /^[0-9]{1,3}$/.test(w);

// text = a channel message body (without "Name: "). null = not Chasqui (show it as chat).
export function parse(text) {
  if (typeof text !== 'string' || text[0] !== '^' || !text[1] || text[2] !== ' ' || utf8len(text) > 150) return null;
  const b = text.slice(3), t = text[1];
  const m = { type: CQ.NONE, st: 0, kind: 0, hasPos: false, lat: 0, lon: 0, seq: 0, id: '', note: '', labels: null };
  if (t === 'L') {                                                       // ^L name|name|name|name|name|name|name
    const f = b.split('|');
    if (f.length !== CHQ_LABELS) return null;
    for (const n of f) if (n.length > CHQ_LABEL || !/^[\x20-\x7E]*$/.test(n) || (n && (n[0] === ' ' || n.at(-1) === ' '))) return null;
    m.type = CQ.LABELS; m.labels = f; return m;
  }
  const want = { P: 2, S: 1, H: 1, R: 1, A: 3, M: 3, T: 1 }[t];
  if (!want) return null;
  // split into at most `want` leading words, exactly one space apart; the rest (note/label/text) stays whole
  const w = []; let p = 0;
  while (w.length < want && p < b.length) {
    if (b[p] === ' ') return null;
    const sp = b.indexOf(' ', p);
    if (sp < 0) { w.push(b.slice(p)); p = b.length; } else { w.push(b.slice(p, sp)); p = sp + 1; }
  }
  const rest = p < b.length ? b.slice(p) : null;
  const nw = w.length;
  let st, k, ll;
  switch (t) {
    case 'P':
      if (nw !== 2 || rest !== null || !(ll = parseLL(w[0])) || (st = word(w[1], CHQ_ST)) < 0) return null;
      return Object.assign(m, { type: CQ.POS, hasPos: true, lat: ll[0], lon: ll[1], st });
    case 'S':
      if (nw !== 1 || (st = word(w[0], CHQ_ST)) < 0) return null;
      return Object.assign(m, { type: CQ.STAT, st, note: rest !== null ? clean(rest, CHQ_NOTE) : '' });
    case 'H':
      if (nw !== 1) return null;
      if (w[0] !== '-') { if (!(ll = parseLL(w[0]))) return null; Object.assign(m, { hasPos: true, lat: ll[0], lon: ll[1] }); }
      return Object.assign(m, { type: CQ.HELP, st: ST.HELP, note: rest !== null ? clean(rest, CHQ_NOTE) : '' });
    case 'R': {
      if (nw !== 1 || rest !== null || !digits(w[0])) return null;
      const s = Number(w[0]); if (s < 1 || s > 999) return null;
      return Object.assign(m, { type: CQ.ROLL, seq: s });
    }
    case 'A': {
      if (nw < 2 || !digits(w[0])) return null;
      const s = Number(w[0]); if (s < 1 || s > 999 || (st = word(w[1], CHQ_ST)) < 0) return null;
      if (nw === 3) { if (rest !== null || !(ll = parseLL(w[2]))) return null; Object.assign(m, { hasPos: true, lat: ll[0], lon: ll[1] }); }
      return Object.assign(m, { type: CQ.ANS, seq: s, st });
    }
    case 'M':
      if (nw < 2 || !idOk(w[0])) return null;
      m.id = w[0];
      if (w[1] === 'DEL') { if (nw !== 2 || rest !== null) return null; m.type = CQ.UNMARK; return m; }
      if (nw !== 3 || (k = word(w[1], CHQ_MK)) < 0 || !(ll = parseLL(w[2]))) return null;
      return Object.assign(m, { type: CQ.MARK, kind: k, hasPos: true, lat: ll[0], lon: ll[1], note: rest !== null ? clean(rest, 25) : '' });
    case 'T':
      if (nw !== 1 || rest === null || (k = word(w[0], CHQ_RP)) < 0) return null;
      return Object.assign(m, { type: CQ.REPORT, kind: k, note: clean(rest, NOTE_BUF) });
  }
  return null;
}

// ---- building (all fit well under MeshCore's text limit) ----
export const ll = (la, lo) => `${la.toFixed(5)},${lo.toFixed(5)}`;
export const makePos = (la, lo, st) => `^P ${ll(la, lo)} ${CHQ_ST[st]}`;
export function makeStat(st, note) { const c = clean(note, CHQ_NOTE); return c ? `^S ${CHQ_ST[st]} ${c}` : `^S ${CHQ_ST[st]}`; }
export function makeHelp(pos, note) { const l = pos ? ll(pos[0], pos[1]) : '-', c = clean(note, CHQ_NOTE); return c ? `^H ${l} ${c}` : `^H ${l}`; }
export const makeLabels = (labels) => `^L ${Array.from({ length: CHQ_LABELS }, (_, i) => labels?.[i] || '').join('|')}`;
export const makeRoll = (seq) => `^R ${seq}`;
export const makeAns = (seq, st, pos) => (pos ? `^A ${seq} ${CHQ_ST[st]} ${ll(pos[0], pos[1])}` : `^A ${seq} ${CHQ_ST[st]}`);
export function makeMark(id, kind, la, lo, label) { const c = clean(label, 25); return c ? `^M ${id} ${CHQ_MK[kind]} ${ll(la, lo)} ${c}` : `^M ${id} ${CHQ_MK[kind]} ${ll(la, lo)}`; }
export const makeUnmark = (id) => `^M ${id} DEL`;
export function makeReport(kind, text) { const c = clean(text, NOTE_BUF); return `^T ${CHQ_RP[kind]} ${c || '-'}`; }

// a parsed message as one friendly line for the chat, word for word as the console and handhelds show it
export function describe(m) {
  const p = m.hasPos ? ll(m.lat, m.lon) : '';
  switch (m.type) {
    case CQ.POS: return `[Chasqui] Position ${p} · ${CHQ_ST[m.st]}`;
    case CQ.STAT: return `[Chasqui] Status ${CHQ_ST[m.st]}${m.note ? ': ' : ''}${m.note}`;
    case CQ.HELP: return `[Chasqui] NEEDS HELP${p ? ' at ' : ''}${p}${m.note ? ': ' : ''}${m.note}`;
    case CQ.ROLL: return `[Chasqui] Roll call #${m.seq}: answer with your status`;
    case CQ.ANS: return `[Chasqui] Roll call #${m.seq} answer: ${CHQ_ST[m.st]}`;
    case CQ.MARK: return `[Chasqui] Marker ${CHQ_MK[m.kind]}${m.note ? ' ' : ''}${m.note} at ${p}`;
    case CQ.UNMARK: return '[Chasqui] Marker removed';
    case CQ.REPORT: return `[Chasqui] ${CHQ_RP[m.kind]} report: ${m.note}`;
    case CQ.LABELS: {
      let o = '[Chasqui] Status buttons:';
      for (let i = 0; i < CHQ_LABELS; i++) if (m.labels[i] || i < 4) o += ` ${CHQ_ST[CHQ_LABEL_ST[i]]}=${m.labels[i] || CHQ_ST[CHQ_LABEL_ST[i]]}`;
      return o;
    }
  }
  return '';
}

// ---- team code: the 16-byte channel key as 26 Crockford base32 characters, shown "XXXX-XXXX-...-XX" ----
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function codeMake(key) {
  let o = '', bits = 0, acc = 0, k = 0;
  for (let i = 0; i < 16; i++) {
    acc = ((acc << 8) | key[i]) & 0xFFFF; bits += 8;
    while (bits >= 5) { bits -= 5; if (k && k % 4 === 0) o += '-'; o += B32[(acc >> bits) & 31]; k++; }
  }
  if (bits) { if (k % 4 === 0) o += '-'; o += B32[(acc << (5 - bits)) & 31]; }
  return o;
}
// typed code -> key (Uint8Array(16)) or null. Dashes/spaces ignored, lower case ok, O->0, I/L->1. The spare bits must be 0.
export function codeParse(input) {
  const v = [];
  for (let c of String(input ?? '')) {
    if (c === '-' || c === ' ') continue;
    c = c.toUpperCase();
    if (c === 'O') c = '0'; else if (c === 'I' || c === 'L') c = '1';
    const q = B32.indexOf(c);
    if (q < 0 || c.length !== 1 || v.length >= 26) return null;
    v.push(q);
  }
  if (v.length !== 26) return null;
  const key = new Uint8Array(16); let acc = 0, bits = 0, o = 0;
  for (const x of v) { acc = ((acc << 5) | x) & 0xFFFF; bits += 5; if (bits >= 8) { bits -= 8; key[o++] = (acc >> bits) & 0xFF; } }
  return o === 16 && (acc & ((1 << bits) - 1)) === 0 ? key : null;
}
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(s) {
  if (typeof s !== 'string' || !/^([0-9a-f]{2})*$/i.test(s)) return null;
  return Uint8Array.from(s.match(/../g) || [], (x) => parseInt(x, 16));
}
// team name rules, as on the console and handhelds: 1-23 characters, not starting with #, no control characters.
// Spaces at either end are dropped first (the handhelds' keyboards add them easily).
export function teamName(s) {
  const t = String(s ?? '').replace(/^ +| +$/g, '');
  if (!t || utf8len(t) > 23 || t[0] === '#' || /[\x00-\x1f\x7f]/.test(t)) return null;
  return t;
}
