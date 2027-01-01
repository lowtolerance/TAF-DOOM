// Client half: packets in, 320 by 200 pictures and sounds out. Knows rooms, pictures and a flat drawing list, and no game.
import { ART, HAS, LIMIT, Listener, OPS, Packet, unsqueeze } from './wire.js';
import { unsquash } from './squash.js';
import { Rooms, tablesMatch } from './rooms.js';

export const W = 320, H = 200, DRAG = 0xe800;
const mul = (a, b) => ((a >> 16) * b + Math.floor((a & 0xffff) * b / 65536)) | 0;
/** A 16.16 number. Whole ones are shorter. */
export const readFixed = r => r.u() ? r.v() | 0 : r.v() << 16;

/** Pictures and sounds. Everything has a size and an average color before it arrives. */
export class Store {
  lumps = new Map(); textures = new Map(); clips = new Map(); movedTextures = new Map(); movedFlats = new Map();
  shades = Uint8Array.from({ length: 34 * 256 }, (_, i) => i & 255); firstFlat = 0; shadeLump = -1;
  picture(id) { const p = this.lumps.get(id); if (!p) throw Error('Unknown picture'); return p; }
  texture(id) { const t = this.textures.get(id); if (!t) throw Error('Unknown texture'); return t; }
  size(id) { return id ? this.texture(id) : { h: 0 }; }
  shown(id) { return this.movedTextures.get(id) ?? id; }
  tile(id) { const p = this.picture(this.firstFlat + (this.movedFlats.get(id) ?? id)); return { b: p.ready ? p.b : null, color: p.color, id: p.id }; }
  settle(t) {
    if (t.ready || !t.runs || !t.need.every(id => this.lumps.get(id)?.ready)) return;
    t.from = []; t.at = [];
    for (const [n, lump, at, step] of t.runs) for (let i = 0; i < n; i++) { t.from.push(this.lumps.get(lump).b); t.at.push(at + step * i); }
    if (t.from.length <= t.mask) throw Error('Bad texture');
    t.ready = true;
  }
}

export class Client {
  /** sound: { play, adjust, stop, song }, as the game's own host expects, plus clip(id, bytes, rate) when one has arrived. */
  constructor({ sound = null } = {}) {
    if (!tablesMatch) throw Error('This browser rounds angles differently. The picture would not match.');
    this.book = new Listener(); this.sound = sound;
    this.screen = new Uint8Array(W * H); this.back = new Uint8Array(W * 32);
    this.store = new Store(); this.rooms = new Rooms(this.store, this.screen);
    this.view = { x: 0, y: 0, z: 0, a: 0, extra: 0, shade: 0, size: '', held: [], d: [0, 0, 0, 0], push: [0, 0] };
    this.rooms.view = this.view;
    this.list = []; this.rank = 0;
    this.palettes = []; this.palette = new Uint8Array(768);
  }
  /** One packet. Returns the picture as palette numbers, and the palette as red, green, blue. Both are reused. */
  frame(packet) {
    this.begin();
    this.finish(new Packet(this.book, packet));
    return { picture: this.screen, palette: this.palette };
  }
  /** Everything in motion keeps moving as it did. The packet then only holds what went differently. */
  begin() {
    const { view: v, rooms } = this;
    for (let i = 0; i < 2; i++) v.d[i] = mul(v.d[i], DRAG) + v.push[i] | 0;
    v.x = v.x + v.d[0] | 0; v.y = v.y + v.d[1] | 0; v.z = v.z + v.d[2] | 0; v.a = v.a + v.d[3] | 0;
    for (const s of v.held) { s.x = s.x + s.dx | 0; s.y = s.y + s.dy | 0; }
    for (const t of rooms.things.values()) if (t.drift) { t.x = t.x + t.dx | 0; t.y = t.y + t.dy | 0; t.z = t.z + t.dz | 0; t.part = null; }
  }
  finish(r) {
    const has = r.at('has').u();
    if (has & HAS.art) this.#art(r);
    if (has & HAS.rooms) this.#rooms(r);
    if (has & HAS.things) this.#things(r);
    if (has & HAS.view) this.#view(r);
    if (has & HAS.list) this.list = readList(r, this.list);
    for (const o of this.list) this.#draw(o);
    if (has & HAS.fix) for (let n = r.at('fixes').u(), at = 0; n--;) {
      at += r.at('fix').u();
      let k = r.u();
      if (at + k > W * H) throw Error('Bad fix');
      while (k--) this.screen[at++] = r.at('dot').byte();
    }
    if (has & HAS.sound) this.#sounds(r);
    if (has & HAS.colors) this.#colors(r);
    if (!r.done) throw Error('Packet length mismatch');
  }

