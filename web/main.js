// The browser host. The app is the same one that runs in a terminal. Here TAF hands over its cell
// grid, and this file paints it, feeds in keys and touches, and plays the sounds.
import { TerminalSession } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { EventEmitter } from 'node:events';
import { createDoom } from './app/player.js';
import { Keyboard } from './app/keyboard.js';

const $ = id => document.getElementById(id), canvas = $('screen'), ctx = canvas.getContext('2d', { alpha: false });
const touch = matchMedia('(pointer: coarse)').matches;
document.body.classList.toggle('touch', touch);
if (touch) $('keys').textContent = 'The pad moves and turns you, and moves the cursor in menus. Tap the picture for Enter. Drag on it to turn faster. Turn the phone sideways for a bigger picture.';

// ---- painting ----
const VGA = ['000000', 'aa0000', '00aa00', 'aa5500', '0000aa', 'aa00aa', '00aaaa', 'aaaaaa', '555555', 'ff5555', '55ff55', 'ffff55', '5555ff', 'ff55ff', '55ffff', 'ffffff'].map(h => parseInt(h, 16));
const pack = c => 0xff000000 | (c & 255) << 16 | c & 0xff00 | c >> 16 & 255; // to the canvas byte order
const ink = (c, base) => c < 0 ? base : c < 16 ? VGA[c] : c & 0xffffff;
// Every block character as a 2 by 6 grid, which holds halves, quarters and sixths exactly.
const BLOCKS = new Map([[' ', 0], ['█', 0xfff]]);
[...' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'].forEach((ch, m) => { let bits = 0; for (let y = 0; y < 6; y++) for (let x = 0; x < 2; x++) if (m >> (y < 3 ? 0 : 2) + x & 1) bits |= 1 << 2 * y + x; BLOCKS.set(ch, bits); });
for (let i = 0; i < 60; i++) { let m = i + 1; if (m >= 21) m++; if (m >= 42) m++; let bits = 0; for (let y = 0; y < 6; y++) for (let x = 0; x < 2; x++) if (m >> 2 * (y >> 1) + x & 1) bits |= 1 << 2 * y + x; BLOCKS.set(String.fromCodePoint(0x1fb00 + i), bits); }
const small = document.createElement('canvas'), sctx = small.getContext('2d', { alpha: false });
let image, px, grid = null;
function paint() {
  if (!grid) return;
  const { cols, rows, ch, fg, bg } = grid, dpr = Math.min(3, devicePixelRatio || 1), W = Math.round(canvas.clientWidth * dpr), H = Math.round(canvas.clientHeight * dpr);
  if (!W || !H) return;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  if (small.width !== cols * 2 || small.height !== rows * 6) { small.width = cols * 2; small.height = rows * 6; image = sctx.createImageData(cols * 2, rows * 6); px = new Uint32Array(image.data.buffer); }
  const words = [], line = cols * 2;
  for (let i = 0, y = 0; y < rows; y++) for (let x = 0; x < cols; x++, i++) {
    const g = ch[i], bits = BLOCKS.get(g), b = pack(ink(bg[i], 0x0d0404)), f = bits ? pack(ink(fg[i], 0xf0e2d2)) : b;
    if (bits === undefined && g) words.push(i);
    for (let j = 0, at = y * 6 * line + x * 2; j < 6; j++, at += line) { px[at] = (bits >> 2 * j & 1) ? f : b; px[at + 1] = (bits >> 2 * j + 1 & 1) ? f : b; }
  }
  sctx.putImageData(image, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, W, H);
  const cw = W / cols, rh = H / rows;
  ctx.font = `bold ${Math.min(cw * 1.64, rh * 0.9)}px "DejaVu Sans Mono", Menlo, Consolas, monospace`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const i of words) {
    const x = i % cols * cw, y = Math.floor(i / cols) * rh, g = ch[i];
    ctx.fillStyle = '#' + ink(fg[i], 0xf0e2d2).toString(16).padStart(6, '0');
    if (g === '━' || g === '═') ctx.fillRect(Math.floor(x), y + rh / 2 - dpr, Math.ceil(cw) + 1, 2 * dpr);
    else if (g === '┃' || g === '║') ctx.fillRect(x + cw / 2 - dpr, Math.floor(y), 2 * dpr, Math.ceil(rh) + 1);
    else if ('░▒▓'.includes(g)) { ctx.globalAlpha = { '░': .3, '▒': .5, '▓': .75 }[g]; ctx.fillRect(x, y, cw, rh); ctx.globalAlpha = 1; }
    else ctx.fillText(g, x + cw / 2, y + rh * .53);
  }
}
let asked = false;
const later = () => { if (!asked) { asked = true; requestAnimationFrame(() => { asked = false; paint(); }); } };

