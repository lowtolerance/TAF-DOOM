// The TAF application: one caller playing one Doom.
import { Doom, KEY, LEVEL, INTERMISSION, TICS, TITLE, W, H } from './engine.js';
import { BLOCKS, PixelSurface, QUALITY } from './pixels.js';
import { inks, overlay, panel, statusRow } from './text.js';

// What each key does while playing. Letters also reach Doom as typed, so cheat codes work.
const PLAY = {
  up: KEY.up, w: KEY.up, down: KEY.down, s: KEY.down, left: KEY.left, right: KEY.right, a: KEY.strafeLeft, d: KEY.strafeRight,
  ',': KEY.strafeLeft, '.': KEY.strafeRight, ctrl: KEY.fire, f: KEY.fire, x: KEY.fire, ' ': KEY.use, e: KEY.use, tab: KEY.tab, escape: KEY.escape, enter: KEY.enter,
  pause: KEY.pause, p: KEY.pause, '-': KEY.minus, '=': KEY.equals, '+': KEY.equals,
};
const MENU = { up: KEY.up, down: KEY.down, left: KEY.left, right: KEY.right, enter: KEY.enter, escape: KEY.escape, backspace: KEY.backspace, tab: KEY.tab };
for (const n of [2, 3, 6, 7, 8, 9, 10]) PLAY['f' + n] = MENU['f' + n] = KEY['f' + n];
const AGAINST = new Map([[KEY.up, KEY.down], [KEY.down, KEY.up], [KEY.left, KEY.right], [KEY.right, KEY.left], [KEY.strafeLeft, KEY.strafeRight], [KEY.strafeRight, KEY.strafeLeft]]);
const WALK = new Set([KEY.up, KEY.down, KEY.strafeLeft, KEY.strafeRight]);

const HELP = [
  { text: 'KEYS', title: true }, { text: '', title: true },
  { text: 'Move', value: 'W S or up, down' }, { text: 'Turn', value: 'left, right' }, { text: 'Step aside', value: 'A D' }, { text: 'Fire', value: 'F or Ctrl' },
  { text: 'Open, use', value: 'Space or E' }, { text: 'Weapons', value: '1 to 7' }, { text: 'Map', value: 'Tab' }, { text: 'Keep running', value: 'R' },
  { text: 'Save, load', value: 'F2, F3' }, { text: 'Brightness', value: 'G' }, { text: 'Status bar', value: 'H' }, { text: 'Block size', value: 'Ctrl+B' }, { text: 'Leave', value: 'Ctrl+X' },
];

/** The largest area for a 4:3 picture that may stretch a little to fill the window. */
export function fit(cols, rows) {
  const w = Math.min(cols, Math.round(rows * 3.6)), h = Math.min(rows, Math.max(1, Math.round(cols / 2.4)));
  return { x: cols - w >> 1, y: rows - h >> 1, w, h };
}

/**
 * module and wad as for Doom. storage(ui) or a storage object keeps saved games.
 * Services a host may grant: keyboard (a Keyboard), sound, blocks, colors (16 for classic
 * terminals), link ({ busy, probe(), heard } to pace frames, where heard counts answers to probe), stats(info) to watch.
 */