  #art(r) {
    const { store } = this;
    for (let n = r.at('arts').u(); n--;) {
      const kind = r.at('art').byte();
      r.at('art' + kind);
      if (kind === ART.meta) {
        const p = { id: r.below(LIMIT.lumps + LIMIT.textures), w: r.below(4096), h: r.below(4096), left: r.v(), top: r.v(), color: r.byte(), size: r.below(LIMIT.bytes), packed: r.below(LIMIT.bytes), got: 0 };
        p.column = u => p.b[8 + u * 4] | p.b[9 + u * 4] << 8 | p.b[10 + u * 4] << 16;
        store.lumps.set(p.id, p);
        const use = r.byte();
        if (use === 1) store.shadeLump = p.id; else if (use === 2) store.firstFlat = p.id - r.u();
      } else if (kind === ART.lump) {
        const p = store.picture(r.u()), a = r.raw(r.u());
        p.z ??= new Uint8Array(p.packed);
        if (p.ready || p.got + a.length > p.packed) throw Error('Bad picture');
        p.z.set(a, p.got); p.got += a.length;
        if (p.got < p.packed) continue;
        // The server's own copy is handed the picture as it was.
        p.b = this.known?.(p.id) ?? unsquash(p.z, p.size); p.z = null; p.ready = true;
        if (p.id === store.shadeLump) { if (p.size < 34 * 256) throw Error('Bad shades'); store.shades = p.b; }
        for (const t of store.textures.values()) store.settle(t);
      } else if (kind === ART.size) {
        const id = r.below(LIMIT.textures);
        store.textures.set(id, { mask: r.below(4096), h: r.below(4096), color: r.byte(), ready: false });
      } else if (kind === ART.texture) {
        const t = store.texture(r.u()), runs = [];
        for (let k = r.below(4097), total = 0; k--;) { const one = [r.below(4097), r.u(), r.u(), r.v()]; if ((total += one[0]) > 4096) throw Error('Bad texture'); runs.push(one); }
        t.runs = runs; t.need = [...new Set(runs.map(a => a[1]))];
        store.settle(t);
      } else if (kind === ART.clip) {
        const id = r.u(), from = r.u();
        if (!from) store.clips.set(id, { rate: r.below(65536), n: r.below(LIMIT.bytes), b: new Uint8Array(r.below(LIMIT.bytes)), got: 0 });
        const c = store.clips.get(id), a = r.raw(r.u());
        if (!c || from !== c.got || from + a.length > c.b.length) throw Error('Bad sound');
        c.b.set(a, from); c.got += a.length;
        if (c.got === c.b.length) { c.ready = true; if (this.sound?.clip) this.sound.clip(id, unsqueeze(c.b, c.n), c.rate); }
      } else if (kind === ART.moved) { const m = r.byte() ? store.movedFlats : store.movedTextures; m.set(r.below(LIMIT.textures), r.below(LIMIT.textures)); } else throw Error('Unknown art');
    }
  }
  #rooms(r) {
    const { rooms: R } = this;
    if (r.at('level').byte()) { R.clear(); R.root = r.v(); R.sky = r.u(); R.skyPic = r.u(); R.skyAt = readFixed(r); }
    for (let n = r.at('nodes').u(), id = 0; n--;) {
      id += r.at('node').v();
      const a = new Int32Array(14);
      a[0] = readFixed(r); a[1] = readFixed(r); a[2] = readFixed(r); a[3] = readFixed(r);
      for (let i = 4; i < 12; i++) a[i] = a[i % 4 < 2 ? 1 : 0] + readFixed(r);
      a[12] = id + r.v(); a[13] = id + r.v();
      if (id < 0 || id >= LIMIT.rooms) throw Error('Bad room');
      // A branch leads to a lower number, so a walk always ends.
      if (a[12] >= id || a[13] >= id) throw Error('Bad room');
      R.nodes[id] = a;
    }
    for (let n = r.at('parts').u(), id = 0, x = 0, y = 0; n--;) {
      id += r.at('part').v();
      const p = { room: r.below(LIMIT.rooms), walls: [] };
      for (let k = r.below(4096); k--;) {
        r.at('wall');
        const w = { x1: x + readFixed(r) | 0, y1: y + readFixed(r) | 0 };
        x = w.x2 = w.x1 + readFixed(r) | 0; y = w.y2 = w.y1 + readFixed(r) | 0;
        w.angle = r.u() * 65536 >>> 0; w.offset = readFixed(r); w.side = r.below(LIMIT.rooms); w.back = r.below(LIMIT.rooms) - 1; w.peg = r.byte();
        p.walls.push(w);
      }
      if (id < 0 || id >= LIMIT.rooms) throw Error('Bad room');
      R.parts[id] = p;
      for (const t of R.things.values()) t.part = null;
    }
    for (let n = r.at('rooms').u(), id = 0; n--;) {
      id += r.at('room').v();
      const m = r.byte(), o = R.rooms[id] ??= { low: 0, high: 0, floor: 0, roof: 0, light: 0 };
      if (m & 1) o.low = o.low + readFixed(r) | 0;
      if (m & 2) o.high = o.high + readFixed(r) | 0;
      if (m & 4) o.floor = r.below(LIMIT.textures);
      if (m & 8) o.roof = r.below(LIMIT.textures);
      if (m & 16) o.light += r.v();
    }
    for (let n = r.at('sides').u(), id = 0; n--;) {
      id += r.at('side').v();
      const m = r.byte(), o = R.sides[id] ??= { x: 0, y: 0, up: 0, down: 0, mid: 0 };
      if (m & 1) o.x = o.x + readFixed(r) | 0;
      if (m & 2) o.y = o.y + readFixed(r) | 0;
      if (m & 4) o.up = r.below(LIMIT.textures);
      if (m & 8) o.down = r.below(LIMIT.textures);
      if (m & 16) o.mid = r.below(LIMIT.textures);
    }
    if (R.rooms.length > LIMIT.rooms || R.sides.length > LIMIT.rooms) throw Error('Bad room');
  }
  #things(r) {
    const { things } = this.rooms;
    for (let n = r.at('things').u(), id = 0; n--;) {
      id += r.at('thing').v();
      const m = r.byte();
      if (!m) { things.delete(id); continue; }
      let t = things.get(id);
      if (!t) { if (things.size > 8192) throw Error('Too many things'); things.set(id, t = { x: 0, y: 0, z: 0, pic: 0, look: 0, dx: 0, dy: 0, dz: 0, rank: ++this.rank }); }
      if (t.drift && m & 7) { t.x -= t.dx; t.y -= t.dy; t.z -= t.dz; }
      if (m & 7) { t.dx = m & 1 ? r.at('tx').v() : 0; t.dy = m & 2 ? r.at('ty').v() : 0; t.dz = m & 4 ? r.at('tz').v() : 0; t.x = t.x + t.dx | 0; t.y = t.y + t.dy | 0; t.z = t.z + t.dz | 0; t.part = null; }
      if (m & 8) t.pic += r.at('tpic').v();
      if (m & 16) t.look = r.at('tlook').byte();
      t.drift = !!(m & 32);
      if (m & 64) t.rank = ++this.rank;
    }
  }
  #view(r) {
    const { view: v } = this, m = r.at('view').u();
    if (m & 1) { const e = r.at('x').v(); v.push[0] += e; v.d[0] += e; v.x = v.x + e | 0; }
    if (m & 2) { const e = r.at('y').v(); v.push[1] += e; v.d[1] += e; v.y = v.y + e | 0; }
    if (m & 4) { const e = r.at('z').v(); v.d[2] += e; v.z = v.z + e | 0; }
    if (m & 8) { const e = readFixed(r.at('a')); v.d[3] = v.d[3] + e | 0; v.a = v.a + e | 0; }
    r.at('rare' + m);
    if (m & 16) v.extra += r.v();
    if (m & 32) v.shade = r.below(34);
    if (m & 64) this.rooms.ink = r.below(50);
    if (m & 128) this.rooms.resize(r.u(), r.u(), r.u(), r.u());
    if (m & 256) v.held = Array.from({ length: r.below(5) }, (_, i) => v.held[i] ?? { pic: 0, x: 0, y: 0, look: 0, dx: 0, dy: 0 });
    for (let i = 0; i < v.held.length; i++) {
      const s = v.held[i], k = m >> 9 + i * 4;
      if (k & 1) s.pic += r.at('hpic').v();
      if (k & 2) { const e = r.at('hx').v(); s.dx += e; s.x = s.x + e | 0; }
      if (k & 4) { const e = r.at('hy').v(); s.dy += e; s.y = s.y + e | 0; }
      if (k & 8) s.look = r.at('hlook').byte();
    }
  }
  #draw([k, ...a]) {
    const { screen: s, store } = this, to = b => b ? this.back : s;
    switch (OPS[k][0]) {
      case 'view': if (!this.rooms.w) throw Error('No view'); this.rooms.draw(); break;
      case 'stamp': stamp(to(a[0]), store.picture(a[1]), a[2], a[3], a[4]); break;
      case 'copy': {
        const [f, sx, sy, w, h, t, x, y] = a, from = to(f), dst = to(t);
        if (sx < 0 || x < 0 || sx + w > W || x + w > W || sy < 0 || y < 0 || (sy + h) * W > from.length || (y + h) * W > dst.length) throw Error('Bad copy');
        for (let j = 0; j < h; j++) dst.set(from.subarray((sy + j) * W + sx, (sy + j) * W + sx + w), (y + j) * W + x);
        break;
      }
      case 'box': for (let y = Math.max(0, a[1]); y < Math.min(H, a[1] + a[3]); y++) s.fill(a[4], y * W + Math.max(0, a[0]), y * W + Math.max(0, Math.min(W, a[0] + a[2]))); break;
      case 'line': line(s, a); break;
      case 'tiles': { const { b } = store.picture(a[0]); if (b?.length >= 4096) for (let i = 0; i < W * H; i++) s[i] = b[(i / W & 63) << 6 | i % W & 63]; break; }
      case 'keep': this.old = s.slice(); break;
      case 'melt': { // this picture runs down over the kept one, in columns two wide
        this.fresh = s.slice();
        // A starting height, then a step of -1, 0 or 1 from each column to the next, ten steps to a number.
        const y = this.drops = new Int32Array(W / 2).fill(a[0]);
        for (let i = 1; i < W / 2; i++) y[i] = y[i - 1] + Math.floor(a[1 + Math.floor((i - 1) / 10)] / 3 ** ((i - 1) % 10)) % 3 - 1;
        if (!this.old) throw Error('Nothing to melt');
        s.set(this.old);
        break;
      }
      case 'step': {
        const { old, fresh, drops: y } = this;
        if (!old || !fresh) throw Error('Nothing to melt');
        for (let n = Math.min(64, a[0]); n-- > 0;) for (let i = 0; i < W / 2; i++) y[i] = y[i] < 0 ? y[i] + 1 : Math.min(H, y[i] + (y[i] < 16 ? y[i] + 1 : 8));
        for (let i = 0; i < W; i++) { const d = Math.max(0, y[i >> 1]); for (let j = 0; j < H; j++) s[j * W + i] = j < d ? fresh[j * W + i] : old[(j - d) * W + i]; }
        break;
      }
    }
  }
  #sounds(r) {
    const { sound } = this;
    for (let n = r.at('sounds').u(); n--;) {
      const k = r.at('sound').byte();
      r.at('sound' + k);
      if (k === 0) { const e = { id: r.u(), channel: r.byte(), volume: r.byte(), pan: r.u() }; sound?.play(e); }
      else if (k === 1) { const e = { channel: r.byte(), volume: r.byte(), pan: r.u() }; sound?.adjust(e); }
      else if (k === 2) { const c = r.byte(); sound?.stop(c); }
      else if (k === 3) { const what = r.byte(), lump = r.u(), value = r.v(); sound?.song(['stop', 'play', 'pause', 'resume', 'volume'][what], lump, value); }
      else throw Error('Unknown sound');
    }
  }
  #colors(r) {
    const k = r.at('colors').u();
    if (k) { this.palette = this.palettes[k - 1]; if (!this.palette) throw Error('Unknown colors'); return; }
    const base = this.palettes[0], p = new Uint8Array(768);
    const fit = base ? [0, 1, 2].map(() => [r.v(), r.v()]) : null, rest = Array.from({ length: 768 }, () => r.at('tint').byte());
    for (let i = 0; i < 768; i++) p[i] = (fit ? blend(fit[i % 3], base[i]) : 0) + rest[i];
    this.palettes.push(p); this.palette = p;
    if (this.palettes.length > 64) throw Error('Too many colors');
  }
}
export const blend = ([a, b], v) => Math.max(0, Math.min(255, v * a + b + 128 >> 8));

