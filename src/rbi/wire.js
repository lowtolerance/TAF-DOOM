// What travels, shared by both halves. Runs in Node and in a browser.
import { Get, Put } from './squash.js';

// Numbers are first written down as a list, each with the name of what it means. Coding them comes last.
const KIND = { u: 0, v: 1, byte: 2, raw: 3 };
export class Out {
  t = []; name = ''; k = 0;
  /** What the next numbers are. Each kind learns its own habits. */
  at(name) { this.name = name; this.k = 0; return this; }
  u(n) { this.t.push(KIND.u, this.name + this.k++, n); }
  v(n) { this.t.push(KIND.v, this.name + this.k++, n); }
  byte(n) { this.t.push(KIND.byte, this.name + this.k++, n); }
  raw(a) { this.t.push(KIND.raw, '', a); }
  get length() { return this.t.length; }
}
class Reader {
  name = ''; k = 0;
  at(name) { this.name = name; this.k = 0; return this; }
  u() { return this.take(KIND.u, this.name + this.k++); }
  v() { return this.take(KIND.v, this.name + this.k++); }
  byte() { return this.take(KIND.byte, this.name + this.k++); }
  raw(n) { return this.take(KIND.raw, '', n); }
  /** A count or a place in a list, refused when it is out of range. */
  below(limit) { const n = this.u(); if (n >= limit) throw Error('Number out of range'); return n; }
}
/** Reads the list straight back, for the server's own copy of the client. */
export class Same extends Reader {
  constructor(t) { super(); this.t = t; this.i = 0; }
  take(kind, name) { const { t, i } = this; if (t[i] !== kind || t[i + 1] !== name) throw Error(`Expected ${name}, got ${t[i + 1]}`); this.i += 3; return t[i + 2]; }
  get done() { return this.i === this.t.length; }
}

const HALF = 32768, zig = n => n >= 0 ? n * 2 : -n * 2 - 1, zag = n => n % 2 ? -(n + 1) / 2 : n / 2;
/** What one kind of number has looked like so far: chances, and the last eight values. */
class Habit {
  p = new Uint16Array(1024).fill(HALF); c = new Uint8Array(1024); last = [];
  learn(i, b) { const c = this.c[i]; this.p[i] += ((b ? 64 : 65472) - this.p[i]) / (c + 1.5) | 0; if (c < 24) this.c[i]++; }
}
/** Codes named numbers. Writer and reader each keep one for as long as the connection lasts. */
export class Book {
  habits = new Map();
  /** bit(b, p) writes or reads one. tree: a number of a fixed size, most significant bit first. */
  #tree(h, from, bits, n) {
    let node = 1;
    for (let k = bits - 1; k >= 0; k--) { const i = from + node, b = this.bit(n >> k & 1, h.p[i]); h.learn(i, b); node = node << 1 | b; }
    return node - (1 << bits);
  }
  number(name, n, writing) {
    let h = this.habits.get(name);
    if (!h) { if (this.habits.size > 4096) throw Error('Too many names'); this.habits.set(name, h = new Habit()); }
    // Seen lately? Then only its place in line.
    const { last } = h, at = writing ? last.indexOf(n) : -1, fresh = this.bit(at >= 0 ? 0 : 1, h.p[0]);
    h.learn(0, fresh);
    if (!fresh) {
      const i = this.#tree(h, 8, 3, at);
      if (i >= last.length) throw Error('Bad number');
      [n] = last.splice(i, 1); last.unshift(n);
      return n;
    }
    // How long it is, then its top three bits by habit, then the rest as they are.
    const size = this.#tree(h, 64, 6, writing ? Math.floor(Math.log2(n + 1)) : 0), top = Math.min(3, size);
    let m = this.#tree(h, 128 + size * 8, top, writing ? Math.floor((n + 1 - 2 ** size) / 2 ** (size - top)) : 0);
    for (let k = size - top - 1; k >= 0; k--) m = m * 2 + this.bit(writing ? Math.floor((n + 1) / 2 ** k) % 2 : 0, HALF);
    n = 2 ** size + m - 1;
    last.unshift(n); if (last.length > 8) last.pop();
    return n;
  }
  byteOf(name, n) {
    let h = this.habits.get(name);
    if (!h) { if (this.habits.size > 4096) throw Error('Too many names'); this.habits.set(name, h = new Habit()); }
    return this.#tree(h, 0, 8, n);
  }
}
export class Writer extends Book {
  put = new Put();
  bit(b, p) { this.put.bit(b, p); return b; }
  packet(t) {
    this.put.start();
    for (let i = 0; i < t.length; i += 3) {
      const [kind, name, n] = [t[i], t[i + 1], t[i + 2]];
      if (kind === KIND.byte) this.byteOf(name, n);
      else if (kind === KIND.raw) for (const v of n) for (let k = 7; k >= 0; k--) this.put.bit(v >> k & 1, HALF);
      else this.number(name, kind === KIND.v ? zig(n) : n, true);
    }
    return this.put.end();
  }
}
export class Packet extends Reader {
  constructor(book, bytes) { super(); this.book = book; book.get = new Get(bytes); }
  take(kind, name, n) {
    const { book } = this;
    if (book.get.spent) throw Error('Packet ended early');
    if (kind === KIND.byte) return book.byteOf(name, 0);
    if (kind === KIND.raw) { const out = new Uint8Array(n); for (let i = 0; i < n; i++) { let v = 0; for (let k = 0; k < 8; k++) v = v << 1 | book.get.bit(HALF); out[i] = v; } return out; }
    const v = book.number(name, 0, false);
    return kind === KIND.v ? zag(v) : v;
  }
  get done() { return !this.book.get.spent; }
}
export class Listener extends Book { bit(b, p) { return this.get.bit(p); } }

