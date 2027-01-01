// Binary coding that learns as it goes. Every yes or no is charged by how surprising it was.
// Whole-number arithmetic only, so both halves always agree.
export class Put {
  constructor() { this.out = []; this.start(); }
  start() { this.low = 0; this.range = 0xffffffff; this.out.length = 0; }
  /** p: how likely a 0 is, out of 65536. */
  bit(b, p) {
    const r = (this.range >>> 16) * p;
    if (b) { this.low += r; this.range -= r; } else this.range = r;
    while (this.range < 0x1000000) this.#shift();
  }
  #shift() {
    // A carry runs back into what was already written.
    if (this.low >= 0x100000000) { this.low -= 0x100000000; this.#carry(); }
    this.out.push(Math.floor(this.low / 0x1000000)); this.low = (this.low % 0x1000000) * 256; this.range = this.range * 256;
  }
  #carry() { let i = this.out.length - 1; while (this.out[i] === 255) this.out[i--] = 0; this.out[i]++; }
  /** Close with as few bytes as will do. The reader takes missing ones for zeros. */
  end() {
    const top = this.low + this.range - 1;
    for (const unit of [0x100000000, 0x1000000, 0x10000, 0x100, 1]) {
      const v = Math.ceil(this.low / unit) * unit;
      if (v > top) continue;
      let n = v;
      if (n >= 0x100000000) { n -= 0x100000000; this.#carry(); }
      for (let d = 0x1000000; d >= 1; d /= 256) { this.out.push(Math.floor(n / d)); n %= d; }
      break;
    }
    while (this.out.at(-1) === 0) this.out.pop();
    return Uint8Array.from(this.out);
  }
}
export class Get {
  constructor(b) { this.b = b; this.i = 0; this.range = 0xffffffff; this.code = 0; for (let k = 0; k < 4; k++) this.code = this.code * 256 + this.#next(); }
  #next() { return this.b[this.i++] ?? 0; }
  bit(p) {
    const r = (this.range >>> 16) * p;
    let b = 0;
    if (this.code >= r) { b = 1; this.code -= r; this.range -= r; } else this.range = r;
    while (this.range < 0x1000000) { this.code = this.code * 256 + this.#next(); this.range = this.range * 256; }
    return b;
  }
  /** Has more been read than was there? A few bytes past the end are normal. */
  get spent() { return this.i > this.b.length + 8; }
}

// ---- pictures: guesses from several kinds of neighbor, weighed by how well each has been doing ----
const STRETCH = new Int16Array(4096), SQUASH = new Int16Array(4096);
for (let i = 0; i < 4096; i++) SQUASH[i] = Math.max(1, Math.min(4095, Math.round(4096 / (1 + Math.exp(-(i - 2048) / 256)))));
for (let p = 0, x = 0; p < 4096; p++) { while (x < 4095 && SQUASH[x] < p) x++; STRETCH[p] = x - 2048; }
const BITS = 16, SIZE = 1 << BITS;
class Guess {
  constructor(n) { this.n = n; this.t = Array.from({ length: n }, () => new Uint16Array(SIZE).fill(2048)); this.c = Array.from({ length: n }, () => new Uint8Array(SIZE)); this.at = new Int32Array(n); this.s = new Int32Array(n); this.w = new Int32Array(n * 256).fill(Math.round(65536 * 1.1 / n)); }
  /** contexts: one hash for each kind of neighbor. code(p, b) codes a bit and returns it. */
  byte(contexts, value, code) {
    const { n, t, c, at, s, w } = this;
    let node = 1;
    for (let k = 7; k >= 0; k--) {
      let dot = 0;
      for (let i = 0; i < n; i++) {
        const h = at[i] = (Math.imul(contexts[i] + node * 0x9e3779b1 | 0, 0x2545f491 + i * 2) >>> 32 - BITS);
        dot += (s[i] = STRETCH[t[i][h]]) * w[node * n + i];
      }
      const x = Math.max(-2047, Math.min(2047, dot / 65536 | 0)), p = SQUASH[x + 2048];
      const b = code(65536 - p * 16, value >> k & 1), err = ((b << 12) - p) * 10;
      for (let i = 0; i < n; i++) {
        const q = t[i], h = at[i], m = c[i][h];
        w[node * n + i] += s[i] * err + 0x2000 >> 14;
        q[h] += ((b << 12) - b - q[h]) / (m + 1.6) | 0;
        if (m < 30) c[i][h]++;
      }
      node = node << 1 | b;
    }
    return node & 255;
  }
}
// Columns of a picture run downward, so the pixel to the left is `tall` back. skip: places that hold nothing.
function pixels(n, tall, map, code, skip) {
  const g = new Guess(6), c = new Int32Array(6), at = i => i >= 0 ? map[i] : 0;
  for (let i = 0; i < n; i++) {
    if (skip && !skip[i]) continue;
    const up = at(i - 1), up2 = at(i - 2), left = at(i - tall), low = at(i - tall + 1), high = at(i - tall - 1), far = at(i - 2 * tall);
    c[0] = up | 1 << 16; c[1] = left | 2 << 16; c[2] = (up | left << 8) + (3 << 16); c[3] = (up | up2 << 8) + (4 << 16);
    c[4] = Math.imul(up | left << 8 | low << 16, 0x3d4d51cb) + 5; c[5] = Math.imul(left | far << 8 | high << 16, 0x1b873593) + 6;
    map[i] = g.byte(c, map[i], code);
  }
}
const writer = o => (p, b) => { o.bit(b, p); return b; }, reader = g => p => g.bit(p), HALF = 32768;
const plain = (code, bits, n) => { let v = 0; for (let k = bits - 1; k >= 0; k--) v = v * 2 + code(HALF, Math.floor(n / 2 ** k) % 2); return v; };
// A lump in Doom's picture format: a heading, where each column starts, and runs of pixels with a spare byte at each end.
function open(d) {
  const at = i => d[i] | d[i + 1] << 8, w = at(0), h = at(2);
  if (d.length < 12 || !w || w > 1024 || !h || h > 255 || 8 + w * 4 > d.length) return null;
  const map = new Uint8Array(w * h), full = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) for (let p = at(8 + x * 4) | at(10 + x * 4) << 16; ;) {
    if (p >= d.length) return null;
    if (d[p] === 255) break;
    if (d[p] + d[p + 1] > h || p + d[p + 1] + 4 > d.length) return null;
    for (let j = 0; j < d[p + 1]; j++) { const o = x * h + d[p] + j; if (full[o]) return null; full[o] = 1; map[o] = d[p + 3 + j]; }
    p += d[p + 1] + 4;
  }
  return { w, h, map, full, head: d.slice(0, 8) };
}
function close({ w, h, map, full, head }, spare) {
  const out = [...head], starts = [];
  for (let i = 0; i < w * 4; i++) out.push(0);
  for (let x = 0; x < w; x++) {
    starts.push(out.length);
    for (let y = 0; y < h; y++) {
      if (!full[x * h + y]) continue;
      let n = 1;
      while (y + n < h && full[x * h + y + n] && n < 254) n++;
      const run = map.subarray(x * h + y, x * h + y + n);
      out.push(y, n, spare ? run[0] : 0); for (const v of run) out.push(v); out.push(spare ? run[n - 1] : 0);
      y += n - 1;
    }
    out.push(255);
  }
  starts.forEach((s, x) => { for (let k = 0; k < 4; k++) out[8 + x * 4 + k] = s >> k * 8 & 255; });
  return Uint8Array.from(out);
}
// Which places hold a pixel, guessed from the one above, the one to the left and the one before that.
function holes(w, h, full, code) {
  const p = new Uint16Array(16).fill(HALF);
  for (let x = 0, i = 0; x < w; x++) for (let y = 0; y < h; y++, i++) {
    const k = (y ? full[i - 1] : 0) | (x ? full[i - h] : 0) << 1 | (x && y < h - 1 ? full[i - h + 1] : 0) << 2 | (x > 1 ? full[i - 2 * h] : 0) << 3, b = code(p[k], full[i]);
    p[k] += (b ? 128 - p[k] : 65408 - p[k]) >> 5; full[i] = b;
  }
}
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
/** Any bytes, smaller. tall: how far back a similar byte is likely to be. Exact. */
export function squash(data, tall = 4) {
  const q = open(data), o = new Put(), code = writer(o);
  const spare = q ? [0, 1].find(k => same(close(q, k), data)) : undefined;
  code(HALF, spare === undefined ? 0 : 1);
  if (spare === undefined) { plain(code, 12, tall); pixels(data.length, tall, data.slice(), code); return o.end(); }
  code(HALF, spare); for (const v of q.head) plain(code, 8, v);
  holes(q.w, q.h, q.full, code); pixels(q.map.length, q.h, q.map, code, q.full);
  return o.end();
}
export function unsquash(b, n) {
  const code = reader(new Get(b));
  if (!code(HALF)) { const out = new Uint8Array(n); pixels(n, plain(code, 12, 0), out, code); return out; }
  const spare = code(HALF), head = Uint8Array.from({ length: 8 }, () => plain(code, 8, 0)), w = head[0] | head[1] << 8, h = head[2] | head[3] << 8;
  if (!w || !h || w > 1024 || h > 255) throw Error('Bad picture');
  const q = { w, h, head, map: new Uint8Array(w * h), full: new Uint8Array(w * h) };
  holes(w, h, q.full, code); pixels(w * h, h, q.map, code, q.full);
  const out = close(q, spare);
  if (out.length !== n) throw Error('Bad picture');
  return out;
}
