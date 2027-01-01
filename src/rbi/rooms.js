// Client half: draws rooms made of walls, floors, ceilings and upright cutouts, from a description of them.
// It knows nothing of monsters, weapons, rules or game files. The order of work and the rounding follow Doom's
// renderer exactly, so that the picture is the same to the last pixel. That makes it a derivative: GPL-2.0-or-later.
const CHECK = -574191316;
const { imul, abs, min, max, floor } = Math;
const mul = (a, b) => ((a >> 16) * b + floor((a & 0xffff) * b / 65536)) | 0;
const div = (a, b) => abs(a) >> 14 >= abs(b) ? ((a ^ b) < 0 ? -0x80000000 : 0x7fffffff) : Math.trunc(a * 65536 / b) | 0;
const FINE = 8192, ANG90 = 0x40000000, UNIT = 65536, COLS = 320, ROWS = 200;
const LIGHTS = 16, NEAR = 48, FAR = 128, MAPS = 32, SEGS = 2048, CUTOUTS = 1024, NONE = 32767;

// Angle tables. Both halves work them out, so nothing is sent. This is the value of pi the originals were made with.
const PI = 3.141592657, f32 = Math.fround;
export const sine = new Int32Array(FINE * 5 / 4), tangent = new Int32Array(FINE / 2), arc = new Uint32Array(2049);
for (let i = 0; i < sine.length; i++) sine[i] = Math.trunc(UNIT * Math.sin(f32((i + .5) * PI * 2 / FINE)));
for (let i = 0; i < tangent.length; i++) tangent[i] = Math.trunc(f32(UNIT * Math.tan(f32((i - FINE / 4 + .5) * PI * 2 / FINE))));
for (let i = 0; i < 2049; i++) arc[i] = floor(4294967296 * f32(Math.atan(i / 2048) / (PI * 2)));
// A machine that rounds differently would draw a slightly different picture and never know.
export const tablesMatch = [sine, tangent, arc].reduce((h, t) => t.reduce((h, v) => imul(h ^ v, 16777619), h), 0x811c9dc5 | 0) === CHECK;
const cosine = i => sine[i + FINE / 4];
const slope = (a, b) => b < 512 ? 2048 : min(2048, floor((a << 3 >>> 0) / (b >>> 8)));
/** Direction from one point to another, a full turn in 32 bits. */
export function direction(x, y) {
  if (!x && !y) return 0;
  if (x >= 0) {
    if (y >= 0) return x > y ? arc[slope(y, x)] : ANG90 - 1 - arc[slope(x, y)] >>> 0;
    y = -y;
    return x > y ? -arc[slope(y, x)] >>> 0 : 0xc0000000 + arc[slope(x, y)] >>> 0;
  }
  x = -x;
  if (y >= 0) return x > y ? 0x80000000 - 1 - arc[slope(y, x)] >>> 0 : ANG90 + arc[slope(x, y)] >>> 0;
  y = -y;
  return x > y ? 0x80000000 + arc[slope(y, x)] >>> 0 : 0xc0000000 - 1 - arc[slope(x, y)] >>> 0;
}
// Which side of a line through (lx, ly) going (ldx, ldy) a point is on. 0 is in front.
export function side(x, y, lx, ly, ldx, ldy) {
  if (!ldx) return x <= lx ? +(ldy > 0) : +(ldy < 0);
  if (!ldy) return y <= ly ? +(ldx < 0) : +(ldx > 0);
  const dx = x - lx | 0, dy = y - ly | 0;
  if ((ldy ^ ldx ^ dx ^ dy) < 0) return +((ldy ^ dx) < 0);
  return +(mul(dy, ldx >> 16) >= mul(ldy >> 16, dx));
}
const CORNER = [[3, 0, 2, 1], [3, 0, 2, 0], [3, 1, 2, 0], [0], [2, 0, 2, 1], null, [3, 1, 3, 0], [0], [2, 0, 3, 1], [2, 1, 3, 1], [2, 1, 3, 0]];
const SHIMMER = [1, -1, 1, -1, 1, 1, -1, 1, 1, -1, 1, 1, 1, -1, 1, 1, 1, -1, -1, -1, -1, 1, -1, -1, 1, 1, 1, 1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, -1, -1, -1, 1, 1, 1, 1, -1, 1, 1, -1, 1];

