// Compose on the RGB565 copy, never on engine memory. The same pixels reach
// the browser and negotiated bitmap transports, with no host font dependency.
import { W, H, TEXT, LEVEL, TITLE } from './engine.js';
import { menuRows, WEAPONS, levelName, clock } from './text.js';

// Five bits per row, most significant bit on the left. Save names and prompts
// retain case. Unrepresentable text always goes back to the cell renderer.
const FONT = {
  ' ': [0,0,0,0,0,0,0], '!': [4,4,4,4,4,0,4], '"': [10,10,10,0,0,0,0], '#': [10,10,31,10,31,10,10],
  $: [4,15,20,14,5,30,4], '%': [24,25,2,4,8,19,3], '&': [12,18,20,8,21,18,13], "'": [4,4,8,0,0,0,0],
  '(': [2,4,8,8,8,4,2], ')': [8,4,2,2,2,4,8], '*': [0,21,14,31,14,21,0], '+': [0,4,4,31,4,4,0],
  ',': [0,0,0,0,0,4,8], '-': [0,0,0,31,0,0,0], '.': [0,0,0,0,0,0,4], '/': [1,1,2,4,8,16,16],
  0: [14,17,19,21,25,17,14], 1: [4,12,4,4,4,4,14], 2: [14,17,1,2,4,8,31], 3: [30,1,1,14,1,1,30],
  4: [2,6,10,18,31,2,2], 5: [31,16,16,30,1,1,30], 6: [14,16,16,30,17,17,14], 7: [31,1,2,4,8,8,8],
  8: [14,17,17,14,17,17,14], 9: [14,17,17,15,1,1,14], ':': [0,4,4,0,4,4,0], ';': [0,4,4,0,4,4,8],
  '<': [1,2,4,8,4,2,1], '=': [0,0,31,0,31,0,0], '>': [16,8,4,2,4,8,16], '?': [14,17,1,2,4,0,4],
  '@': [14,17,23,21,23,16,14], A: [14,17,17,31,17,17,17], B: [30,17,17,30,17,17,30], C: [15,16,16,16,16,16,15],
  D: [30,17,17,17,17,17,30], E: [31,16,16,30,16,16,31], F: [31,16,16,30,16,16,16], G: [15,16,16,23,17,17,15],
  H: [17,17,17,31,17,17,17], I: [14,4,4,4,4,4,14], J: [7,2,2,2,2,18,12], K: [17,18,20,24,20,18,17],
  L: [16,16,16,16,16,16,31], M: [17,27,21,21,17,17,17], N: [17,25,25,21,19,19,17], O: [14,17,17,17,17,17,14],
  P: [30,17,17,30,16,16,16], Q: [14,17,17,17,21,18,13], R: [30,17,17,30,20,18,17], S: [15,16,16,14,1,1,30],
  T: [31,4,4,4,4,4,4], U: [17,17,17,17,17,17,14], V: [17,17,17,17,17,10,4], W: [17,17,17,21,21,27,17],
  X: [17,17,10,4,10,17,17], Y: [17,17,10,4,4,4,4], Z: [31,1,2,4,8,16,31], '[': [14,8,8,8,8,8,14],
  '\\': [16,16,8,4,2,1,1], ']': [14,2,2,2,2,2,14], '^': [4,10,17,0,0,0,0], _: [0,0,0,0,0,0,31],
  '`': [8,4,0,0,0,0,0], a: [0,0,14,1,15,17,15], b: [16,16,30,17,17,17,30], c: [0,0,15,16,16,16,15],
  d: [1,1,15,17,17,17,15], e: [0,0,14,17,31,16,15], f: [6,9,8,28,8,8,8], g: [0,15,17,17,15,1,14],
  h: [16,16,30,17,17,17,17], i: [4,0,12,4,4,4,14], j: [2,0,6,2,2,18,12], k: [16,16,18,20,24,20,18],
  l: [12,4,4,4,4,4,14], m: [0,0,26,21,21,17,17], n: [0,0,30,17,17,17,17], o: [0,0,14,17,17,17,14],
  p: [0,30,17,17,30,16,16], q: [0,15,17,17,15,1,1], r: [0,0,22,25,16,16,16], s: [0,0,15,16,14,1,30],
  t: [8,8,28,8,8,9,6], u: [0,0,17,17,17,17,15], v: [0,0,17,17,17,10,4], w: [0,0,17,17,21,21,10],
  x: [0,0,17,10,4,10,17], y: [0,17,17,17,15,1,14], z: [0,0,31,2,4,8,31], '{': [6,8,8,16,8,8,6],
  '|': [4,4,4,4,4,4,4], '}': [12,2,2,1,2,2,12], '~': [0,0,8,21,2,0,0],
};