export function createDoom({ module, wad, name, game = 'freedoom', storage, args, clock = () => performance.now() }) {
  return async function doom(ui) {
    const { keyboard, sound, link, colors, stats } = ui.services, classic = colors === 16 || ui.capabilities?.encoding === 'cp437' || ui.capabilities?.color === 16, ink = inks(classic);
    const engine = new Doom({ module, wad, name, args, sound, storage: typeof storage === 'function' ? storage(ui) : storage });
    const surface = new PixelSurface();
    let blocks = BLOCKS.includes(ui.services.blocks) ? ui.services.blocks : 'quadrant';
    let gamma = classic ? 1.5 : 1.3, bar = 'auto', help = false, cruise = false;
    let state = engine.state, shown = '', quality = 1, calm = 0, waiting = 0, sent = 0, answered = false;
    let heard = 0, due = clock(), queue = [], frame = null, painted = 0, skipped = 0;
    const down = new Map();
    let lastPaint = -Infinity;

    const classicBar = () => bar === 'doom' || bar === 'auto' && ui.cols >= 132 && ui.rows >= 40;
    function area() {
      const row = state.screen === LEVEL && !classicBar() && bar !== 'off' ? 1 : 0;
      return { ...fit(ui.cols, ui.rows - row), row };
    }
    function arrange() {
      const want = `${classicBar() ? 10 : 11}`;
      if (want !== shown) { shown = want; engine.display(true, +want); }
    }

    function paint() {
      const { screen: s } = ui, at = area();
      s.clear({ bg: classic ? 0 : ink.dark });
      surface.draw(s, { ...frame, width: W, height: at.row && state.map ? H - 32 : H }, at, { blocks, classic, quality, gamma });
      if (at.row) statusRow(s, ui.rows - 1, state, ink, cruise ? 'running' : state.demo ? 'demo: press Esc' : '');
      overlay(s, frame, state, ink, { classic, game, area: at, small: at.w < 132 });
      if (state.screen === TITLE && !state.menu && !help) { const t = ' Enter: menu   F1: keys   Ctrl+X: leave '; s.put(ui.cols - t.length >> 1, ui.rows - 1, t, { fg: ink.gold, bg: ink.dark }); }
      if (help) panel(s, HELP, ink, { classic, wide: 38, foot: 'any key' });
      s.hideCursor();
      ui.flush();
      painted++;
      if (link?.probe && waiting < 8) { waiting++; sent = clock(); link.probe(); }
    }

    // Wait for the terminal, not just the socket: it answers a question after each frame. Too many
    // unanswered means it is still drawing old frames, so skip some and send less detail.
    function ready() {
      if (link?.heard > heard) { answered = true; waiting = Math.max(0, waiting - (link.heard - heard)); heard = link.heard; }
      if (answered && waiting > 0 && clock() - sent > 2000) waiting = 0;
      const slow = link?.busy || answered && waiting > 3;
      if (slow) { skipped++; calm = 0; if (skipped % 3 === 0) quality = Math.min(QUALITY.length - 1, quality + 1); }
      else if (++calm > TICS * 4) { calm = 0; quality = Math.max(1, quality - 1); }
      return !slow;
    }

    /** Returns 'left' to stop. down is undefined when a terminal reports only presses. */
    function key(name, isDown, ctrl = false) {
      const press = isDown !== false;
      if (press) {
        if (name === 'f12' || ctrl && name === 'x') return 'left';
        if (ctrl && name === 'b') { blocks = BLOCKS[(BLOCKS.indexOf(blocks) + 1) % BLOCKS.length]; return; }
        if (help) { help = false; return; }
        if (name === 'f1') { help = true; return; }
      }
      const menu = state.menu || !state.playing;
      if (!press) { for (const code of down.get(name) ?? []) engine.release(code); down.delete(name); return; }
      if (menu) {
        const code = MENU[name] ?? (name.length === 1 ? name.toLowerCase().charCodeAt(0) : 0);
        if (code) engine.hold(!state.menu && name === 'enter' ? KEY.escape : code, 2);
        return;
      }
      name = name.length === 1 ? name.toLowerCase() : name;
      if (name === 'h') { bar = { auto: classicBar() ? 'row' : 'doom', doom: 'row', row: 'off', off: 'auto' }[bar]; }
      if (name === 'g' && !state.map) gamma = gamma >= 1.9 ? 1 : gamma + 0.3;
      if (name === 'r') { cruise = !cruise; if (!cruise) engine.release(KEY.up); }
      const code = PLAY[name], typed = name.length === 1 && name !== ' ' ? name.charCodeAt(0) : 0;
      if (typed && typed !== code) engine.hold(typed, 2);
      if (!code) return;
      if (cruise && (code === KEY.up || code === KEY.down)) { cruise = false; engine.release(KEY.up); }
      if (isDown) { down.set(name, [code]); engine.press(code); return; }
      // No releases: hold a walk long enough to reach the first key repeat, and let a second key
      // (which stops the first from repeating) leave you moving.
      const other = AGAINST.get(code);
      if (engine.holding(other)) engine.hold(other, 1);
      if (WALK.has(code)) engine.hold(code, engine.holding(code) ? 9 : 19);
      else {
        for (const w of WALK) if (engine.holding(w) && w !== other) engine.hold(w, 26);
        engine.hold(code, code === KEY.left || code === KEY.right ? 4 : code === KEY.fire ? 6 : 3);
      }
    }

    for (;;) {
      arrange();
      // Time moves in whole tics. A caller who was away for a while does not get them all at once.
      let now = clock();
      if (now - due > 250) due = now;
      let fresh = false;
      while (now >= due) {
        due += 1000 / TICS;
        if (!queue.length) {
          if (!help || !state.playing) {
            if (cruise && state.playing && !state.menu && !engine.holding(KEY.up)) engine.hold(KEY.up, TICS);
            if (keyboard?.mouse.used && state.playing && !state.menu) { engine.mouse(keyboard.mouse.buttons, Math.round(keyboard.mouse.dx)); keyboard.mouse.dx = 0; }
            queue = engine.tick();
            if (engine.over) return { reason: engine.over === 'quit' ? 'quit' : 'error', error: engine.over === 'quit' ? null : engine.over };
            const next = engine.state;
            if (next.menu !== state.menu || next.playing !== state.playing) { for (const [n, codes] of down) for (const c of codes) engine.release(c); down.clear(); engine.letGo(); }
            if (!next.playing) cruise = false;
            state = next;
          } else fresh = true;
        }
        if (queue.length) { frame = queue.shift(); fresh = true; }
      }
      const fps = link?.maxFPS ?? ui.capabilities?.maxFPS ?? TICS;
      if (fresh && frame && (fps >= TICS || now - lastPaint >= 1000 / fps - 1) && ready()) {
        paint();
        lastPaint = now;
      }
      stats?.({ painted, skipped, quality, state, blocks });

      now = clock();
      const event = await ui.key(Math.max(1, Math.ceil(due - now)));
      if (keyboard) for (const k of keyboard.take()) if (key(k.name, k.down) === 'left') return { reason: 'left' };
      if (!event) continue;
      if (event.name === 'resize') { surface.reset(); continue; }
      if (event.name === 'unknown') { if (event.seq === '\x1b[0n') { answered = true; waiting = Math.max(0, waiting - 1); } continue; }
      if (key(event.name === 'char' ? event.ch : event.name, undefined, event.ctrl) === 'left') return { reason: 'left' };
    }
  };
}