// ---- the terminal this page pretends to be ----
const DETAIL = touch ? [6.2, 4.4, 8] : [8, 5.5, 11]; // width of a cell, in CSS pixels
let detail = 0;
const size = () => {
  const cell = DETAIL[detail], w = canvas.clientWidth, h = canvas.clientHeight;
  return { cols: Math.max(44, Math.min(240, Math.floor(w / cell))), rows: Math.max(16, Math.min(110, Math.floor(h / (Math.max(cell, w / 240) * 2)))) };
};
class Page extends EventEmitter {
  kind = 'page'; cells = true; closed = false;
  constructor() { super(); Object.assign(this, size()); }
  write(cells) { grid = cells; later(); return true; }
  resize() { const s = size(); if (s.cols !== this.cols || s.rows !== this.rows) { Object.assign(this, s); this.emit('resize', s); } later(); }
  close() { if (!this.closed) { this.closed = true; this.emit('close'); } }
}

// ---- sound: Doom's 8-bit samples ----
let audio;
const clips = new Map(), voices = new Map();
const sound = {
  play({ id, data, channel, volume, pan }) {
    if (!audio) return;
    this.stop(channel);
    let clip = clips.get(id);
    if (!clip) {
      const d = data(), rate = d[2] | d[3] << 8, n = Math.min(d.length - 8, d[4] | d[5] << 8 | d[6] << 16) - 32;
      if (n < 1) return;
      clip = audio.createBuffer(1, n, Math.max(8000, rate)); const out = clip.getChannelData(0);
      for (let i = 0; i < n; i++) out[i] = (d[24 + i] - 128) / 128;
      clips.set(id, clip);
    }
    const source = audio.createBufferSource(), gain = audio.createGain(), side = audio.createStereoPanner();
    source.buffer = clip; source.connect(gain).connect(side).connect(audio.destination);
    const voice = { source, gain, side }; voices.set(channel, voice); this.adjust({ channel, volume, pan }); source.start();
  },
  adjust({ channel, volume, pan }) { const v = voices.get(channel); if (v) { v.gain.gain.value = volume / 127 * .6; v.side.pan.value = Math.max(-1, Math.min(1, (pan - 128) / 127)); } },
  stop(channel) { const v = voices.get(channel); if (v) { try { v.source.stop(); } catch {} voices.delete(channel); } },
};

// ---- saved games, in this browser ----
const saved = new Map(), PREFIX = 'taf-doom:';
const storage = {
  read(name) {
    if (saved.has(name)) return saved.get(name);
    try { const t = localStorage.getItem(PREFIX + name); return t ? Uint8Array.from(atob(t), c => c.charCodeAt(0)) : null; } catch { return null; }
  },
  write(name, bytes) { saved.set(name, bytes); try { let t = ''; for (const b of bytes) t += String.fromCharCode(b); localStorage.setItem(PREFIX + name, btoa(t)); } catch {} },
  remove(name) { saved.delete(name); try { localStorage.removeItem(PREFIX + name); } catch {} },
};

// ---- keys, mouse and touch ----
const keyboard = new Keyboard();
const NAMES = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'enter', Escape: 'escape', Tab: 'tab', Backspace: 'backspace', Shift: 'shift', Control: 'ctrl', Alt: 'alt', Pause: 'pause' };
const pressed = new Set();
function key(event, down) {
  if (event.metaKey || !page) return;
  const name = NAMES[event.key] ?? (/^F\d+$/.test(event.key) ? event.key.toLowerCase() : event.key.length === 1 ? event.key.toLowerCase() : null);
  if (!name || /^f(5|11|12)$/.test(name)) return;
  event.preventDefault();
  if (event.repeat) return;
  if (down) pressed.add(name); else pressed.delete(name);
  keyboard.event(name, down);
}
const letGo = () => { for (const name of pressed) keyboard.event(name, false); pressed.clear(); keyboard.buttons(0); };
let page = null, state = null;
// Ctrl to fire and W to walk is also "close this tab", and a page may only ask first.
addEventListener('beforeunload', e => { if (page) e.preventDefault(); });
addEventListener('keydown', e => key(e, true)); addEventListener('keyup', e => key(e, false)); addEventListener('blur', letGo);
document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
canvas.addEventListener('mousedown', e => {
  if (touch || !page) return;
  canvas.focus();
  if (document.pointerLockElement !== canvas) { try { canvas.requestPointerLock()?.catch?.(() => {}); } catch {} return; }
  keyboard.buttons(keyboard.mouse.buttons | 1 << (e.button === 2 ? 1 : 0));
});
addEventListener('mouseup', () => keyboard.buttons(0));
canvas.addEventListener('contextmenu', e => e.preventDefault());
addEventListener('mousemove', e => { if (document.pointerLockElement === canvas) keyboard.move(e.movementX * 5); });