const rgb = n => (n >> 8 & 0xf800) | (n >> 5 & 0x7e0) | (n >> 3 & 31);
const dark = rgb(0x09131e), panel = rgb(0x112336), rule = rgb(0x345061), text = rgb(0xf9f4e5);
const amber = rgb(0xff974e), pale = rgb(0xb8cfdb), teal = rgb(0x6de7ce), red = rgb(0xff6952);
const width = s => s.length * 6 - 1;

class Paint {
  constructor(pixels, map = v => v) { this.map = map; this.p = pixels; this.ok = true; }
  box(x, y, w, h, color) {
    if (x < 0 || y < 0 || x + w > W || y + h > H) { this.ok = false; return; }
    for (let i = y * W + x; h-- > 0; i += W) this.p.fill(this.map(color), i, i + w);
  }
  label(x, y, value, ink = text, scale = 1) {
    if (x < 0 || y < 0 || x + width(value) * scale > W || y + 7 * scale > H) { this.ok = false; return; }
    ink = this.map(ink);
    for (const ch of value) {
      const glyph = FONT[ch];
      if (!glyph) { this.ok = false; return; }
      for (let j = 0; j < 7; j++) for (let k = 0; k < 5; k++) if (glyph[j] & (16 >> k)) {
        const at = (y + j * scale) * W + x + k * scale;
        this.p[at] = ink;
        if (scale === 2) this.p[at + 1] = this.p[at + W] = this.p[at + W + 1] = ink;
      }
      x += scale * 6;
    }
  }
  // A fixed dimmer keeps idle overlays byte-identical for the display cache.
  card(title, w, h, foot) {
    const x = (W - w) >> 1, y = (H - h) >> 1;
    for (let i = 0; i < this.p.length; i++) this.p[i] = (this.p[i] >> 1) & 0x7bef;
    this.box(x, y, w, h, rule);
    this.box(x + 1, y + 1, w - 2, h - 2, dark);
    this.box(x + 1, y + 1, w - 2, 26, panel);
    this.box(x, y, w, 2, amber);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 12; j++)
      this.box(x + 9 + 6 * i + (11 - j >> 2), y + 8 + j, 4, 1, amber);
    const large = width(title) * 2 <= w - 42;
    this.label(x + 34, y + (large ? 7 : 10), title, text, large ? 2 : 1);
    if (foot) {
      this.box(x + 8, y + h - 18, w - 16, 1, rule);
      this.label((W - width(foot)) >> 1, y + h - 12, foot, teal);
    }
    return { left: x + 7, right: x + w - 7, top: y + 31 };
  }
}

// Prompts arrive as separate lines, sometimes only one pixel apart.
// Keep them separate instead of merging them as ordinary menu fragments.
function prompt(g, lines) {
  const rows = [];
  for (const { text } of lines) for (let s of text.split('\n')) {
    while (s.length > 44) {
      const cut = s.lastIndexOf(' ', 44);
      if (cut < 1) return false;
      rows.push(s.slice(0, cut));
      s = s.slice(cut + 1);
    }
    rows.push(s);
  }
  if (!rows.length || rows.length > 12) return false;
  const w = Math.max(186, ...rows.map(s => width(s) + 30));
  const { top } = g.card('CONFIRM', w, rows.length * 12 + 43);
  rows.forEach((s, i) => g.label((W - width(s)) >> 1, top + 4 + 12 * i, s, i === rows.length - 1 ? teal : text));
  return g.ok;
}

