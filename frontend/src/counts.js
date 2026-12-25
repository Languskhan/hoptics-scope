// Hoptics Scope — how many packets, minute by minute, counted from the packets openHop stored.
// openHop's own chart series can't be used for this: with its RRD store on, the packet counts it returns are the change in
// a per-second rate, not packets; and its "per hour" figures only look at the last 50 packets. No page code here.
// Tested by tests/test_counts.mjs.
const DAY = 1440, KEEP = 15 * DAY, REDO = 3, LIMIT = 50000;    // minutes; REDO: the newest minutes are always read again

export class Minutes {
  // get(from, to, limit) -> rows [{timestamp, transmitted}] between two times in seconds, newest first when cut off at limit
  constructor(get) { this.get = get; this.n = new Map(); this.tx = new Map(); this.from = this.to = null; this.line = Promise.resolve(); }
  async read(a, b) {
    const rows = await this.get(a * 60, b * 60, LIMIT);
    if (!Array.isArray(rows)) throw new Error("openHop's packet times weren't understood.");
    if (rows.length >= LIMIT && b - a > 1) { const m = (a + b) >> 1; await this.read(a, m); await this.read(m, b); return; }
    for (let i = a; i < b; i++) { this.n.delete(i); this.tx.delete(i); }
    for (const r of rows) {
      const i = Math.floor(Number(r?.timestamp) / 60); if (!(i >= a && i < b)) continue;
      this.n.set(i, (this.n.get(i) || 0) + 1); if (r.transmitted) this.tx.set(i, (this.tx.get(i) || 0) + 1);
    }
  }
  async fill(a, b) {
    if (this.to == null || a > this.to || b < this.from) { this.n.clear(); this.tx.clear(); this.from = this.to = b; }
    while (this.from > a) { const s = Math.max(a, this.from - DAY); await this.read(s, this.from); this.from = s; }
    let s = Math.max(this.from, Math.min(this.to, b) - REDO);
    while (s < b) { const e = Math.min(b, s + DAY); await this.read(s, e); s = e; this.to = Math.max(this.to, e); }
    const old = b - KEEP; if (this.from < old) { for (const m of [this.n, this.tx]) for (const k of m.keys()) if (k < old) m.delete(k); this.from = old; }
  }
  // one read at a time: this runs on a Pi
  ready(a, b) { const p = this.line.then(() => this.fill(a, b)); this.line = p.catch(() => {}); return p; }
  first() { let f = Infinity; for (const k of this.n.keys()) if (k < f) f = k; return f; }
  sum(a, b) { let n = 0, tx = 0; for (let i = a; i < b; i++) { n += this.n.get(i) || 0; tx += this.tx.get(i) || 0; } return { n, tx }; }

  // the last `hours`, up to the last whole minute: totals, and points [time, packets a minute] averaged over `step` minutes.
  // Time before openHop's first stored packet is null, not zero.
  async last(hours, now = Date.now() / 1000) {
    const b = Math.floor(now / 60), a = b - hours * 60, step = hours <= 1 ? 1 : hours <= 6 ? 5 : hours <= 24 ? 15 : 60;
    await this.ready(a, b);
    const first = this.first(), out = { step, ...this.sum(a, b), rx: [], sent: [], rest: [] };
    for (let i = a; i < b; i += step) {
      const t = (i + step / 2) * 60, s = this.sum(i, i + step), known = i + step > first;
      out.rx.push([t, known ? s.n / step : null]); out.sent.push([t, known ? s.tx / step : null]); out.rest.push([t, known ? (s.n - s.tx) / step : null]);
    }
    return out;
  }
  // packets between two times, or null when openHop's records don't go back that far
  async between(from, to) {
    const a = Math.floor(from / 60), b = Math.floor(to / 60), now = Math.floor(Date.now() / 60000);
    await this.ready(a, Math.max(b, now));
    return this.first() > a + 720 ? null : this.sum(a, b).n;
  }
}
