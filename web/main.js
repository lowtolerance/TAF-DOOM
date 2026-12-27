// The browser host accepts native gameplay frames and TAF cell snapshots.
// Only the latest of either kind gets painted at the next animation frame.
import { TerminalSession } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { EventEmitter } from 'node:events';
import { createDoom } from './app/player.js';
import { Keyboard } from './app/keyboard.js';
import { TICS } from './app/engine.js';
import { rgba } from './pixels.js';
import { bindInput } from './input.js';
import { localGame, gameStorage, integerWidth } from './game.js';
import { doomBank, doomSound } from './app/audio.js';
import { createPageAudio } from '@lowtolerance/taf-audio/web/page';

const $ = id => document.getElementById(id), canvas = $('screen'), ctx = canvas.getContext('2d', { alpha: false });
const touch = matchMedia('(any-pointer: coarse)').matches;
document.body.classList.toggle('touch', touch);

// ---- painting ----
const VGA = ['000000', 'aa0000', '00aa00', 'aa5500', '0000aa', 'aa00aa', '00aaaa', 'aaaaaa', '555555', 'ff5555', '55ff55', 'ffff55', '5555ff', 'ff55ff', '55ffff', 'ffffff'].map(h => parseInt(h, 16));
const pack = c => 0xff000000 | (c & 255) << 16 | c & 0xff00 | c >> 16 & 255; // to the canvas byte order
const ink = (c, base) => c < 0 ? base : c < 16 ? VGA[c] : c & 0xffffff;
// Every block character as a 2 by 6 grid, which holds halves, quarters and sixths exactly.
const BLOCKS = new Map([[' ', 0], ['█', 0xfff]]);
[...' ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█'].forEach((ch, m) => { let bits = 0; for (let y = 0; y < 6; y++) for (let x = 0; x < 2; x++) if (m >> (y < 3 ? 0 : 2) + x & 1) bits |= 1 << 2 * y + x; BLOCKS.set(ch, bits); });
for (let i = 0; i < 60; i++) { let m = i + 1; if (m >= 21) m++; if (m >= 42) m++; let bits = 0; for (let y = 0; y < 6; y++) for (let x = 0; x < 2; x++) if (m >> 2 * (y >> 1) + x & 1) bits |= 1 << 2 * y + x; BLOCKS.set(String.fromCodePoint(0x1fb00 + i), bits); }
const small = document.createElement('canvas'), sctx = small.getContext('2d', { alpha: false });
let image, px, grid, bitmap;
const display = {
  get enabled() { return $('pixels').checked; },
  present(frame) {
    if (!this.enabled) return false;
    const { width, height } = frame;
    if (bitmap?.width !== width || bitmap?.height !== height) bitmap = sctx.createImageData(width, height);
    rgba(frame, bitmap.data);
    grid = null;
    later();
    return true;
  },
};
function paint() {
  if (!page || (!grid && !bitmap)) return;
  const { width, height } = canvas.getBoundingClientRect();
  const dpr = density(), W = Math.round(width * dpr), H = Math.round(height * dpr);
  if (!W || !H) return;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  if (!grid) {
    if (small.width !== bitmap.width || small.height !== bitmap.height) {
      small.width = bitmap.width;
      small.height = bitmap.height;
    }
    sctx.putImageData(bitmap, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(small, 0, 0, W, H);
    return;
  }
  const { cols, rows, ch, fg, bg } = grid;
  if (!image || small.width !== cols * 2 || small.height !== rows * 6) { small.width = cols * 2; small.height = rows * 6; image = sctx.createImageData(cols * 2, rows * 6); px = new Uint32Array(image.data.buffer); }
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
  reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  constructor() { super(); Object.assign(this, size()); }
  write(cells) { grid = cells; later(); return true; }
  resize() { const s = size(); if (s.cols !== this.cols || s.rows !== this.rows) { Object.assign(this, s); this.emit('resize', s); } later(); }
  close() { if (!this.closed) { this.closed = true; this.emit('close'); } }
}

// ---- local display settings. Neither option touches the game clock. ----
const density = () => Math.min(3, devicePixelRatio || 1);
function fit() {
  const stage = $('stage'), shape = $('scale').value;
  const width = shape === 'integer' && integerWidth(stage.clientWidth, stage.clientHeight, density());
  $('tube').style.width = width ? width + 'px' : '';
  $('tube').classList.toggle('native', shape !== 'corrected');
}
function updateDisplay() {
  const selected = $('scale').selectedOptions[0];
  $('aspect').textContent = selected.dataset.short;
  $('aspect').setAttribute('aria-label', 'Change scaling. Current setting is ' + selected.textContent);
  $('filter').setAttribute('aria-pressed', String($('crt').checked));
  $('tube').classList.toggle('crt', $('crt').checked);
  fit();
}
$('aspect').onclick = () => {
  const select = $('scale');
  select.selectedIndex = (select.selectedIndex + 1) % select.length;
  updateDisplay();
};
$('filter').onclick = () => { $('crt').checked = !$('crt').checked; updateDisplay(); };
new ResizeObserver(fit).observe($('stage'));
window.addEventListener('resize', () => { fit(); later(); });

// ---- controls ----
let page, bank, audio, game;
function selectMode(pixels) {
  $('pixels').checked = pixels;
  $('mode').textContent = pixels ? 'Pixels' : 'Text';
  $('mode').setAttribute('aria-pressed', String(pixels));
  $('size').hidden = pixels;
  $('size').disabled = pixels;
}
function soundState() {
  const on = !document.hidden && $('sound').checked && audio?.running;
  $('mute').setAttribute('aria-pressed', String(!!on));
  $('mute').title = on ? 'Mute sound' : 'Enable sound';
}
function enableAudio(event) {
  if ($('mute').contains(event?.target ?? null) || !audio || !$('sound').checked || audio.running || document.hidden) return;
  audio.start().then(soundState);
}
$('fullscreen').hidden = !document.fullscreenEnabled;
$('fullscreen').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { $('fullscreen').hidden = true; }
};
$('mode').onclick = () => selectMode(!display.enabled);
$('mute').onclick = () => {
  if (!audio) return;
  $('sound').checked = !($('sound').checked && audio.running);
  audio.service.mute(!$('sound').checked);
  enableAudio();
  soundState();
};
$('tools').addEventListener('click', () => canvas.focus());
$('size').onclick = () => {
  detail = (detail + 1) % DETAIL.length;
  page?.resize();
  $('size').textContent = ['Detail', 'Fine', 'Bold'][detail];
};
new ResizeObserver(() => { page?.resize(); }).observe(canvas);