function menu(g, lines, st, game, help) {
  if (!help && !lines.some(l => l.kind === TEXT.cursor)) {
    const message = lines.filter(l => l.kind <= TEXT.field);
    return message.every(l => l.kind === TEXT.text) && prompt(g, message);
  }
  if (lines.some(l => l.kind === TEXT.thermo && (!Number.isInteger(l.a) || l.a < 1 || l.a > 16))) return false;
  const entries = help || menuRows(lines, game);
  const title = help ? 'CONTROLS' : (entries.findLast(r => r.title && r.text)?.text ?? 'GAME MENU').toUpperCase();
  const rows = entries.filter(r => !r.title);
  if (!rows.length || width(title) > 210) return false;
  const foot = help ? 'ESC CLOSE' : st.typing ? 'ENTER SAVE    ESC CANCEL' : 'ARROWS MOVE   ENTER SELECT   ESC BACK';
  const dy = help ? 10 : 16, h = 52 + dy * rows.length;
  if (h > H - 4) return false;
  const { left, right, top } = g.card(title, 254, h, foot);
  rows.forEach(({ text: name, value = '', slider, slot, on }, i) => {
    const y = top + i * dy, baseline = y + (help ? 1 : 4);
    const color = on ? dark : text;
    if (on) {
      g.box(left, y, right - left, dy - 1, amber);
      g.label(left + 5, baseline, '>', dark);
    } else if (i % 2 === 0) g.box(left, y, right - left, dy - 1, panel);
    if (slot) name = (i + 1) + '  ' + name;
    if (slider) {
      const [filled, count] = value.split('/').map(Number);
      for (let j = 0; j < count; j++)
        g.box(left + 17 + 11 * j, baseline + 1, 9, 5, j < filled ? teal : rule);
    } else {
      if (name.length + value.length > 35) g.ok = false;
      g.label(left + (help ? 6 : 17), baseline, name, color);
    }
    if (value) g.label(right - 7 - width(value), baseline, value, on ? dark : teal);
  });
  return g.ok;
}

function hud(g, st, cruise) {
  g.box(0, 177, W, 23, dark);
  g.box(0, 177, W, 1, rule);
  function meter(x, key, value, color) {
    g.label(x, 182, key, color);
    const n = String(Math.max(0, value)) + '%';
    g.label(x + 58 - width(n), 182, n, color === red ? red : text);
    for (let i = 0; i < 10; i++) g.box(x + 6 * i, 192, 4, 4, i * 10 < value ? color : rule);
  }
  meter(5, 'HP', st.health, st.health <= 25 ? red : amber);
  meter(71, 'ARM', st.armor, teal);
  g.label(138, 181, (WEAPONS[st.weapon] ?? '').toUpperCase(), pale);
  g.label(138, 191, st.ammo < 0 ? '--' : String(st.ammo), st.ammo ? amber : red);
  for (const [i, mask, code, ink] of [[0, 9, 'B', rgb(0x7dbbff)], [1, 18, 'Y', rgb(0xffdf6d)], [2, 36, 'R', red]]) {
    const x = 227 + i * 12;
    g.box(x, 183, 10, 12, st.keys & mask ? ink : panel);
    g.label(x + 3, 185, code, st.keys & mask ? dark : rule);
  }
  const title = levelName(st), time = clock(st.seconds);
  g.label(W - 5 - width(title), 181, title, teal);
  g.label(W - 5 - width(time), 191, time, text);
  if (cruise) g.label(186, 191, 'RUN', teal);
}