export class Rooms {
  constructor(store, screen) {
    this.store = store; // pictures: picture(id), texture(id), and the shade tables
    this.screen = screen;
    this.ink = 0; // where the shimmer pattern has got to
    this.view = null;
    this.gaps = new Map(); // how much of the picture each missing piece of artwork left plain
    this.clear();
    // Ceiling and floor edges still open in each column, and copies of them kept for hiding cutouts.
    this.low = new Int16Array(COLS); this.high = new Int16Array(COLS);
    this.pool = new Int16Array(COLS * 260); // the first two rows are fixed: nothing hidden below, nothing hidden above
    this.cols = new Int16Array(COLS * 260);
    this.planes = []; this.segs = []; this.cutouts = []; this.start = new Int32Array(ROWS + 1);
    this.open = new Int32Array(1400); this.bot = new Int16Array(COLS); this.top = new Int16Array(COLS);
  }
  /** Forget the level. */
  clear() {
    this.nodes = []; this.parts = []; this.rooms = []; this.sides = []; this.things = new Map(); this.root = 0;
  }
  resize(w, h, left, up) {
    if (w < 16 || w > COLS || h < 16 || h > ROWS || left + w > COLS || up + h > ROWS) throw Error('Bad view size');
    Object.assign(this, { w, h, left, up, mid: h >> 1, midf: (h >> 1) << 16, cx: w >> 1, cxf: (w >> 1) << 16 });
    const focal = div(this.cxf, tangent[FINE / 4 + 1024]), toX = this.toX = new Int32Array(FINE / 2), toA = this.toA = new Uint32Array(w + 1);
    for (let i = 0; i < toX.length; i++) {
      const t = tangent[i];
      toX[i] = t > UNIT * 2 ? -1 : t < -UNIT * 2 ? w + 1 : max(-1, min(w + 1, (this.cxf - mul(t, focal) + UNIT - 1 | 0) >> 16));
    }
    for (let x = 0, i; x <= w; x++) { for (i = 0; toX[i] > x;) i++; toA[x] = i * 524288 - ANG90 >>> 0; }
    for (let i = 0; i < toX.length; i++) if (toX[i] === -1) toX[i] = 0; else if (toX[i] === w + 1) toX[i] = w;
    this.edge = toA[0];
    this.pool.fill(-1, 0, COLS); this.pool.fill(h, COLS, COLS * 2);
    this.rise = new Int32Array(h); this.stretch = new Int32Array(w);
    for (let i = 0; i < h; i++) this.rise[i] = div((w >> 1) * UNIT, abs((i - (h >> 1)) * UNIT + UNIT / 2));
    for (let i = 0; i < w; i++) this.stretch[i] = div(UNIT, abs(cosine(toA[i] >>> 19)));
    this.byScale = new Int32Array(LIGHTS * NEAR); this.byDepth = new Int32Array(LIGHTS * FAR);
    for (let i = 0; i < LIGHTS; i++) {
      const from = (LIGHTS - 1 - i) * 2 * MAPS / LIGHTS, dim = v => max(0, min(MAPS - 1, v)) * 256;
      for (let j = 0; j < NEAR; j++) this.byScale[i * NEAR + j] = dim(from - floor(floor(j * COLS / w) / 2));
      for (let j = 0; j < FAR; j++) this.byDepth[i * FAR + j] = dim(from - ((div(COLS / 2 * UNIT, j + 1 << 20) >> 12) >> 1));
    }
  }
  /** The part of the level a point is in. */
  partAt(x, y) {
    let i = this.root;
    while (i >= 0) { const n = this.nodes[i]; if (!n) return null; i = n[12 + side(x, y, n[0], n[1], n[2], n[3])]; }
    return this.parts[-1 - i];
  }
  aim() {
    const { view: v } = this, a = v.a >>> 19;
    this.sin = sine[a]; this.cos = cosine(a);
  }
  /** Where a cutout would land, or null when it is out of sight. */
  project(t) {
    const { view: v, sin, cos, cxf } = this, x = t.x - v.x | 0, y = t.y - v.y | 0, far = mul(x, cos) + mul(y, sin) | 0;
    if (far < UNIT * 4) return null;
    const scale = div(cxf, far), p = this.store.picture(t.pic);
    let off = -(mul(y, cos) - mul(x, sin) | 0) | 0;
    if (abs(off) > far << 2) return null;
    off = off - p.left * UNIT | 0;
    const x1 = (cxf + mul(off, scale) | 0) >> 16;
    if (x1 > this.w) return null;
    off = off + p.w * UNIT | 0;
    const x2 = ((cxf + mul(off, scale) | 0) >> 16) - 1;
    return x2 < 0 ? null : { t, p, scale, x1, x2 };
  }