// Update the touch pad only on a context change. Held pointers still
// release the action that was pressed, even if its caption has changed.
function touchActions({ state, help }) {
  const menu = state.menu || !state.playing;
  const map = !help && !menu && state.map;
  const actions = help ? [['Back', 'escape'], ['Close', 'escape']] :
    menu ? [['Back', 'escape'], ['Enter', 'enter']] :
    map ? [['Zoom −', '-'], ['Zoom +', '=']] : [['Use', ' '], ['Fire', 'ctrl']];
  for (const [i, id] of ['use', 'fire'].entries()) {
    $(id).textContent = actions[i][0];
    $(id).dataset.key = actions[i][1];
  }
  $('pause').textContent = state.paused ? 'Resume' : 'Pause';
  $('map').textContent = map ? 'Close' : 'Map';
  $('help').textContent = help ? 'Close' : 'Help';
  $('weapon').disabled = $('map').disabled = $('pause').disabled = menu || help;
  $('hud').disabled = menu || help || map;
}

// ---- loading ----
async function fetchBytes(url, total, progress) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status})`);
  const reader = response.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; progress?.(Math.min(1, n / total)); }
  const all = new Uint8Array(n); let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
let hosted, module, info, loading = false;
const hostStorage = gameStorage();

function selectGame(next) {
  game = next;
  bank = undefined;
  if (game && info?.sound !== false) {
    try { bank = doomBank(game.wad); }
    catch { /* Some supported games have no playable audio. */ }
  }
  $('name').textContent = game?.name || 'Choose a game';
  $('name').title = game?.name || '';
  $('source').textContent = game ? (game.scope ? 'Local IWAD' : 'Host IWAD') + ' · ' +
    (game.wad.length / 1048576).toFixed(1) + ' MiB' : 'Local IWAD · up to 64 MiB';
  $('restore').hidden = !hosted || !game?.scope;
  $('credit').hidden = game?.game !== 'freedoom';
  $('sound').parentElement.hidden = $('mute').hidden = !bank;
  $('go').textContent = 'Play';
}

async function prepare(load) {
  if (loading || page) return;
  loading = true;
  $('say').textContent = '';
  $('bar').hidden = false;
  $('bar').value = 0;
  $('go').disabled = $('choose').disabled = $('restore').disabled = true;
  try {
    selectGame(await load());
  } catch (error) {
    $('say').textContent = error.message;
    if (!game && !info?.localOnly) $('go').textContent = 'Retry';
  } finally {
    loading = false;
    $('bar').hidden = true;
    $('go').disabled = !game && info?.localOnly === true;
    $('choose').disabled = !module;
    $('restore').disabled = false;
    if (document.activeElement === document.body) ($('go').disabled ? $('choose') : $('go')).focus({ preventScroll: true });
  }
}

async function fromHost() {
  module = await WebAssembly.compile(await (await fetch('./doom.wasm')).arrayBuffer());
  info = await (await fetch('./game.json')).json();
  if (info.localOnly) return null;
  const files = info.parts ?? ['game.bin'], packed = [];
  for (let i = 0; i < files.length; i++) packed.push(await fetchBytes('./' + files[i], info.size / files.length, p => { $('bar').value = (i + p) / files.length; }));
  let wad = new Uint8Array(await new Blob(packed).arrayBuffer());
  if (wad[0] === 31 && wad[1] === 139) wad = new Uint8Array(await new Response(new Blob([wad]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  return hosted = { module, wad, name: info.name, game: info.game, args: info.args, storage: hostStorage };
}

$('choose').onclick = () => $('file').click();
$('file').onchange = () => {
  const [file] = $('file').files;
  $('file').value = '';
  if (!file || !module) return;
  prepare(async () => {
    const local = await localGame(file);
    return { ...local, module, args: info?.args, storage: gameStorage(local.scope) };
  });
};
$('restore').onclick = () => { if (hosted) prepare(() => hosted); };
prepare(fromHost);

$('go').addEventListener('click', async () => {
  if (!game) return prepare(fromHost);
  if (page) return;
  $('start').hidden = true;
  document.body.classList.add('playing');
  selectMode(display.enabled);
  updateDisplay();
  canvas.focus();
  const keyboard = new Keyboard(), listeners = new AbortController(), { signal } = listeners;
  let state, help, end;
  try {
    page = new Page();
    const session = new TerminalSession(page), app = createDoom(game);
    bindInput({ canvas, keyboard, menu: () => help || !state?.playing || state.menu, useText: () => selectMode(false), signal });
    addEventListener('beforeunload', event => event.preventDefault(), { signal });
    $('leave').addEventListener('click', () => keyboard.event('f12', true), { signal });
    $('weapon').addEventListener('click', () => {
      canvas.focus();
      if (!state?.playing || state.menu) return;
      const own = [0, 1, 2, 3, 4, 5, 6].filter(k => state.weapons >> k & 1);
      if (!own.length) return;
      const next = String(own[(own.indexOf(state.weapon) + 1) % own.length] + 1);
      keyboard.event(next, true);
      keyboard.event(next, false);
    }, { signal });
    if (bank) {
      audio = createPageAudio({ bank });
      audio.service.mute(!$('sound').checked);
      enableAudio();
      soundState();
      // TAF revokes a browser audio grant on backgrounding. A gesture can restore it.
      for (const name of ['pointerdown', 'keydown']) addEventListener(name, enableAudio, { signal });
      document.addEventListener('visibilitychange', soundState, { signal });
    }
    // This transport never sends snapshots across a network. Coalesce them
    // locally and keep the game cadence even on a large desktop canvas.
    end = await runApp(session, app, {
      keyboard, display, link: { maxFPS: TICS }, blocks: 'sextant',
      sound: audio && doomSound(audio.service),
      stats(s) {
        if (touch && (s.help !== help || s.state.menu !== state?.menu || s.state.map !== state?.map ||
            s.state.playing !== state?.playing || s.state.paused !== state?.paused)) touchActions(s);
        state = s.state;
        help = s.help;
        window.doomStats = s;
      },
    });
  } catch (error) { end = { error }; }
  finally {
    listeners.abort();
    audio?.close();
    audio = undefined;
    page?.close();
    page = grid = bitmap = null;
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    document.body.classList.remove('playing');
    $('say').textContent = end?.error ? `Game stopped. ${end.error.message}` : '';
    $('go').textContent = 'Play again';
    $('start').hidden = false;
    $('go').focus({ preventScroll: true });
  }
});
