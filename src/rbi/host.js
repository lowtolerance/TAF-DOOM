// Server half: what Doom drew this tic in, one small packet out.
// It keeps a copy of the client. The copy says what the client already knows, and what it would get wrong.
import { ART, HAS, LIMIT, OP, OPS, Out, Same, Writer, squeeze } from './wire.js';
import { Client, W, H, blend } from './client.js';
import { side } from './rooms.js';
import { squash } from './squash.js';

const LOG = { view: 1, stamp: 2, copy: 3, box: 4, line: 5, tiles: 6, keep: 7, melt: 8, step: 9 };
const BLOCK = LIMIT.lumps; // joined texture columns are pictures numbered from here
// What goes first when there is not room for everything: shades, flat pictures, the weapon, cutouts, surfaces, sounds, songs.
const FIRST = { shades: 0, stamp: 1, held: 2, thing: 3, wall: 4, clip: 6, song: 7 };
const SONGS = ['stop', 'play', 'pause', 'resume', 'volume'];
const fixed = (o, n) => { n |= 0; if (n & 65535) { o.u(1); o.v(n); } else { o.u(0); o.v(n >> 16); } };

/** A game file and its artwork, packed once and shared by every caller. */
export class Library {
  #packs = new Map(); #clips = new Map();
  constructor(wad) {
    const v = new DataView(wad.buffer, wad.byteOffset, wad.byteLength), latin = new TextDecoder('latin1'), from = v.getInt32(8, true);
    this.lumps = Array.from({ length: v.getInt32(4, true) }, (_, i) => {
      const at = from + i * 16, start = v.getInt32(at, true);
      return { name: latin.decode(wad.subarray(at + 8, at + 16)).replace(/\0.*$/s, ''), data: wad.subarray(start, start + v.getInt32(at + 4, true)) };
    });
    this.named = new Map(this.lumps.map((l, i) => [l.name, i]));
  }
  pack(id, data, tall) { let z = this.#packs.get(id); if (!z) this.#packs.set(id, z = squash(data, tall)); return z; }
  clip(id, pcm) { let z = this.#clips.get(id); if (!z) this.#clips.set(id, z = squeeze(pcm)); return z; }
}

export class Host {
  #moved; #want = new Map(); #later = new Map(); #blank = new Set(); #pals = []; #pal = null; #level = -1; #loud = new Map(); #events = []; #played = new Set();
  #sizes = new Set(); #maps = [new Map(), new Map()]; #made = new Map(); #packed = new Map(); #songs = []; #stepped = new Map();
  /** library: shared by every caller of the same game. check: compare each picture and repair it. */
  constructor({ library, check = true }) {
    const { lumps, named } = library;
    Object.assign(this, { library, lumps, named, check });
    this.mirror = new Client(); this.writer = new Writer();
    this.mirror.known = id => this.#packed.get(id);
    this.stats = { repaired: 0, sections: {} };
    // Plug this into the game's sound hooks.
    this.sound = {
      play: ({ id, channel, volume, pan }) => { this.#events.push([0, id, channel, volume, pan]); this.#loud.set(channel, [volume, pan]); if (!this.#played.has(id)) { this.#played.add(id); this.#wantClip(id); } },
      adjust: ({ channel, volume, pan }) => {
        const was = this.#loud.get(channel);
        if (was && Math.abs(was[0] - volume) < 3 && Math.abs(was[1] - pan) < 6) return;
        this.#loud.set(channel, [volume, pan]); this.#events.push([1, channel, volume, pan]);
      },
      stop: channel => { if (this.#loud.delete(channel)) this.#events.push([2, channel]); },
      song: (what, lump, value) => {
        this.#events.push([3, SONGS.indexOf(what), lump, value]);
        if (what === 'play') this.#songs.push(this.named.get('GENMIDI'), lump);
      },
    };
  }
  /** Art the client already keeps from an earlier visit. Each is a picture, texture or clip key from `sent`. */
  get waiting() { return this.#want.size; }

  // ---- artwork ----
  #ask(key, rank) { const w = this.#want.get(key); if (w) { w.rank = Math.min(w.rank, rank); w.seen = this.tic; } }
  /** Tell the client about a picture, and queue its contents. Returns true once it is all there. */
  #picture(id, rank, data = this.lumps[id]?.data, tall) {
    const known = this.mirror.store.lumps.get(id);
    if (known) { if (!known.ready) this.#ask('p' + id, rank); return !!known.ready; }
    if (this.#sizes.has('p' + id)) { this.#ask('p' + id, rank); return false; }
    this.#sizes.add('p' + id);
    const name = this.lumps[id]?.name, flat = rank === FIRST.wall && id < BLOCK && data.length === 4096, image = rank > 0 && rank <= FIRST.thing;
    const at = i => data[i] | data[i + 1] << 8, s16 = i => at(i) << 16 >> 16;
    let color = 0;
    if (image) {
      const px = [];
      for (let u = 0; u < at(0); u++) for (let p = at(8 + u * 4) | at(10 + u * 4) << 16; data[p] !== 255 && p < data.length; p += data[p + 1] + 4) for (let j = 0; j < data[p + 1]; j += 3) px.push(data[p + 3 + j]);
      color = this.#average(px);
    } else if (flat) color = this.#average(data);
    const o = this.art, use = name === 'COLORMAP' ? 1 : flat ? 2 : 0;
    o.n++; o.at('art').byte(ART.meta); o.at('art0').u(id); o.u(image ? at(0) : flat ? 64 : 0); o.u(image ? at(2) : flat ? 64 : 0); o.v(image ? s16(4) : 0); o.v(image ? s16(6) : 0);
    o.byte(color); o.u(data.length); const z = this.library.pack(id, data, tall ?? (flat ? 64 : name === 'COLORMAP' ? 256 : name === 'GENMIDI' ? 36 : 4)); o.u(z.length); o.byte(use); this.#packed.set(id, data);
    if (use === 2) o.u(id - this.#moved[2]);
    this.#want.set('p' + id, { rank, seen: this.tic, data: z, at: 0, head: p => { p.at('art').byte(ART.lump); p.at('art1').u(id); } });
    return false;
  }
  #wantClip(id) {
    const d = this.lumps[id].data, n = Math.min(d.length - 8, d[4] | d[5] << 8 | d[6] << 16) - 32;
    if (n <= 0) return;
    const data = this.library.clip(id, d.subarray(24, 24 + n)), w = { rank: FIRST.clip, seen: this.tic, data, at: 0 };
    w.head = p => { p.at('art').byte(ART.clip); p.at('art3').u(id); p.u(w.at); if (!w.at) { p.u(d[2] | d[3] << 8); p.u(n); p.u(data.length); } };
    this.#want.set('c' + id, w);
  }
  #average(px) {
    let r = 0, g = 0, b = 0, best = 0, near = 1e9;
    const p = this.base;
    for (const c of px) { r += p[c * 3]; g += p[c * 3 + 1]; b += p[c * 3 + 2]; }
    const n = px.length || 1;
    for (let i = 0; i < 256; i++) { const d = (p[i * 3] - r / n) ** 2 + (p[i * 3 + 1] - g / n) ** 2 + (p[i * 3 + 2] - b / n) ** 2; if (d < near) { near = d; best = i; } }
    return best;
  }
  /** Make sure the client knows a texture's size. */
  #size(id) {
    if (!id || this.#sizes.has(id)) return;
    this.#sizes.add(id);
    const [mask, h] = this.doom.part('size', id), { px } = this.#columns(id), o = this.art;
    o.n++; o.at('art').byte(ART.size); o.at('art4').u(id); o.u(mask); o.u(h >> 16); o.byte(this.#average(px));
  }
  #columns(id) {
    const c = this.doom.part('texture', id), block = c[1] ? this.doom.bytes(c[0], c[1]) : null, px = [], runs = [];
    for (let x = 0; x * 2 + 2 < c.length; x++) {
      const lump = c[2 + x * 2] > 0 ? c[2 + x * 2] : BLOCK + id, at = c[3 + x * 2], r = runs.at(-1), b = lump < BLOCK ? this.lumps[lump].data : block;
      for (let j = 0; j < 64; j += 7) px.push(b[at + j] ?? 0);
      if (r && r[1] === lump && (r[0] === 1 || r[2] + r[3] * r[0] === at)) { if (r[0]++ === 1) r[3] = at - r[2]; } else runs.push([1, lump, at, 0]);
    }
    return { px, runs, block };
  }
  #texture(id) {
    const t = this.mirror.store.textures.get(id);
    if (t?.ready) return true;
    this.#size(id);
    const key = 't' + id;
    if (!this.#sizes.has(key)) {
      this.#sizes.add(key);
      const { runs, block } = this.#columns(id), o = this.art;
      for (const lump of new Set(runs.map(r => r[1]))) this.#picture(lump, FIRST.wall + .1, lump >= BLOCK ? block : undefined, lump >= BLOCK ? this.doom.part('size', id)[1] >> 16 : undefined);
      o.n++; o.at('art').byte(ART.texture); o.at('art2').u(id); o.u(runs.length);
      for (const r of runs) { o.u(r[0]); o.u(r[1]); o.u(r[2]); o.v(r[3]); }
      this.#made.set(key, runs.map(r => r[1]));
    } else for (const lump of this.#made.get(key)) this.#ask('p' + lump, FIRST.wall);
    return false;
  }
  #flat(n) { return this.#picture(this.#moved[2] + n, FIRST.wall); }
  // Put queued artwork into this packet, most wanted first, up to about `room` bytes once packed.
  #send(room) {
    let left = room;
    const o = this.art, { gaps } = this.mirror.rooms, turn = this.tic % 8,
      // On a slow line every fourth frame is for sounds and every eighth for songs, or they would wait behind the artwork for minutes.
      group = w => turn % 4 === 1 && w.rank === FIRST.clip ? .5 : turn === 3 && w.rank === FIRST.song ? .5 : w.rank >= FIRST.held && w.rank < FIRST.clip ? FIRST.held : w.rank;
    this.carried = 0;
    // In the view, what fills the most picture for the fewest bytes goes first.
    for (const [key, w] of this.#want) { w.worth = (gaps.get(+key.slice(1)) ?? 0) / (w.data.length - w.at + 50); if (key[0] === 'c') w.worth = 0; }
    for (const [key, w] of room === Infinity ? [...this.#want] : [...this.#want].sort(([, a], [, b]) => group(a) - group(b) || b.worth - a.worth || b.seen - a.seen || a.data.length - b.data.length)) {
      if (w.rank > 0 && left < 24) break;
      const n = w.rank === 0 ? w.data.length : Math.min(w.data.length - w.at, Math.max(24, Math.floor(left)));
      o.n++; w.head(o); o.u(n); o.raw(w.data.subarray(w.at, w.at + n));
      w.at += n; left -= n; this.carried += n;
      if (w.at === w.data.length) this.#want.delete(key);
    }
  }

  // ---- one frame ----
  /** frame: one of Doom's, with its log. room: about how many bytes of artwork and sound may go along. */
  frame(doom, { pixels, palette, log }, room = Infinity) {
    this.doom = doom; this.tic = (this.tic ?? 0) + 1;
    const { mirror } = this, colors = this.#colors(palette), R = this.rooms = new Out(), T = new Out(), V = new Out(), L = new Out();
    this.art = Object.assign(new Out(), { n: 0 });
    this.#moved = doom.part('moved');
    if (!mirror.store.shadeLump || mirror.store.shadeLump < 0) this.#picture(this.named.get('COLORMAP'), FIRST.shades);
    for (const id of this.#songs.splice(0)) this.#picture(id, FIRST.song);
    mirror.begin();
    const ops = [], queued = [], missing = { flat: false, view: false, needs: [] };
    let has = 0;
    const add = o => queued.push(o);
    for (let i = 0; i < log.length;) {
      const k = log[i++], take = n => Array.from(log.subarray(i, i += n));
      if (k === LOG.view) {
        const end = this.#scene(log, i, R, T, V, missing);
        i = end; add([OP.view]);
      } else if (k === LOG.stamp) add([OP.stamp, ...take(5)]);
      else if (k === LOG.copy) add([OP.copy, ...take(8)]);
      else if (k === LOG.box) add([OP.box, ...take(5)]);
      else if (k === LOG.line) add([OP.line, ...take(5)]);
      else if (k === LOG.tiles) add([OP.tiles, ...take(1)]);
      else if (k === LOG.keep) add([OP.keep]);
      else if (k === LOG.step) add([OP.step, ...take(1)]);
      else if (k === LOG.melt) {
        const y = take(log[i++]), o = [OP.melt, y[0]];
        for (let j = 0; j < 16; j++) { let n = 0; for (let q = 9; q >= 0; q--) n = n * 3 + (y[1 + j * 10 + q] - y[j * 10 + q] + 1 || 0); o.push(n); }
        add(o);
      } else throw Error('Unknown record ' + k);
    }
    const lumpOf = o => o[0] === OP.stamp ? o[2] : o[0] === OP.tiles ? o[1] : -1;
    for (const o of queued) if (lumpOf(o) >= 0) this.#picture(lumpOf(o), FIRST.stamp);
    this.#send(room);
    missing.view = missing.needs.some(k => this.#want.has(k));
    // A picture that is not there yet is drawn as far as it goes, and again when it has arrived.
    let late = [];
    for (const o of queued) {
      if (lumpOf(o) >= 0 && this.#want.has('p' + lumpOf(o))) this.#blank.add('p' + lumpOf(o));
      ops.push(o);
    }
    // While anything is missing, remember what was drawn. Once it is all there, draw it again in the same order.
    for (const k of this.#blank) if (!this.#want.has(k)) this.#blank.delete(k);
    if (this.#blank.size) {
      missing.flat = true;
      for (const o of ops) if (o[0] === OP.stamp || o[0] === OP.copy) { const k = o.join(); this.#later.delete(k); this.#later.set(k, o); }
    } else if (this.#later.size) { late = [...this.#later.values()]; this.#later.clear(); }
    const list = late.length ? [...late, ...ops] : ops;
    if (this.art.n) has |= HAS.art;
    if (R.length) has |= HAS.rooms;
    if (T.length) has |= HAS.things;
    if (V.length) has |= HAS.view;
    if (this.#list(L, list)) has |= HAS.list;
    const A = new Out();
    if (has & HAS.art) { A.at('arts').u(this.art.n); A.t = A.t.concat(this.art.t); }
    const head = [].concat(A.t, R.t, T.t, V.t, L.t), flags = n => [0, 'has0', n];
    mirror.finish(new Same(flags(has).concat(head)));
    const F = new Out();
    if (this.check && this.#repair(F, pixels, missing, Math.max(200, room))) has |= HAS.fix;
    const S = new Out();
    if (this.#events.length) { has |= HAS.sound; this.#tell(S); }
    if (colors) has |= HAS.colors;
    const parts = { art: A.t, rooms: R.t, things: T.t, view: V.t, list: L.t, fix: F.t, sound: S.t, colors: colors ?? [] };
    this.last = { exact: !missing.view && !missing.flat, parts };
    // Nothing new at all is a packet of no bytes.
    return this.writer.packet(flags(has).concat(head, F.t, S.t, colors ?? []));
  }

  #scene(log, i, R, T, V, missing) {
    const { mirror, doom } = this, { store, rooms: M, view: v } = mirror, n = () => log[i++];
    const level = n(), at = [n(), n(), n(), n()], extra = n(), shade = n(), size = [n(), n(), n(), n()], ink = n(), sky = n(), skyPic = n(), skyAt = n(), count = n();
    const fresh = level !== this.#level;
    if (fresh) { this.#level = level; M.clear(); }
    const things = Array.from({ length: n() }, () => { const t = log.subarray(i, i + 6); i += 6; return t; });
    const held = Array.from({ length: n() }, () => { const t = log.subarray(i, i + 4); i += 4; return t; });
    const ids = () => Array.from({ length: n() }, n), nodes = ids(), parts = ids(), rows = () => Array.from({ length: n() }, () => { const t = log.subarray(i, i + 6); i += 6; return t; });
    const rooms = rows(), sides = rows(), textures = ids(), flats = ids();
    // Everything drawn needs its picture. Everything mentioned needs at least a size.
    const need = missing.needs;
    for (const t of [skyPic, ...textures]) if (!this.#texture(t)) for (const lump of this.#made.get('t' + t)) need.push('p' + lump);
    for (const f of flats) if (!this.#flat(f)) need.push('p' + (this.#moved[2] + f));
    for (const t of things) if (!this.#picture(t[4], FIRST.thing)) need.push('p' + t[4]);
    for (const t of held) if (!this.#picture(t[0], FIRST.held)) need.push('p' + t[0]);
    const [, , , texAt, flatAt] = this.#moved, shownT = doom.ints(texAt, this.#moved[0]), shownF = doom.ints(flatAt, this.#moved[1]);
    const shows = (kind, id, now) => {
      const m = this.#maps[kind];
      if ((m.get(id) ?? id) === now) return;
      m.set(id, now); this.art.n++; this.art.at('art').byte(ART.moved); this.art.at('art5').byte(kind); this.art.u(id); this.art.u(now);
    };
    for (const s of sides) for (const t of [s[3], s[4], s[5]]) if (t) { this.#size(t); if (shownT[t] !== t) this.#size(shownT[t]); shows(0, t, shownT[t]); }
    for (const r of rooms) for (const f of [r[3], r[4]]) { if (f !== sky) this.#flat(shownF[f]); shows(1, f, shownF[f]); }

    // A room can be in view through one of its parts while a thing stands in another. The client needs that one, and the way to it.
    const extra2 = (k, list, have) => { if (!have[k] && !list.includes(k)) list.push(k); };
    for (const t of things) {
      const t2 = M.things.get(this.names?.get(t[0]));
      if (!fresh && t2?.part && t2.x === t[1] && t2.y === t[2]) continue;
      let k = count - 1;
      while (k >= 0) { extra2(k, nodes, M.nodes); const b = M.nodes[k] ?? doom.part('node', k); k = b[12 + side(t[1], t[2], b[0], b[1], b[2], b[3])]; }
      extra2(-1 - k, parts, M.parts);
    }
    // Rooms: the parts seen for the first time, and whatever moved since.
    const N = nodes.filter(k => !M.nodes[k]).sort((a, b) => a - b), P = parts.filter(k => !M.parts[k]).sort((a, b) => a - b);
    const changed = (list, have, names) => list.map(r => {
      const o = have[r[0]] ?? {}; let m = 0;
      names.forEach((k, j) => { if ((o[k] ?? 0) !== r[j + 1]) m |= 1 << j; });
      return { r, o, m: have[r[0]] ? m : m || 32 };
    }).filter(c => c.m).sort((a, b) => a.r[0] - b.r[0]);
    const C = changed(rooms, M.rooms, ['low', 'high', 'floor', 'roof', 'light']), D = changed(sides, M.sides, ['x', 'y', 'up', 'down', 'mid']);
    if (fresh || N.length || P.length || C.length || D.length) {
      R.at('level').byte(fresh ? 1 : 0);
      if (fresh) { R.v(count ? count - 1 : -1); R.u(sky); R.u(skyPic); fixed(R, skyAt); }
      R.at('nodes').u(N.length);
      let id = 0;
      for (const k of N) {
        const b = doom.part('node', k);
        R.at('node').v(k - id); id = k;
        for (let j = 0; j < 4; j++) fixed(R, b[j]);
        for (let j = 4; j < 12; j++) fixed(R, b[j] - b[j % 4 < 2 ? 1 : 0]);
        R.v(b[12] - k); R.v(b[13] - k);
      }
      R.at('parts').u(P.length); id = 0;
      let x = 0, y = 0;
      for (const k of P) {
        const s = doom.part('sub', k);
        R.at('part').v(k - id); id = k; R.u(s[0]); R.u(s[1]);
        for (let j = 2; j < s.length; j += 9) {
          const [x1, y1, x2, y2, angle, offset, side, back, peg] = s.subarray(j, j + 9);
          R.at('wall'); fixed(R, x1 - x); fixed(R, y1 - y); fixed(R, x2 - x1); fixed(R, y2 - y1); x = x2; y = y2;
          R.u(angle >>> 16); fixed(R, offset); R.u(side); R.u(back + 1); R.byte(peg);
        }
      }
      const edits = (what, list, names, pics) => {
        R.at(what + 's').u(list.length);
        let id = 0;
        for (const { r, o, m } of list) {
          R.at(what).v(r[0] - id); id = r[0]; R.byte(m);
          names.forEach((k, j) => { if (m >> j & 1) pics[j] === 0 ? fixed(R, r[j + 1] - (o[k] ?? 0)) : pics[j] === 1 ? R.u(r[j + 1]) : R.v(r[j + 1] - (o[k] ?? 0)); });
        }
      };
      edits('room', C, ['low', 'high', 'floor', 'roof', 'light'], [0, 0, 1, 1, 2]);
      edits('side', D, ['x', 'y', 'up', 'down', 'mid'], [0, 0, 1, 1, 1]);
    }

    // The view.
    let m = 0;
    const e = at.map((a, j) => a - [v.x, v.y, v.z, v.a][j] | 0);
    e.forEach((d, j) => { if (d) m |= 1 << j; });
    if (extra !== v.extra) m |= 16;
    if (shade !== v.shade) m |= 32;
    if (ink !== M.ink) m |= 64;
    if (size.join() !== v.size) m |= 128;
    if (held.length !== v.held.length) m |= 256;
    const H2 = held.map(([pic, x, y, look], j) => {
      const s = v.held[j] ?? { pic: 0, x: 0, y: 0, look: 0 }, d = [pic - s.pic, x - s.x | 0, y - s.y | 0, look === s.look ? 0 : 1];
      d.forEach((a, b) => { if (a) m |= 1 << 9 + j * 4 + b; });
      return [d, look];
    });
    if (m) {
      V.at('view').u(m);
      for (let j = 0; j < 3; j++) if (e[j]) V.at('xyz'[j]).v(e[j]);
      if (e[3]) fixed(V.at('a'), e[3]);
      V.at('rare' + m);
      if (m & 16) V.v(extra - v.extra);
      if (m & 32) V.u(shade);
      if (m & 64) V.u(ink);
      if (m & 128) { for (const s of size) V.u(s); v.size = size.join(); }
      if (m & 256) V.u(held.length);
      for (const [d, look] of H2) { for (let j = 0; j < 3; j++) if (d[j]) V.at(['hpic', 'hx', 'hy'][j]).v(d[j]); if (d[3]) V.at('hlook').byte(look); }
    }

    // Things. One that stands still costs nothing, in view or out of it.
    const edits = [], here = new Set(), names = this.names ??= new Map();
    if (fresh) names.clear();
    for (let j = things.length - 1; j >= 0; j--) {
      const [who, x, y, z, pic, look] = things[j];
      let id = names.get(who);
      if (id === undefined) names.set(who, id = names.size);
      here.add(id);
      const t = M.things.get(id);
      const px = t ? t.drift ? t.x - t.dx | 0 : t.x : 0, py = t ? t.drift ? t.y - t.dy | 0 : t.y : 0, pz = t ? t.drift ? t.z - t.dz | 0 : t.z : 0;
      const d = [x - px | 0, y - py | 0, z - pz | 0], moving = d.some(a => a);
      let k = 0;
      if (t?.drift ? t.x !== x || t.y !== y || t.z !== z : moving) d.forEach((a, b) => { if (a) k |= 1 << b; });
      const turned = t?.drift && !moving; // it stopped: take the guessed step back
      if (turned) k |= 1;
      if (!t || pic !== t.pic) k |= 8;
      if (!t || look !== t.look) k |= 16;
      // Keep it going by itself if it has now made the same step twice, as shots do.
      const steady = moving && t && this.#stepped.get(id) === this.tic - 1 && (d[0] === t.dx && d[1] === t.dy && d[2] === t.dz), drift = t?.drift ? moving : steady;
      if (moving) this.#stepped.set(id, this.tic);
      if (!k && drift === !!t?.drift) continue;
      edits.push({ id, k: k | (drift ? 32 : 0) | (k || drift ? 0 : 128), d, pic: pic - (t?.pic ?? 0), look, fresh: !t });
    }
    // Two cutouts in the same place: the order the game drew them in.
    const rank = id => { const x = edits.find(a => a.id === id); return x && (x.fresh || x.k & 64) ? 1e9 + edits.indexOf(x) : M.things.get(id)?.rank ?? 0; };
    const spots = new Map();
    for (let j = things.length - 1; j >= 0; j--) {
      const t = things[j], key = t[1] + ',' + t[2], id = names.get(t[0]), last = spots.get(key);
      if (last !== undefined && rank(id) < rank(last)) {
        const x = edits.find(a => a.id === id);
        if (x) { edits.splice(edits.indexOf(x), 1); edits.push(x); x.k |= 64; } else edits.push({ id, k: 64 | (M.things.get(id).drift ? 32 : 0), d: [0, 0, 0], look: 0, pic: 0 });
      }
      spots.set(key, id);
    }
    // A thing the client would show but the game did not: gone, or moved while nobody looked.
    const was = { v: M.view, w: M.w }, seen = new Set(parts.map(p => M.parts[p]?.room ?? doom.part('sub', p)[0]));
    if (M.w) {
      M.view = { ...v, x: at[0], y: at[1], z: at[2], a: at[3] }; M.aim();
      for (const [id, t] of M.things) if (!here.has(id)) {
        const r = (t.part ??= M.partAt(t.x, t.y))?.room;
        if (t.drift || (r !== undefined && seen.has(r) && M.project(t))) edits.push({ id, k: 0 });
      }
      M.view = was.v;
    }
    if (edits.length) {
      T.at('things').u(edits.length);
      let id = 0;
      for (const x of edits) {
        T.at('thing').v(x.id - id); id = x.id; T.byte(x.k);
        if (!x.k) continue;
        for (let j = 0; j < 3; j++) if (x.k >> j & 1) T.at(['tx', 'ty', 'tz'][j]).v(x.d[j]);
        if (x.k & 8) T.at('tpic').v(x.pic);
        if (x.k & 16) T.at('tlook').byte(x.look);
      }
    }
    return i;
  }

  #list(o, now) {
    const old = this.mirror.list, same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    let a = 0, b = 0;
    while (a < now.length && a < old.length && same(now[a], old[a])) a++;
    while (b < now.length - a && b < old.length - a && same(now[now.length - 1 - b], old[old.length - 1 - b])) b++;
    if (a === now.length && a === old.length) return false;
    o.at('list').u(a); o.u(b); o.u(now.length - a - b);
    const last = [];
    for (let i = a; i < now.length - b; i++) {
      const q = now[i], k = q[0], was = old[i]?.[0] === k ? old[i] : last[k] ?? [];
      o.at('draw').byte(k); o.at('draw' + k);
      for (let j = 1; j <= OPS[k][1]; j++) o.v(q[j] - (was[j] ?? 0));
      last[k] = q;
    }
    return true;
  }
  // Pixels the client got wrong. Parts that are only waiting for artwork are left alone.
  #repair(o, pixels, missing, most) {
    const s = this.mirror.screen, { rooms: M } = this.mirror, runs = [];
    if (missing.flat) return false;
    const skip = missing.view && M.w;
    for (let y = 0; y < H; y++) for (let x = 0, i = y * W; x < W; x++, i++) {
      if (skip && y >= M.up && y < M.up + M.h && x === M.left) { x += M.w - 1; i += M.w - 1; continue; }
      if (s[i] === pixels[i]) continue;
      const r = runs.at(-1);
      if (r && i - r[1] < 3) r[1] = i + 1; else runs.push([i, i + 1]);
    }
    if (!runs.length) return false;
    // A slow line gets the rest next time.
    let n = 0;
    const cut = runs.findIndex(([a, b]) => (n += b - a + 2) > most && n > b - a + 2);
    if (cut >= 0) { runs.length = cut; missing.view = true; }
    o.at('fixes').u(runs.length);
    let at = 0;
    for (const [a, b] of runs) { o.at('fix').u(a - at); o.u(b - a); for (let i = a; i < b; i++) o.at('dot').byte(pixels[i]); s.set(pixels.subarray(a, b), a); at = b; this.stats.repaired += b - a; }
    return true;
  }
  #tell(o) {
    o.at('sounds').u(this.#events.length);
    for (const [k, ...a] of this.#events) {
      o.at('sound').byte(k); o.at('sound' + k);
      if (k === 0) { o.u(a[0]); o.byte(a[1]); o.byte(a[2]); o.u(a[3]); } else if (k === 1) { o.byte(a[0]); o.byte(a[1]); o.u(a[2]); } else if (k === 2) o.byte(a[0]); else { o.byte(a[0]); o.u(a[1]); o.v(a[2]); }
    }
    this.#events = [];
  }
  // A palette is sent as how it was mixed from the first one, and what that leaves over.
  #colors(palette) {
    if (palette === this.#pal) return null;
    this.#pal = palette;
    const raw = palette.raw, p = new Uint8Array(768), o = new Out();
    for (let i = 0; i < 256; i++) { p[i * 3] = raw[i * 4 + 2]; p[i * 3 + 1] = raw[i * 4 + 1]; p[i * 3 + 2] = raw[i * 4]; }
    const old = this.#pals.findIndex(q => q.every((v, i) => v === p[i]));
    if (old >= 0) { if (old === this.shownPal) return null; this.shownPal = old; o.at('colors').u(old + 1); return o.t; }
    o.at('colors').u(0);
    const base = this.#pals[0];
    this.base ??= p;
    if (base) {
      const fit = [0, 1, 2].map(c => {
        let sx = 0, sy = 0, xx = 0, xy = 0;
        for (let i = c; i < 768; i += 3) { sx += base[i]; sy += p[i]; xx += base[i] ** 2; xy += base[i] * p[i]; }
        const a = (256 * xy - sx * sy) / (256 * xx - sx * sx || 1);
        return [Math.round(a * 256), Math.round((sy - a * sx) / 256 * 256)];
      });
      for (const [a, b] of fit) { o.v(a); o.v(b); }
      for (let i = 0; i < 768; i++) o.at('tint').byte(p[i] - blend(fit[i % 3], base[i]) & 255);
    } else for (const c of p) o.at('tint').byte(c);
    this.#pals.push(p); this.shownPal = this.#pals.length - 1;
    return o.t;
  }
}
