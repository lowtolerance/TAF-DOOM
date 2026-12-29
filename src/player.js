// The TAF application: one caller playing one Doom.
import { Doom, KEY, LEVEL, TICS, W, H } from './engine.js';
import { BLOCKS, PixelSurface, QUALITY, Raster } from './pixels.js';
import { paintOverlay } from './overlay.js';
import { inks, menuDescription, overlay, panel, statusRow } from './text.js';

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
  { text: 'Pause', value: 'P' }, { text: 'Save, load', value: 'F2, F3' }, { text: 'Brightness', value: 'G' }, { text: 'Status bar', value: 'H' }, { text: 'Block size', value: 'Ctrl+B' }, { text: 'Leave', value: 'Ctrl+X' },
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
export function createDoom({ module, wad, name, game = 'freedoom', storage, args, clock }) {
  return async function doom(ui) {
    const { sound } = ui.services;
    const engine = new Doom({ module, wad, name, args, sound, storage: typeof storage === 'function' ? storage(ui) : storage });
    const player = createPlayer(ui, engine, game);
    // Studio and ordinary embedded apps use TAF's simulation clock and actions.
    // Transport hosts supply their own input, flow control or suspendable clock.
    if (!clock && !ui.services.link && !ui.services.keyboard && !ui.services.display) {
      const { playView } = await import('./view.js');
      return playView(ui, player);
    }
    return playDirect(ui, player, clock);
  };
}