// The bundled engine's am_map.c encodes map features as palette indices.
// Contrast stays stable even when a custom game uses a dark palette. Do not
// change geometry, reveal unexplored walls or overwrite unknown markers.
const mapColors = new Int32Array(256).fill(-1);
mapColors[0] = dark;                 // background
mapColors[64] = pale;                // floor change
mapColors[96] = text;                // crosshair and two-sided walls
mapColors[99] = rgb(0x758ba8);       // computer map
mapColors[104] = rule;               // optional grid
mapColors[176] = amber;              // walls
mapColors[184] = red;                // teleporters
mapColors[209] = teal;               // player
mapColors[231] = rgb(0xffdf6d);      // ceiling change

function map(g, indices, st, name) {
  const time = clock(st.seconds);
  if (width(name) + width(time) > W - 96) return false;
  let left = W, top = H, right = -1, bottom = -1;
  for (let i = 0; i < W * 168; i++) {
    const index = indices[i], color = mapColors[index];
    if (color >= 0) g.p[i] = color;
    if (index === 209) {
      const x = i % W, y = Math.floor(i / W);
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
  }
  // Locate the tiny player arrow at low zoom, including after panning.
  if (right >= 0 && right - left < 12 && bottom - top < 12) {
    const cx = (left + right) >> 1, cy = (top + bottom) >> 1;
    for (const dx of [-1, 1]) for (const dy of [-1, 1]) {
      for (let k = 5; k <= 8; k++) {
        for (const [x, y] of [[cx + dx * k, cy + dy * 8], [cx + dx * 8, cy + dy * k]]) {
          const at = y * W + x;
          if (x >= 0 && x < W && y >= 0 && y < 168 && indices[at] === 0) g.p[at] = teal;
        }
      }
    }
  }
  g.box(0, 168, W, 32, dark);
  g.box(0, 168, W, 1, amber);
  g.label(6, 173, 'MAP', amber);
  g.label(34, 173, name, text);
  g.label(W - 6 - width(time), 173, time, teal);
  g.box(6, 183, W - 12, 1, rule);
  let x = 6;
  for (const [key, value, total] of [['K', st.kills, st.totalKills], ['I', st.items, st.totalItems], ['S', st.secrets, st.totalSecrets]]) {
    const count = (value ?? 0) + '/' + (total ?? 0);
    g.label(x, 188, key, teal);
    g.label(x + 9, 188, count, text);
    x += width(count) + 20;
  }
  if (x < 186) g.label(186, 188, '+/- ZOOM    TAB CLOSE', pale);
  return g.ok;
}

/** Return false for anything we cannot completely reproduce at 320 x 200.
 * The host will discard this raster and use the original text view instead. */
export function paintOverlay(bitmap, { lines, pixels }, st, { help, game, bar, cruise }) {
  const g = new Paint(bitmap.pixels);
  if (help) return menu(g, lines, st, game, help);
  if (lines.some(l => !Number.isInteger(l.kind) || l.kind < TEXT.text || l.kind > TEXT.hud)) return false;
  const modal = st.menu || lines.some(l => l.kind <= TEXT.field);
  if (modal && st.screen !== LEVEL) return menu(g, lines, st, game);
  if (st.screen === TITLE) {
    if (lines.length) return false;
    g.box(0, 184, W, 16, dark);
    const hint = 'ENTER MENU    F1 KEYS    CTRL+X EXIT';
    g.label((W - width(hint)) >> 1, 189, hint, teal);
    return g.ok;
  }
  if (st.screen !== LEVEL) return false;
  const messages = lines.filter(l => l.kind === TEXT.hud && l.text.trim());
  const names = messages.filter(l => l.y > 100);
  if (names.length > 1 || (names.length && !st.map)) return false;
  if (st.map) {
    const name = game === 'freedoom' ? levelName(st) : names[0]?.text.trim() || levelName(st);
    if (!map(g, pixels, st, name)) return false;
  } else if (bar === 'row') hud(g, st, cruise);
  const notices = messages.filter(l => !(l.y > 100));
  if (notices.length > 3) return false;
  for (const [i, item] of notices.entries()) {
    const message = item.text.trim(), y = 4 + i * 14;
    if (width(message) > W - 24) return false;
    g.box(4, y, width(message) + 13, 13, dark);
    g.box(4, y, 2, 13, amber);
    g.label(11, y + 3, message, text);
  }
  if (modal) return menu(g, lines, st, game);
  if (st.paused) g.card('PAUSED', 146, 52, 'P RESUME');
  return g.ok;
}

// The native deathmatch renderer supplies only the view. Keep the centre
// clear and the score visible even when the board is reducing colour depth.
export function paintDuel({ pixels }, { opponent, state, time, limit, countdown, flash, seat, roster }, map) {
  const g = new Paint(pixels, map);
  const { frags, rivalFrags, health, armor, ammo, dead, hurt, scores } = state;
  const score = scores ? 'YOU ' + frags + '  BEST ' + Math.max(frags, rivalFrags) + '   ' +
    scores.map((n, i) => 'P' + (i + 1) + ' ' + (n ?? '-')).join(' ') :
    'YOU ' + frags + '  /  ' + opponent + ' ' + rivalFrags;
  g.box(0, 0, W, 13, dark);
  g.box(0, 0, 3, 13, teal);
  g.label(8, 3, score.slice(0, 43), text);
  if (width(score) <= 219) g.label(230, 3, 'TO ' + limit, amber);
  g.label(W - width(time) - 6, 3, time, pale);
  g.box(0, H - 15, W, 15, dark);
  g.box(0, H - 15, W, 1, hurt || dead ? red : rule);
  g.label(7, H - 11, 'HP ' + Math.max(0, health), health < 30 ? red : teal);
  g.label(61, H - 11, 'ARM ' + armor, pale);
  g.label(123, H - 11, 'AMMO ' + (ammo < 0 ? '-' : ammo), amber);
  if (scores && Number.isInteger(seat)) g.label(198, H - 11, 'YOU P' + (seat + 1), teal);
  g.label(261, H - 11, 'ESC EXIT', pale);
  if (hurt && !dead) {
    g.box(0, 13, 2, H - 28, red);
    g.box(W - 2, 13, 2, H - 28, red);
  }
  const msg = countdown ? 'READY  ' + countdown : dead ? 'E TO RESPAWN' : flash;
  if (msg) {
    const y = countdown ? 76 : 32, scale = countdown ? 2 : 1, w = width(msg) * scale;
    g.box((W - w >> 1) - 6, y - 4, w + 12, 7 * scale + 8, dark);
    g.label(W - w >> 1, y, msg, dead ? red : teal, scale);
  }
  if (countdown && roster) {
    g.box(84, 98, 152, 54, dark);
    roster.forEach((name, i) => g.label(92, 104 + 12 * i,
      (i === seat ? '> ' : '  ') + 'P' + (i + 1) + '  ' + name, i === seat ? teal : text));
  }
}

// Preserve world indices and draw HUD inks using the active game palette.
const inksByPalette = new WeakMap();
export function indexedDuel({pixels, palette}, info) {
  let inks = inksByPalette.get(palette);
  if (!inks) inksByPalette.set(palette, inks = new Map());
  const image = {pixels: Uint8Array.from(pixels), palette};
  paintDuel(image, info, ink => {
    if (inks.has(ink)) return inks.get(ink);
    const rgb = [ink & 31, (ink >> 5) & 63, ink >> 11];
    let best = Infinity, index = 0;
    for (let i = 0; i < 256; i++) {
      let d = 0;
      for (let k = 0; k < 3; k++)
        d += ((palette.raw[i*4+k]/255)**(1/1.3) - rgb[k]/(k === 1 ? 63 : 31))**2;
      if (d < best) { best = d; index = i; }
    }
    inks.set(ink,index);
    return index;
  });
  return image;
}