  draw() {
    const { view: v, w, h, store } = this;
    this.aim(); this.gaps.clear();
    this.shades = store.shades; this.shade = v.shade ? v.shade * 256 : -1;
    this.low.fill(h, 0, w); this.high.fill(-1, 0, w);
    this.nplanes = this.nsegs = this.ncut = 0;
    this.poolAt = COLS * 2; this.colsAt = 0;
    this.open.set([-0x7fffffff, -1, w, 0x7fffffff]); this.nopen = 2;
    this.done = new Set(); this.byRoom ??= new Map(); this.byRoom.clear();
    for (const t of this.things.values()) {
      const r = (t.part ??= this.partAt(t.x, t.y))?.room;
      if (r === undefined) continue;
      const a = this.byRoom.get(r);
      if (a) a.push(t); else this.byRoom.set(r, [t]);
    }
    this.#walk(this.root);
    this.#floors();
    this.#cutouts();
  }
  #walk(i) {
    for (;;) {
      if (i < 0) return this.#part(-1 - i);
      const n = this.nodes[i];
      if (!n) return;
      const s = side(this.view.x, this.view.y, n[0], n[1], n[2], n[3]);
      this.#walk(n[12 + s]);
      if (!this.#inSight(n, 4 + (s ^ 1) * 4)) return;
      i = n[12 + (s ^ 1)];
    }
  }
  // Screen columns from one direction to another, as first * 1024 + last, or -1 for none. Turned away: -2.
  #columns(a, b) {
    const span = a - b >>> 0, { edge, toX } = this, wide = edge * 2 >>> 0, turn = this.view.a >>> 0;
    if (span >= 0x80000000) return -2;
    a = a - turn >>> 0; b = b - turn >>> 0;
    let t = a + edge >>> 0;
    if (t > wide) { if (t - wide >= span) return -1; a = edge; }
    t = edge - b >>> 0;
    if (t > wide) { if (t - wide >= span) return -1; b = -edge >>> 0; }
    const x1 = toX[a + ANG90 >>> 19 & 8191], x2 = toX[b + ANG90 >>> 19 & 8191];
    return x1 === x2 ? -1 : x1 * 1024 + x2;
  }
  #inSight(n, o) { // box: top, bottom, left, right
    const { x, y } = this.view, at = (y >= n[o] ? 0 : y > n[o + 1] ? 4 : 8) + (x <= n[o + 2] ? 0 : x < n[o + 3] ? 1 : 2);
    if (at === 5) return true;
    const c = CORNER[at], r = this.#columns(direction(n[o + c[0]] - x | 0, n[o + c[1]] - y | 0), direction(n[o + c[2]] - x | 0, n[o + c[3]] - y | 0));
    if (r < 0) return r === -2;
    const x1 = r >> 10, x2 = (r & 1023) - 1;
    let i = 0;
    while (this.open[i + 1] < x2) i += 2;
    return !(x1 >= this.open[i] && x2 <= this.open[i + 1]);
  }
  #part(i) {
    const p = this.parts[i], v = this.view;
    if (!p) return;
    const r = this.rooms[p.room];
    if (!r) return;
    this.floor = r.low < v.z ? this.#plane(r.low, r.floor, r.light) : null;
    this.roof = r.high > v.z || r.roof === this.sky ? this.#plane(r.high, r.roof, r.light) : null;
    if (!this.done.has(p.room)) {
      this.done.add(p.room);
      const lights = this.#lights(r.light, 0);
      for (const t of this.byRoom.get(p.room) ?? []) {
        const c = this.ncut < CUTOUTS && this.project(t);
        if (!c) continue;
        const { scale, x1, p } = c;
        c.gz = t.z; c.gzt = t.z + p.top * UNIT | 0; c.mid = c.gzt - v.z | 0;
        c.a = max(0, x1); c.b = min(this.w - 1, c.x2);
        const step = div(UNIT, scale);
        c.step = t.look & 1 ? -step : step;
        c.from = (t.look & 1 ? p.w * UNIT - 1 : 0) + imul(c.step, c.a - x1) | 0;
        c.shade = t.look & 2 ? -1 : this.shade >= 0 ? this.shade : t.look & 4 ? 0 : this.byScale[lights + min(NEAR - 1, scale >> 12)];
        this.cutouts[this.ncut++] = c;
      }
    }
    for (const s of p.walls) this.#wall(s, r);
  }
  #lights(light, more) { return max(0, min(LIGHTS - 1, (light >> 4) + this.view.extra + more)) * NEAR; }
  #plane(height, pic, light) {
    if (pic === this.sky) height = light = 0;
    for (let i = 0; i < this.nplanes; i++) {
      const p = this.planes[i];
      if (p.height === height && p.pic === pic && p.light === light) return p;
    }
    return this.#newPlane(height, pic, light, COLS, -1);
  }
  #newPlane(height, pic, light, from, to) {
    const p = this.planes[this.nplanes] ??= { top: new Uint8Array(COLS + 2), bot: new Uint8Array(COLS + 2) };
    this.nplanes++;
    p.height = height; p.pic = pic; p.light = light; p.from = from; p.to = to;
    p.top.fill(255);
    return p;
  }
  #room(p, a, b) { // a plane with these columns still free
    let x = max(a, p.from);
    const end = min(b, p.to);
    while (x <= end && p.top[x + 1] === 255) x++;
    if (x > end) { p.from = min(a, p.from); p.to = max(b, p.to); return p; }
    return this.#newPlane(p.height, p.pic, p.light, a, b);
  }
  #wall(s, front) {
    const v = this.view, a = direction(s.x1 - v.x | 0, s.y1 - v.y | 0), r = this.#columns(a, direction(s.x2 - v.x | 0, s.y2 - v.y | 0));
    if (r < 0) return;
    const x1 = r >> 10, x2 = (r & 1023) - 1, back = s.back < 0 ? null : this.rooms[s.back], face = this.sides[s.side];
    if (!face || (s.back >= 0 && !back)) return;
    this.s = s; this.face = face; this.front = front; this.back = back; this.angle1 = a;
    if (!back || back.high <= front.low || back.low >= front.high) return this.#solid(x1, x2);
    if (back.high === front.high && back.low === front.low && back.roof === front.roof && back.floor === front.floor &&
        back.light === front.light && !face.mid) return;
    this.#pass(x1, x2);
  }
  #solid(a, b) {
    const o = this.open;
    let i = 0;
    while (o[i + 1] < a - 1) i += 2;
    if (a < o[i]) {
      if (b < o[i] - 1) {
        this.#range(a, b);
        o.copyWithin(i + 2, i, this.nopen * 2);
        o[i] = a; o[i + 1] = b; this.nopen++;
        return;
      }
      this.#range(a, o[i] - 1);
      o[i] = a;
    }
    if (b <= o[i + 1]) return;
    let n = i, joined = false;
    while (b >= o[n + 2] - 1) {
      this.#range(o[n + 1] + 1, o[n + 2] - 1);
      n += 2;
      if (b <= o[n + 1]) { o[i + 1] = o[n + 1]; joined = true; break; }
    }
    if (!joined) { this.#range(o[n + 1] + 1, b); o[i + 1] = b; }
    if (n === i) return;
    o.copyWithin(i + 2, n + 2, this.nopen * 2);
    this.nopen -= (n - i) / 2;
  }
  #pass(a, b) {
    const o = this.open;
    let i = 0;
    while (o[i + 1] < a - 1) i += 2;
    if (a < o[i]) {
      if (b < o[i] - 1) return this.#range(a, b);
      this.#range(a, o[i] - 1);
    }
    if (b <= o[i + 1]) return;
    while (b >= o[i + 2] - 1) {
      this.#range(o[i + 1] + 1, o[i + 2] - 1);
      i += 2;
      if (b <= o[i + 1]) return;
    }
    this.#range(o[i + 1] + 1, b);
  }
  #scale(angle) {
    const a = sine[ANG90 + (angle - this.view.a) >>> 19], b = sine[ANG90 + (angle - this.normal) >>> 19],
      n = mul(this.cxf, b), d = mul(this.dist, a);
    return d > n >> 16 ? max(256, min(64 * UNIT, div(n, d))) : 64 * UNIT;
  }
  #range(from, to) { // one visible stretch of a wall
    if (this.nsegs === SEGS) return;
    const { s, face, front, back, store, view: v, sky, high, low, toA, midf } = this, z = v.z;
    const normal = this.normal = s.angle + ANG90 >>> 0, turn = normal - this.angle1 | 0, off = min(ANG90, abs(turn) >>> 0);
    let dx = abs(s.x1 - v.x | 0), dy = abs(s.y1 - v.y | 0);
    if (dy > dx) [dx, dy] = [dy, dx];
    const hyp = div(dx, sine[(arc[(dx ? div(dy, dx) : 0) >> 5] + ANG90 >>> 0) >>> 19]), dist = this.dist = mul(hyp, sine[ANG90 - off >>> 19]);
    let scale = this.#scale(v.a + toA[from] >>> 0), step = 0;
    const d = this.segs[this.nsegs] ??= {};
    d.a = from; d.b = to; d.s = s; d.face = face; d.front = front; d.back = back; d.scale1 = d.scale2 = scale; d.masked = null; d.hides = 0; d.top = d.bot = -1;
    if (to > from) { d.scale2 = this.#scale(v.a + toA[to] >>> 0); step = Math.trunc((d.scale2 - scale | 0) / (to - from)); }
    d.step = step;
    let wtop = front.high - z | 0, wbot = front.low - z | 0, whigh = 0, wlow = 0, markFloor = true, markRoof = true;
    let mid = 0, upper = 0, lower = 0, midAt = 0, upAt = 0, lowAt = 0, masked = false;
    const tall = t => store.size(t).h * UNIT, shown = t => store.shown(t);
    if (!back) {
      mid = shown(face.mid);
      midAt = (s.peg & 2 ? front.low + tall(face.mid) - z : wtop) + face.y | 0;
      d.hides = 3; d.top = COLS; d.bot = 0; d.lowest = 0x7fffffff; d.highest = -0x80000000;
    } else {
      if (front.low > back.low) { d.hides = 1; d.lowest = front.low; } else if (back.low > z) { d.hides = 1; d.lowest = 0x7fffffff; }
      if (front.high < back.high) { d.hides |= 2; d.highest = front.high; } else if (back.high < z) { d.hides |= 2; d.highest = -0x80000000; }
      if (back.high <= front.low) { d.bot = 0; d.lowest = 0x7fffffff; d.hides |= 1; }
      if (back.low >= front.high) { d.top = COLS; d.highest = -0x80000000; d.hides |= 2; }
      whigh = back.high - z | 0; wlow = back.low - z | 0;
      if (front.roof === sky && back.roof === sky) wtop = whigh;
      markFloor = wlow !== wbot || back.floor !== front.floor || back.light !== front.light;
      markRoof = whigh !== wtop || back.roof !== front.roof || back.light !== front.light;
      if (back.high <= front.low || back.low >= front.high) markRoof = markFloor = true;
      if (whigh < wtop) { upper = shown(face.up); upAt = s.peg & 1 ? wtop : back.high + tall(face.up) - z | 0; }
      if (wlow > wbot) { lower = shown(face.down); lowAt = s.peg & 2 ? wtop : wlow; }
      upAt = upAt + face.y | 0; lowAt = lowAt + face.y | 0;
      if (face.mid) { masked = true; d.masked = this.colsAt - from; this.colsAt += to + 1 - from; }
    }
    const textured = mid || upper || lower || masked;
    let along = 0, center = 0, lights = 0;
    if (textured) {
      let o = normal - this.angle1 >>> 0;
      if (o > 0x80000000) o = -o >>> 0;
      if (o > ANG90) o = ANG90;
      along = mul(hyp, sine[o >>> 19]);
      if (normal - this.angle1 >>> 0 < 0x80000000) along = -along;
      along = along + face.x + s.offset | 0;
      center = ANG90 + v.a - normal >>> 0;
      lights = this.#lights(front.light, s.y1 === s.y2 ? -1 : s.x1 === s.x2 ? 1 : 0);
    }
    if (front.low >= z) markFloor = false;
    if (front.high <= z && front.roof !== sky) markRoof = false;
    wtop >>= 4; wbot >>= 4;
    const tstep = -mul(step, wtop) | 0, bstep = -mul(step, wbot) | 0, m4 = midf >> 4;
    let t = m4 - mul(wtop, scale) | 0, b = m4 - mul(wbot, scale) | 0, ph = 0, phs = 0, pl = 0, pls = 0;
    if (back) {
      whigh >>= 4; wlow >>= 4;
      if (whigh < wtop) { ph = m4 - mul(whigh, scale) | 0; phs = -mul(step, whigh) | 0; }
      if (wlow > wbot) { pl = m4 - mul(wlow, scale) | 0; pls = -mul(step, wlow) | 0; }
    }
    const roof = markRoof && this.roof ? this.roof = this.#room(this.roof, from, to) : null,
      ground = markFloor && this.floor ? this.floor = this.#room(this.floor, from, to) : null;
    const M = mid && store.texture(mid), U = upper && store.texture(upper), L = lower && store.texture(lower), h = this.h;
    for (let x = from; x <= to; x++) {
      let yl = (t + 4095 | 0) >> 12, yh = b >> 12, col = 0, shade = 0, is = 0;
      if (yl < high[x] + 1) yl = high[x] + 1;
      if (roof) {
        const q = min(yl - 1, low[x] - 1), p = high[x] + 1;
        if (p <= q) { roof.top[x + 1] = p; roof.bot[x + 1] = q; }
      }
      if (yh >= low[x]) yh = low[x] - 1;
      if (ground) {
        const p = max(yh + 1, high[x] + 1), q = low[x] - 1;
        if (p <= q) { ground.top[x + 1] = p; ground.bot[x + 1] = q; }
      }
      if (textured) {
        col = along - mul(tangent[(center + toA[x] >>> 0) >>> 19 & 4095], dist) >> 16;
        shade = this.shade >= 0 ? this.shade : this.byScale[lights + min(NEAR - 1, scale >>> 12)];
        is = floor(0xffffffff / (scale >>> 0)) | 0;
      }
      if (mid) {
        this.#column(x, yl, yh, midAt, is, M, col, shade);
        high[x] = h; low[x] = -1;
      } else {
        if (upper) {
          let m = ph >> 12;
          ph = ph + phs | 0;
          if (m >= low[x]) m = low[x] - 1;
          if (m >= yl) { this.#column(x, yl, m, upAt, is, U, col, shade); high[x] = m; } else high[x] = yl - 1;
        } else if (markRoof) high[x] = yl - 1;
        if (lower) {
          let m = (pl + 4095 | 0) >> 12;
          pl = pl + pls | 0;
          if (m <= high[x]) m = high[x] + 1;
          if (m <= yh) { this.#column(x, m, yh, lowAt, is, L, col, shade); low[x] = m; } else low[x] = yh + 1;
        } else if (markFloor) low[x] = yh + 1;
        if (masked) this.cols[d.masked + x] = col;
      }
      scale = scale + step | 0; t = t + tstep | 0; b = b + bstep | 0;
    }
    const keep = a => { const at = this.poolAt - from; this.pool.set(a.subarray(from, to + 1), this.poolAt); this.poolAt += to + 1 - from; return at; };
    if ((d.hides & 2 || masked) && d.top < 0) { d.top = keep(high); }
    if ((d.hides & 1 || masked) && d.bot < 0) { d.bot = keep(low); }
    if (masked && !(d.hides & 2)) { d.hides |= 2; d.highest = -0x80000000; }
    if (masked && !(d.hides & 1)) { d.hides |= 1; d.lowest = 0x7fffffff; }
    this.nsegs++;
  }
  // A column of a wall: 128 pixels that repeat, seen at a fixed step.
  #column(x, yl, yh, at, step, tex, col, shade) {
    if (yl > yh) return;
    const { screen, shades } = this;
    let o = (yl + this.up) * COLS + x + this.left, f = at + imul(yl - this.mid, step) | 0;
    if (!tex.ready) { for (const k of tex.need ?? []) this.#gap(k, yh - yl + 1); const c = shades[shade + tex.color]; for (let y = yl; y <= yh; y++, o += COLS) screen[o] = c; return; }
    col &= tex.mask;
    const b = tex.from[col], s = tex.at[col];
    for (let y = yl; y <= yh; y++, o += COLS, f = f + step | 0) screen[o] = shades[shade + b[s + (f >> 16 & 127)]];
  }
  #gap(id, n) { this.gaps.set(id, (this.gaps.get(id) ?? 0) + n); }
  #floors() {
    const { view: v, store, screen, shades, start, toA, rise, stretch } = this,
      a = v.a - ANG90 >>> 19 & 8191, sx = div(cosine(a), this.cxf), sy = -div(sine[a], this.cxf) | 0;
    for (let n = 0; n < this.nplanes; n++) {
      const p = this.planes[n];
      if (p.from > p.to) continue;
      if (p.pic === this.sky) {
        const t = store.texture(this.skyPic), step = floor(UNIT * COLS / this.w);
        for (let x = p.from; x <= p.to; x++) if (p.top[x + 1] <= p.bot[x + 1]) this.#column(x, p.top[x + 1], p.bot[x + 1], this.skyAt, step, t, (v.a + toA[x] >>> 0) >>> 22, 0);
        continue;
      }
      const tile = store.tile(p.pic), flat = tile.b, height = abs(p.height - v.z), light = max(0, min(LIGHTS - 1, (p.light >> 4) + v.extra)) * FAR;
      const row = (y, x1, x2) => {
        const far = mul(height, rise[y]), len = mul(far, stretch[x1]), at = (v.a + toA[x1] >>> 0) >>> 19, xs = mul(far, sx), ys = mul(far, sy);
        const X = v.x + mul(cosine(at), len) | 0, Y = -v.y - mul(sine[at], len) | 0, shade = this.shade >= 0 ? this.shade : this.byDepth[light + min(FAR - 1, far >>> 20)];
        let o = (y + this.up) * COLS + x1 + this.left;
        if (!flat) { this.#gap(tile.id, x2 - x1 + 1); screen.fill(shades[shade + tile.color], o, o + x2 - x1 + 1); return; }
        // Both places share one number, 16 bits each, and a carry passes between them.
        let q = (X << 10 & 0xffff0000) | (Y >> 6 & 0xffff);
        const d = (xs << 10 & 0xffff0000) | (ys >> 6 & 0xffff);
        for (let x = x1; x <= x2; x++, q = q + d | 0) screen[o++] = shades[shade + flat[q >>> 26 | q >>> 4 & 0xfc0]];
      };
      const { top, bot } = p;
      top[p.to + 2] = 255; top[p.from] = 255;
      for (let x = p.from; x <= p.to + 1; x++) {
        let t1 = top[x], b1 = bot[x], t2 = top[x + 1], b2 = bot[x + 1];
        while (t1 < t2 && t1 <= b1) { row(t1, start[t1], x - 1); t1++; }
        while (b1 > b2 && b1 >= t1) { row(b1, start[b1], x - 1); b1--; }
        while (t2 < t1 && t2 <= b2) start[t2++] = x;
        while (b2 > b1 && b2 >= t2) start[b2--] = x;
      }
    }
  }
  #cutouts() {
    const list = this.cutouts.slice(0, this.ncut).sort((a, b) => a.scale - b.scale || b.t.rank - a.t.rank);
    for (const c of list) this.#cutout(c);
    for (let i = this.nsegs - 1; i >= 0; i--) if (this.segs[i].masked !== null) this.#grate(this.segs[i], this.segs[i].a, this.segs[i].b);
    const v = this.view, here = this.rooms[this.partAt(v.x, v.y)?.room], lights = this.#lights(here?.light ?? 0, 0);
    this.bot.fill(this.h); this.top.fill(-1);
    for (const s of v.held) {
      const p = this.store.picture(s.pic), size = floor(UNIT * this.w / COLS), inv = floor(UNIT * COLS / this.w);
      let off = s.x - 160 * UNIT - p.left * UNIT | 0;
      const x1 = (this.cxf + mul(off, size) | 0) >> 16;
      if (x1 > this.w) continue;
      const x2 = ((this.cxf + mul(off + p.w * UNIT | 0, size) | 0) >> 16) - 1, a = max(0, x1), b = min(this.w - 1, x2), step = s.look & 1 ? -inv : inv;
      if (x2 < 0) continue;
      this.#picture(p, a, b, (s.look & 1 ? p.w * UNIT - 1 : 0) + step * (a - x1), step, size, 100 * UNIT + UNIT / 2 - (s.y - p.top * UNIT) | 0,
        s.look & 2 ? -1 : this.shade >= 0 ? this.shade : s.look & 4 ? 0 : this.byScale[lights + NEAR - 1], 0);
    }
  }
  #cutout(c) {
    const { bot, top, pool } = this, { a, b, scale } = c;
    bot.fill(-2, a, b + 1); top.fill(-2, a, b + 1);
    for (let i = this.nsegs - 1; i >= 0; i--) {
      const d = this.segs[i];
      if (d.a > b || d.b < a || (!d.hides && d.masked === null)) continue;
      const l = max(a, d.a), r = min(b, d.b), near = max(d.scale1, d.scale2), far = min(d.scale1, d.scale2);
      if (near < scale || (far < scale && !side(c.t.x, c.t.y, d.s.x1, d.s.y1, d.s.x2 - d.s.x1, d.s.y2 - d.s.y1))) {
        if (d.masked !== null) this.#grate(d, l, r);
        continue;
      }
      if (d.hides & 1 && c.gz < d.lowest) for (let x = l; x <= r; x++) if (bot[x] === -2) bot[x] = pool[d.bot + x];
      if (d.hides & 2 && c.gzt > d.highest) for (let x = l; x <= r; x++) if (top[x] === -2) top[x] = pool[d.top + x];
    }
    for (let x = a; x <= b; x++) { if (bot[x] === -2) bot[x] = this.h; if (top[x] === -2) top[x] = -1; }
    this.#picture(c.p, a, b, c.from, c.step, scale, c.mid, c.shade, c.t.look >> 3 & 3);
  }
  #picture(p, a, b, from, step, scale, mid, shade, dye) {
    const top = this.midf - mul(mid, scale) | 0, is = abs(step);
    for (let x = a, f = from; x <= b; x++, f = f + step | 0) {
      const u = f >> 16;
      if (p.ready) { if (u >= 0 && u < p.w) this.#posts(x, p.b, p.column(u), scale, top, mid, is, this.bot, 0, this.top, 0, shade, dye); continue; }
      // Not here yet: an oval of its average color holds its place.
      const q = (u + .5) / p.w * 2 - 1, half = Math.sqrt(max(0, 1 - q * q)) * p.h / 2 * scale, c = top + p.h / 2 * scale;
      const y1 = max(this.top[x] + 1, Math.ceil((c - half) / UNIT)), y2 = min(this.bot[x] - 1, floor((c + half) / UNIT));
      if (y2 >= y1) this.#gap(p.id, y2 - y1 + 1);
      for (let y = y1, o = (y1 + this.up) * COLS + x + this.left; y <= y2; y++, o += COLS) this.screen[o] = this.shades[max(0, shade) + p.color];
    }
  }
  // A picture column is a list of runs: how far down, how long, a spare byte, the pixels, a spare byte.
  #posts(x, b, at, scale, top, mid, step, lows, lo, highs, hi, shade, dye) {
    const { screen, shades } = this, last = this.h - 1;
    for (let down; (down = b[at]) !== 255 && down !== undefined; at += b[at + 1] + 4) {
      const y = top + imul(scale, down) | 0;
      let yl = (y + 65535 | 0) >> 16, yh = (y + imul(scale, b[at + 1]) - 1 | 0) >> 16;
      if (yh >= lows[lo + x]) yh = lows[lo + x] - 1;
      if (yl <= highs[hi + x]) yl = highs[hi + x] + 1;
      if (yl > yh) continue;
      if (shade < 0) {
        if (!yl) yl = 1;
        if (yh === last) yh = last - 1;
        for (let o = (yl + this.up) * COLS + x + this.left; yl <= yh; yl++, o += COLS) {
          screen[o] = shades[6 * 256 + screen[o + SHIMMER[this.ink] * COLS]];
          if (++this.ink === 50) this.ink = 0;
        }
        continue;
      }
      const s = at + 3;
      let f = (mid - (down << 16) | 0) + imul(yl - this.mid, step) | 0;
      for (let o = (yl + this.up) * COLS + x + this.left; yl <= yh; yl++, o += COLS, f = f + step | 0) {
        let c = b[s + (dye ? f >> 16 : f >> 16 & 127)];
        if (dye && c >= 112 && c < 128) c += [0, -16, -48, -80][dye];
        screen[o] = shades[shade + c];
      }
    }
  }
  // A see-through texture in an opening, such as bars.
  #grate(d, a, b) {
    const { s, face, front, back, store, view: v, cols, pool } = this.#with(d), t = store.texture(store.shown(face.mid));
    const lights = this.#lights(front.light, s.y1 === s.y2 ? -1 : s.x1 === s.x2 ? 1 : 0),
      mid = (s.peg & 2 ? max(front.low, back.low) + store.size(store.shown(face.mid)).h * UNIT : min(front.high, back.high)) - v.z + face.y | 0;
    let scale = d.scale1 + imul(a - d.a, d.step) | 0;
    for (let x = a; x <= b; x++, scale = scale + d.step | 0) {
      const col = cols[d.masked + x];
      if (col === NONE) continue;
      cols[d.masked + x] = NONE;
      if (!t.ready) continue;
      const shade = this.shade >= 0 ? this.shade : this.byScale[lights + min(NEAR - 1, scale >>> 12)], c = col & t.mask;
      this.#posts(x, t.from[c], t.at[c] - 3, scale, this.midf - mul(mid, scale) | 0, mid, floor(0xffffffff / (scale >>> 0)) | 0, pool, d.bot, pool, d.top, shade, 0);
    }
  }
  #with(d) { return { s: d.s, face: d.face, front: d.front, back: d.back, store: this.store, view: this.view, cols: this.cols, pool: this.pool }; }
}