// Sections of a packet, in the order they travel. A frame with none of them is an empty packet.
export const HAS = { art: 1, rooms: 2, things: 4, view: 8, list: 16, fix: 32, sound: 64, colors: 128 };
// The flat drawing list. Each name has its number of fields.
export const OPS = [['view', 0], ['stamp', 5], ['copy', 8], ['box', 5], ['line', 5], ['tiles', 1], ['keep', 0], ['melt', 17], ['step', 1]];
export const OP = Object.fromEntries(OPS.map(([n], i) => [n, i]));
export const ART = { meta: 0, lump: 1, texture: 2, clip: 3, size: 4, moved: 5 };
export const LIMIT = { lumps: 65536, textures: 8192, rooms: 65536, bytes: 1 << 22 };

// Four bits a sample, each guessing from the last. IMA's tables.
const STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const MOVE = [-1, -1, -1, -1, 2, 4, 6, 8];
const next = (s, c) => {
  const k = STEP[s.at];
  let d = k >> 3;
  if (c & 1) d += k >> 2;
  if (c & 2) d += k >> 1;
  if (c & 4) d += k;
  s.v = Math.max(-32768, Math.min(32767, s.v + (c & 8 ? -d : d)));
  s.at = Math.max(0, Math.min(88, s.at + MOVE[c & 7]));
  return s.v;
};
// Which of the 16 steps comes next depends on how loud it is now and on the last one.
const habits = () => new Habit16();
class Habit16 {
  p = new Uint16Array(23 * 16 * 16).fill(HALF); c = new Uint8Array(23 * 16 * 16); last = 0;
  code(at, bit, n) {
    const from = ((at >> 2) * 16 + this.last) * 16;
    let node = 1;
    for (let k = 3; k >= 0; k--) { const i = from + node, b = bit(n >> k & 1, this.p[i]), c = this.c[i]; this.p[i] += ((b ? 64 : 65472) - this.p[i]) / (c + 1.5) | 0; if (c < 60) this.c[i]++; node = node << 1 | b; }
    return this.last = node & 15;
  }
}
/** Unsigned 8-bit samples to under four bits each, and back. Close, not exact. */
export function squeeze(pcm) {
  const o = new Put(), h = habits(), s = { v: 0, at: 0 }, bit = (b, p) => { o.bit(b, p); return b; };
  for (let i = 0; i < pcm.length; i++) {
    const d = (pcm[i] - 128 << 8) - s.v, c = Math.min(7, Math.floor(Math.abs(d) * 4 / STEP[s.at])) | (d < 0 ? 8 : 0);
    h.code(s.at, bit, c);
    next(s, c);
  }
  return o.end();
}
export function unsqueeze(data, n) {
  const g = new Get(data), h = habits(), out = new Uint8Array(n), s = { v: 0, at: 0 }, bit = (b, p) => g.bit(p);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, (next(s, h.code(s.at, bit, 0)) + 128 >> 8) + 128));
  return out;
}