// The new drawing list: how many to keep from the front and back of the old one, and what goes between.
function readList(r, old) {
  r.at('list');
  const a = r.below(old.length + 1), b = r.below(old.length + 1 - a), out = old.slice(0, a), last = [];
  for (let n = r.below(20000), i = a; n--; i++) {
    const k = r.at('draw').byte();
    r.at('draw' + k);
    if (!OPS[k]) throw Error('Unknown drawing');
    const was = old[i]?.[0] === k ? old[i] : last[k] ?? [], o = [k];
    for (let j = 1; j <= OPS[k][1]; j++) o.push((was[j] ?? 0) + r.v());
    out.push(last[k] = o);
  }
  return [...out, ...old.slice(old.length - b)];
}

// A picture with see-through parts. One still arriving is left out.
function stamp(s, p, x, y, flip) {
  const { b, w } = p;
  if (!b) return;
  for (let i = 0; i < w; i++) {
    const X = x + i;
    if (X < 0 || X >= W) continue;
    for (let at = p.column(flip ? w - 1 - i : i), top; at < b.length && (top = b[at]) !== 255; at += b[at + 1] + 4)
      for (let j = 0, n = b[at + 1]; j < n; j++) { const o = (y + top + j) * W + X; if (o >= 0 && o < s.length) s[o] = b[at + 3 + j]; }
  }
}
function line(s, [x, y, X, Y, c]) {
  if ([x, X].some(v => v < 0 || v >= W) || [y, Y].some(v => v < 0 || v >= H)) throw Error('Bad line');
  const ax = Math.abs(X - x) * 2, ay = Math.abs(Y - y) * 2, sx = X < x ? -1 : 1, sy = Y < y ? -1 : 1;
  if (ax > ay) for (let d = ay - ax / 2; ; x += sx, d += ay) { s[y * W + x] = c; if (x === X) return; if (d >= 0) { y += sy; d -= ax; } }
  else for (let d = ax - ay / 2; ; y += sy, d += ax) { s[y * W + x] = c; if (y === Y) return; if (d >= 0) { x += sx; d -= ay; } }
}