let drag = null;
canvas.addEventListener('pointerdown', e => {
  if (!touch || !page) return;
  if (state && (state.menu || !state.playing)) { // in menus a tap is Enter, and the pad moves the cursor
    keyboard.event('enter', true); keyboard.event('enter', false); return;
  }
  drag = { id: e.pointerId, x: e.clientX };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => { if (drag?.id === e.pointerId) { keyboard.move((e.clientX - drag.x) * 9); drag.x = e.clientX; } });
for (const n of ['pointerup', 'pointercancel']) canvas.addEventListener(n, () => { drag = null; });
for (const b of document.querySelectorAll('[data-key]')) {
  const name = b.dataset.key; let on = false;
  const set = down => { if (on === down) return; on = down; keyboard.event(state?.menu && down === true && (name === 'ctrl' || name === ' ') ? 'enter' : name, down); };
  b.addEventListener('pointerdown', e => { e.preventDefault(); b.setPointerCapture(e.pointerId); set(true); });
  for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(n, () => set(false));
  b.addEventListener('keydown', e => e.stopPropagation());
}
{
  const stick = $('stick'), knob = stick.firstElementChild, on = new Set(); let id = null;
  const want = names => { for (const n of on) if (!names.includes(n)) { on.delete(n); keyboard.event(n, false); } for (const n of names) if (!on.has(n)) { on.add(n); keyboard.event(n, true); } };
  const move = e => {
    const r = stick.getBoundingClientRect(); let x = (e.clientX - r.left) / r.width * 2 - 1, y = (e.clientY - r.top) / r.height * 2 - 1;
    const far = Math.max(1, Math.hypot(x, y)); x /= far; y /= far;
    knob.style.transform = `translate(${x * 42}px, ${y * 42}px)`;
    want([y < -.35 && 'up', y > .35 && 'down', x < -.4 && 'left', x > .4 && 'right'].filter(Boolean));
  };
  stick.addEventListener('pointerdown', e => { e.preventDefault(); id = e.pointerId; stick.setPointerCapture(id); move(e); });
  stick.addEventListener('pointermove', e => { if (e.pointerId === id) move(e); });
  for (const n of ['pointerup', 'pointercancel']) stick.addEventListener(n, () => { id = null; knob.style.transform = ''; want([]); });
}
$('weapon').addEventListener('click', () => {
  if (!state) return;
  const own = [0, 1, 2, 3, 4, 5, 6].filter(k => state.weapons >> k & 1), now = own.indexOf(state.weapon), next = String(own[(now + 1) % own.length] + 1);
  keyboard.event(next, true); setTimeout(() => keyboard.event(next, false), 90);
});
$('size').addEventListener('click', () => { detail = (detail + 1) % DETAIL.length; page?.resize(); });
new ResizeObserver(() => { page ? page.resize() : later(); }).observe(canvas);

// ---- loading ----
async function fetchBytes(url, total, progress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const reader = response.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; progress?.(Math.min(1, n / total)); }
  const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
async function load() {
  const info = await (await fetch('./game.json')).json(), files = info.parts ?? ['game.bin'], packed = [];
  for (let i = 0; i < files.length; i++) packed.push(await fetchBytes('./' + files[i], info.size / files.length, p => { $('bar').firstElementChild.style.width = `${(i + p) / files.length * 100}%`; }));
  let wad = new Uint8Array(await new Blob(packed).arrayBuffer());
  if (wad[0] === 31 && wad[1] === 139) wad = new Uint8Array(await new Response(new Blob([wad]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  const module = await WebAssembly.compile(await (await fetch('./doom.wasm')).arrayBuffer());
  return { module, wad, name: info.name, game: info.game };
}
let game;
load().then(g => { game = g; $('go').disabled = false; $('go').textContent = 'Play'; $('bar').style.visibility = 'hidden'; $('go').focus(); },
  e => { $('say').textContent = e.message; $('go').textContent = 'Not loaded'; });
$('go').addEventListener('click', async () => {
  $('start').hidden = true; document.body.classList.add('playing'); canvas.focus();
  try { audio ??= new AudioContext(); audio.resume(); } catch {}
  page = new Page();
  const session = new TerminalSession(page), app = createDoom({ ...game, storage });
  const services = { keyboard, sound, blocks: 'sextant', stats: s => { state = s.state; window.doomStats = s; } };
  let end;
  try { end = await runApp(session, app, services); } catch (error) { end = { error }; }
  page.close(); page = null; state = null; document.body.classList.remove('playing');
  if (document.pointerLockElement) document.exitPointerLock();
  $('say').textContent = end?.error ? `Doom stopped: ${end.error.message}` : 'Thanks for playing.';
  $('go').textContent = 'Play again'; $('start').hidden = false;
});