export function createPlayer(ui, engine, game) {
  const { keyboard, display, link, colors } = ui.services;
  const classic = colors === 16 || ui.capabilities?.encoding === 'cp437' || ui.capabilities?.color === 16;
  const ink = inks(classic, ui.capabilities), surface = new PixelSurface();
  let blocks = BLOCKS.includes(ui.services.blocks) ? ui.services.blocks : 'quadrant';
  let gamma = classic ? 1.5 : 1.3, bar = 'auto', help = false, page = 0, cruise = false;
  let presses = 0;
  let state = engine.state, shown, queue = [], frame, raster, ticks = 0;
  const down = new Map(), pending = new Set();
  // A blocked write must not cause the engine to rebuild its viewport.
  const pixels = () => !classic && display?.enabled;
  const classicBar = () => bar === 'doom' || bar === 'auto' && (pixels() || ui.cols >= 132 && ui.rows >= 40);

  function draw(s, quality = 1) {
    // When an overlay or a packet budget forces text, keep health legible
    // even if the underlying pixel frame includes its own status bar.
    const small = ui.cols < 132 || ui.rows < 40;
    const row = state.screen === LEVEL && (bar === 'row' || bar === 'auto' && small) && ui.rows > 1 ? 1 : 0;
    const at = { ...fit(ui.cols, ui.rows - row), row };
    s.clear({ bg: classic ? 0 : ink.dark });
    if (!frame) return;
    surface.draw(s, { ...frame, width: W, height: row && (state.map || shown === 10) ? H - 32 : H }, at, { blocks, classic, indexed: ui.capabilities?.color === 256, quality, gamma });
    if (row) statusRow(s, ui.rows - 1, state, ink, cruise ? 'running' : state.demo ? 'demo: press Esc' : '');
    overlay(s, frame, state, ink, { classic, game, area: at, small: at.w < 132, help });
    if (help) panel(s, HELP, ink, { classic, wide: 38, foot: 'Esc to close', page });
    s.hideCursor();
  }

  function present() {
    if (!pixels() || !frame) return false;
    raster ??= new Raster();
    const image = raster.convert(frame, W, H, gamma);
    if (state.playing && state.screen === LEVEL && !help && !state.menu && !state.map &&
        !state.paused && bar !== 'row' && !frame.lines.length) return display.present(image);
    // Compose before handing off the exclusive bitmap. Never send partial
    // overlays or let text from an unsupported prompt disappear.
    if (!paintOverlay(image, frame, state, { game, help: help && HELP, bar, cruise })) return false;
    return display.present({ ...image, overlay: true });
  }

  function cancel() {
    for (const code of new Set([...down.values(), ...pending])) engine.release(code);
    down.clear();
    pending.clear();
    engine.letGo();
    engine.cancelKeys?.();
    cruise = false;
    if (keyboard?.mouse?.used) {
      keyboard.mouse.buttons = keyboard.mouse.dx = 0;
      engine.mouse(0, 0);
    }
  }

  /** Returns 'left' to stop. down is undefined when a terminal reports only presses. */
  function key(name, isDown, ctrl = false) {
    if (typeof name !== 'string' || !name) return;
    if (name.length === 1) name = name.toLowerCase();
    const press = isDown !== false;
    if (press) {
      if (name === 'f12' || ctrl && name === 'x') return 'left';
      if (ctrl && name === 'b') { blocks = BLOCKS[(BLOCKS.indexOf(blocks) + 1) % BLOCKS.length]; return; }
      if (help) {
        if (name === 'down' || name === 'right') page++;
        else if (name === 'up' || name === 'left') page--;
        else help = false;
        return;
      }
      if (name === 'f1') { cancel(); help = true; page = 0; return; }
    }
    const menu = state.menu || !state.playing;
    if (!press) {
      const code = down.get(name);
      if (!down.delete(name) || [...down.values()].includes(code)) return;
      // A sub-tic tap must survive through at least one simulation step.
      if (!pending.has(code)) engine.release(code);
      return;
    }
    if (down.has(name)) return;
    // The C platform has a 64-event ring. During a wipe several display
    // steps may pass without an engine tick. Never bank unbounded input.
    if (++presses > 12) {
      if (presses === 13) cancel();
      return;
    }
    if (menu) {
      const code = Object.hasOwn(MENU, name) ? MENU[name] : (name.length === 1 ? name.toLowerCase().charCodeAt(0) : 0);
      if (code) engine.hold(!state.menu && name === 'enter' ? KEY.escape : code, 2);
      return;
    }
    if (name === 'h') { bar = { auto: classicBar() ? 'row' : 'doom', doom: 'row', row: 'off', off: 'auto' }[bar]; }
    if (name === 'g' && !state.map) gamma = gamma >= 1.9 ? 1 : gamma + 0.3;
    if (name === 'r') { cruise = !cruise; if (!cruise) engine.release(KEY.up); }
    const code = Object.hasOwn(PLAY, name) ? PLAY[name] : undefined, typed = name.length === 1 && name !== ' ' ? name.charCodeAt(0) : 0;
    if (typed && typed !== code) engine.hold(typed, 2);
    if (!code) return;
    if (cruise && (code === KEY.up || code === KEY.down)) { cruise = false; engine.release(KEY.up); }
    if (isDown) {
      if (!pending.has(code) && ![...down.values()].includes(code)) {
        engine.press(code);
        pending.add(code);
      }
      down.set(name, code);
      return;
    }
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

  function step() {
    if (help && state.playing) return;
    const want = classicBar() ? 10 : 11;
    if (shown !== want) { shown = want; engine.display(true, want); }
    if (!queue.length) {
      if (cruise && state.playing && !state.menu && !engine.holding(KEY.up)) engine.hold(KEY.up, TICS);
      const mouse = keyboard?.mouse;
      if (mouse?.used && state.playing && !state.menu) {
        engine.mouse(mouse.buttons, Math.round(mouse.dx));
        mouse.dx = 0;
      }
      presses = 0;
      queue = engine.tick();
      ticks++;
      if (engine.over) return { reason: engine.over === 'quit' ? 'quit' : 'error', error: engine.over === 'quit' ? null : engine.over };
      for (const code of pending) if (![...down.values()].includes(code)) engine.release(code);
      pending.clear();
      const next = engine.state;
      if (next.menu !== state.menu || next.playing !== state.playing || next.paused !== state.paused) cancel();
      state = next;
    }
    if (queue.length) {
      // Skip cosmetic wipe frames only. Level time still moves in engine tics.
      if (link?.reducedMotion ?? ui.reducedMotion) { frame = queue.at(-1); queue = []; }
      else frame = queue.shift();
    }
  }

  return {
    step, draw, present, key, cancel,
    resize() { surface.reset(); cancel(); },
    get ready() { return !!frame; },
    info: () => ({ state, blocks, ticks, help, menu: state.menu ? menuDescription(frame?.lines, game) : undefined }),
  };
}

// The door may suspend time while a sysop interrupts. The browser also owns
// its cell renderer. Both need the same 35 Hz steps regardless of output FPS.
export async function playDirect(ui, player, clock = () => performance.now()) {
  const { keyboard, link, stats, display } = ui.services;
  let generation = keyboard?.generation, quality = 1, calm = 0, waiting = 0, sent = 0;
  let heard = 0, answered = false, painted = 0, skipped = 0, dropped = 0;
  let due = clock(), credit = TICS, mode = 'text';

  function ready(now) {
    if (link?.heard > heard) {
      answered = true;
      waiting = Math.max(0, waiting - (link.heard - heard));
      heard = link.heard;
    }
    if (answered && waiting > 0 && now - sent > 2000) waiting = 0;
    if (link?.busy || answered && waiting > 3) {
      skipped++;
      calm = 0;
      if (skipped % 3 === 0) quality = Math.min(QUALITY.length - 1, quality + 1);
      return false;
    }
    if (++calm > TICS * 4) { calm = 0; quality = Math.max(1, quality - 1); }
    return true;
  }

  for (;;) {
    if (keyboard) {
      const events = keyboard.take(true);
      if (generation !== keyboard.generation) { player.cancel(); generation = keyboard.generation; }
      for (const k of events) if (player.key(k.name, k.down, k.ctrl) === 'left') return { reason: 'left' };
    }
    const now = clock();
    if (now >= due) {
      const count = 1 + Math.floor((now - due) * TICS / 1000);
      due += count * 1000 / TICS;
      // Do not replay a long backlog after a host stall or a hidden tab.
      const steps = count > 8 ? 1 : count;
      dropped += count - steps;
      for (let i = 0; i < steps; i++) {
        const end = player.step();
        if (end) return end;
      }
      const caps = ui.capabilities;
      const fps = Math.min(TICS, link?.maxFPS ?? caps?.maxFPS ?? TICS);
      // Carry the fractional deadline instead of rounding 20 FPS down to 17.5.
      if (painted) credit += fps * steps;
      if (fps > 0 && credit >= TICS && player.ready && ready(now)) {
        credit %= TICS;
        if (player.present()) mode = 'pixels';
        else {
          mode = 'text';
          display?.invalidate?.();
          player.draw(ui.screen, Math.max(quality, caps?.linkQuality === 'strained' ? 2 : caps?.linkQuality === 'slow' ? 3 : 1));
          ui.flush();
        }
        painted++;
        if (link?.probe && waiting < 8) { waiting++; sent = clock(); link.probe(); }
      }
      stats?.({ painted, skipped, dropped, quality, mode, ...player.info() });
    }
    const event = await ui.key(link?.paused ? 29 : Math.max(1, Math.ceil(due - clock())));
    if (!event) continue;
    if (event.name === 'resize') { player.resize(); continue; }
    if (event.name === 'unknown') {
      if (event.seq === '\x1b[0n') { answered = true; waiting = Math.max(0, waiting - 1); }
      continue;
    }
    if (player.key(event.name === 'char' ? event.ch : event.name, undefined, event.ctrl) === 'left') return { reason: 'left' };
  }
}
