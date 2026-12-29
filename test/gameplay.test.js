import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Screen } from '@lowtolerance/taf/term/screen';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { TerminalSession } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { KEY, LEVEL, W, H, TEXT, TITLE, FINALE } from '../src/engine.js';
import { createPlayer, playDirect } from '../src/player.js';
import { playView } from '../src/view.js';
import { Keyboard } from '../src/keyboard.js';
import { Raster } from '../src/pixels.js';
import { play } from '../src/host.js';
import { terminalDisplay } from '../src/display.js';

function fixture() {
  const state = { screen: LEVEL, menu: false, playing: true, episode: 1, level: 1,
    health: 100, armor: 0, weapon: 1, ammo: 50, seconds: 0 };
  const raw = new Uint8Array(1024);
  raw.set([0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0, 0, 128, 128, 128, 0]);
  const frame = { pixels: new Uint8Array(W * H), palette: { raw }, lines: [] };
  const held = new Set(), snapshots = [];
  return {
    state, frame, snapshots, held,
    display(text, size) { this.size = size; },
    tick() { snapshots.push([...held]); return [frame]; },
    hold(code) { held.add(code); }, holding(code) { return held.has(code); },
    press(code) { held.add(code); }, release(code) { held.delete(code); }, letGo() {},
  };
}

test('RGB565 follows palette replacement, brightness and mutable indices without reallocating', () => {
  const r = new Raster(), frame = fixture().frame;
  frame.pixels.set([0, 1, 2, 3]);
  const a = r.convert(frame, 4, 1);
  assert.deepEqual([...a.pixels], [0xf800, 0x07e0, 0x001f, 0x8410]);
  frame.pixels[0] = 1;
  assert.equal(a, r.convert(frame, 4, 1, 2));
  assert.equal(a.pixels[0], 0x07e0);
  assert.ok(a.pixels[3] > 0x8410);
  frame.palette = { raw: new Uint8Array(1024) };
  assert.deepEqual([...r.convert(frame, 4, 1, 2).pixels], [0, 0, 0, 0]);
});

test('short taps survive a tick, aliases overlap, and cancel releases pending presses', () => {
  const engine = fixture(), p = createPlayer({ services: {} }, engine);
  p.key('f', true); p.key('f', false); p.step(); p.step();
  assert.ok(engine.snapshots[0].includes(KEY.fire));
  assert.ok(!engine.snapshots[1].includes(KEY.fire));
  p.key('W', true); p.key('up', true); p.step(); p.key('w', false);
  assert.ok(engine.held.has(KEY.up));
  p.key('up', false);
  assert.ok(!engine.held.has(KEY.up));
  p.key('ctrl', true); p.key('ctrl', false); p.resize();
  assert.ok(!engine.held.has(KEY.fire));
  p.key('r', true); p.cancel(); p.step();
  assert.ok(!engine.held.has(KEY.up));
});

test('direct clocks respect fractional ceilings and a long stall drops stale work', async () => {
  for (const maxFPS of [1, 4, 20, 30, 35, 60]) {
    let now = 0, info;
    const engine = fixture(), keyboard = new Keyboard();
    const ui = { cols: 80, rows: 25, services: { link: { maxFPS }, keyboard,
      display: { enabled: true, present: () => true }, stats: s => { info = s; } },
      async key(ms) {
        if (now >= 3000) { keyboard.event('x', true, false, true); return; }
        if (now >= 1000) {
          assert.equal(info.ticks, 36);
          assert.equal(info.painted, 1 + Math.min(maxFPS, 35));
          now += 2000;
        } else now += ms;
      } };
    const end = await playDirect(ui, createPlayer(ui, engine), () => now);
    assert.equal(end.reason, 'left');
    assert.equal(info.ticks, 37);
    assert.equal(info.dropped, 69);
  }
});

function pixelPlayer() {
  const e = fixture(), screen = new Screen(80, 25);
  let image;
  const display = { enabled: true, present(f) {
    assert.equal(f.width, 320);
    assert.equal(f.height, 200);
    image = f;
    return true;
  } };
  const ui = { cols: 80, rows: 25, services: { display } };
  const p = createPlayer(ui, e, 'doom');
  p.step();
  function capture(overlay = true) {
    assert.ok(p.present());
    assert.equal(!!image.overlay, overlay);
    return image.pixels.slice();
  }
  return { p, e, display, screen, ui, capture };
}

test('help and pause are stable overlays, restoring the unmodified picture when dismissed', () => {
  const { p, e, capture, ui, screen } = pixelPlayer();
  const clean = capture(false);
  assert.equal(e.size, 10);
  e.state.paused = true;
  const paused = capture();
  assert.notDeepEqual(paused, clean);
  e.state.paused = false;
  p.key('f1'); p.step();
  const help = capture();
  assert.notDeepEqual(help, paused);
  p.key('right'); assert.ok(p.info().help);
  assert.deepEqual(capture(), help);
  p.key('escape'); assert.deepEqual(capture(false), clean);
  assert.ok(e.frame.pixels.every(v => v === 0));

  ui.services.colors = 16;
  const classic = createPlayer(ui, fixture());
  classic.step(); classic.key('f1');
  assert.ok(!classic.present());
  classic.draw(screen);
  assert.match(screen.ch.join(''), /KEYS/);
});

test('the graphical HUD reflects health, ammo, keys and H cycles without a mode switch', () => {
  const { p, e, capture, screen } = pixelPlayer();
  const clean = capture(false);
  p.key('h'); p.step(); assert.equal(e.size, 11);
  const hud = capture();
  assert.deepEqual(hud.slice(0, 177 * W), clean.slice(0, 177 * W));
  e.state.health = 20;
  const hurt = capture();
  assert.notDeepEqual(hud.slice(192 * W, 192 * W + 64), hurt.slice(192 * W, 192 * W + 64));
  e.state.ammo = 0; e.state.keys = 1 | 16 | 4;
  const low = capture();
  assert.notDeepEqual(low.slice(191 * W + 138, 198 * W), hurt.slice(191 * W + 138, 198 * W));
  assert.notEqual(low[183 * W + 227], hurt[183 * W + 227]);
  p.draw(screen);
  assert.match(screen.ch.slice(-80).join(''), /Health.*20%.*Pistol 0.*BYR.*E1M1/);
  p.key('h'); p.step(); assert.deepEqual(capture(false), clean);
  p.key('h'); p.step(); assert.equal(e.size, 10);
});

test('menu selection, option meters, prompt lines and typed slots survive pixel composition', () => {
  const { p, e, capture } = pixelPlayer(), lines = e.frame.lines;
  e.state.menu = true;
  lines.push({ kind: TEXT.label, text: 'M_OPTTTL', y: 15 }, { kind: TEXT.label, text: 'M_MESSG', y: 48 },
    { kind: TEXT.label, text: 'M_MSGON', y: 48 }, { kind: TEXT.label, text: 'M_SFXVOL', y: 64 },
    { kind: TEXT.thermo, text: '', a: 16, b: 0, y: 80 }, { kind: TEXT.cursor, y: 48 });
  const first = capture();
  lines.at(-1).y = 64;
  const next = capture();
  assert.notDeepEqual(first, next);
  lines.at(-2).b = 15;
  assert.notDeepEqual(next, capture());
  lines.splice(0, lines.length, { kind: TEXT.text, text: 'Continue?', y: 98 }, { kind: TEXT.text, text: 'Y/N', y: 99 });
  const prompt = capture();
  lines.pop();
  assert.notDeepEqual(prompt, capture());
  e.state.typing = true;
  lines.splice(0, lines.length, { kind: TEXT.field, y: 50 }, { kind: TEXT.text, text: 'My save', y: 50 }, { kind: TEXT.cursor, y: 50 });
  const typing = capture();
  lines[1].text += '_';
  assert.notDeepEqual(typing, capture());
  assert.doesNotMatch(p.info().menu, /My save/);
});

test('map and notices are legible in pixels, with intact text fallback for unsupported content', () => {
  const { p, e, capture, screen } = pixelPlayer();
  const clean = capture(false);
  e.state.map = true;
  e.frame.lines.push({ kind: TEXT.hud, text: 'E1M1', y: 166 });
  const map = capture();
  assert.notDeepEqual(map.slice(-32 * W), clean.slice(-32 * W));
  e.frame.lines.push({ kind: TEXT.hud, text: 'Grid on', y: 0 });
  const message = capture();
  assert.notDeepEqual(map.slice(0, 17 * W), message.slice(0, 17 * W));
  e.frame.lines[1].text = 'Café';
  assert.ok(!p.present());
  p.draw(screen);
  assert.match(screen.ch.join(''), /Café/);
  e.frame.lines[1].text = 'A'.repeat(58);
  assert.ok(!p.present());
  e.frame.lines.length = 0;
  Object.assign(e.state, { map: false, playing: false, screen: TITLE });
  assert.notDeepEqual(clean, capture());
  e.state.screen = FINALE;
  e.frame.lines.push({ kind: TEXT.story, text: 'A story', a: 1 });
  assert.ok(!p.present());
});

test('the automap keeps engine positions, distinguishing walls, a panned player and unknown markers', () => {
  const { p, e, capture, display, screen } = pixelPlayer();
  e.state.map = true;
  e.frame.lines.push({ kind: TEXT.hud, text: 'E1M1', y: 166 });
  // An entirely black palette still gives sharply separated map features.
  const i = 24 * W + 42;
  e.frame.palette.raw.fill(0);
  e.frame.pixels[i] = 209;
  e.frame.pixels[i + 1] = 176;
  e.frame.pixels[i + 2] = 64;
  e.frame.pixels[i + 3] = 47;
  e.frame.pixels[i + 8 * W + 6] = 176;
  const map = capture();
  assert.equal(new Set(map.slice(i - 1, i + 4)).size, 5);
  assert.equal(map[i + 3], 0);
  assert.equal(map[i - 8 * W - 8], map[i]);
  assert.equal(map[i + 8 * W + 6], map[i + 1]);
  assert.equal(map[84 * W + 160], map[i - 1]);
  assert.equal(e.frame.pixels[i - 8 * W - 8], 0);
  display.present = () => false;
  assert.equal(p.present(), false);
  p.draw(screen);
  assert.match(screen.ch.join(''), /E1M1/);
});

test('granted protocols send graphical help, clearing on resize, revocation and exit', async () => {
  for (const protocol of ['kitty', 'sixel']) {
    const t = new MemoryTransport();
    Object.assign(t.caps, protocol === 'kitty' ? { kittyGraphics: true } : { sixel: true, cellWidth: 8, cellHeight: 16 });
    const image = protocol === 'kitty' ? '\x1b_Ga=T' : '\x1bP';
    const clear = protocol === 'kitty' ? '\x1b_Ga=d' : '\x1b[2J';
    const take = () => Buffer.concat(t.take()).toString();
    let report;
    try {
      await play(t, async ui => {
        const p = createPlayer(ui, fixture());
        p.step();
        assert.ok(p.present()); assert.ok(take().includes(image));
        assert.ok(p.present()); assert.equal(take(), '');
        p.key('f1'); assert.ok(p.present());
        const menu = take();
        assert.ok(menu.includes(image) && !menu.includes('KEYS'));
        p.key('escape'); assert.ok(p.present()); assert.ok(take().includes(image));
        t.resize(81, 26); assert.ok(take().includes(clear));
        assert.ok(p.present()); assert.ok(take().includes(image));
        const cap = protocol === 'kitty' ? 'kittyGraphics' : 'sixel';
        t.caps[cap] = false; assert.ok(!p.present());
        ui.flush(); assert.ok(take().includes(clear));
        t.caps[cap] = true; ui.services.display.invalidate(); assert.ok(p.present()); take();
      }, { graphics: 'auto', onClientReport: r => { report = r; } });
      assert.ok(take().includes(clear));
      assert.equal(report.gameGraphics.lastProtocol, protocol);
      assert.equal(report.gameGraphics.reused, 1);
      assert.equal(report.terminal.counters.bitmapFrames, 5);
    } finally { t.close(); }
  }
});

test('missing protocol, missing Sixel geometry and low byte budget fall back to cells', async () => {
  for (const caps of [{}, { sixel: true }, { kittyGraphics: true }]) {
    const t = new MemoryTransport();
    Object.assign(t.caps, caps);
    try {
      await play(t, async ui => {
        const p = createPlayer(ui, fixture()); p.step();
        assert.ok(!p.present()); p.draw(ui.screen); ui.flush();
        assert.ok(t.take().length);
      }, { graphics: 'auto', linkBytesPerSecond: 64 });
    } finally { t.close(); }
  }
});

test('embedded TAF view uses action revisions and clears holds on focus loss', { timeout: 3000 }, async () => {
  const t = new MemoryTransport({ cells: true, capacity: 128 });
  const session = new TerminalSession(t, { keyPhases: true });
  const e = fixture();
  e.cancelKeys = () => e.held.clear();
  const done = runApp(session, ui => playView(ui, createPlayer(ui, e)));
  async function waitFor(predicate) {
    for (let i = 0; i < 100 && !predicate(); i++) await Promise.race([sleep(10), done]);
    assert.ok(predicate());
  }
  try {
    const actionRevision = t.take()[0]?.actionRevision;
    assert.ok(actionRevision);
    t.send({ name: 'char', ch: 'w', phase: 'press', actionRevision });
    await waitFor(() => e.snapshots.some(s => s.includes(KEY.up)));
    t.send({ name: 'cancel', phase: 'cancel', actionRevision });
    t.send({ name: 'escape' });
    await waitFor(() => e.snapshots.some(keys => keys.includes(KEY.escape) && !keys.includes(KEY.up)));
    t.send({ name: 'char', ch: 'a', phase: 'press', actionRevision });
    await waitFor(() => e.held.has(KEY.strafeLeft));
    t.send({ name: 'cancel', phase: 'cancel', actionRevision });
    await waitFor(() => !e.held.has(KEY.strafeLeft));
    t.resize(44, 16);
    t.send({ name: 'f12' });
    assert.deepEqual(await done, { reason: 'left' });
  } finally { t.close(); await done.catch(() => {}); }
});

test('loss of focus discards pending commands but keeps later input from the same packet', () => {
  const k = new Keyboard();
  k.event('r', true); k.event('r', false); k.blur();
  k.event('e', true);
  assert.deepEqual(k.take(true), [{ name: 'e', down: true }]);
  k.reset();
  assert.deepEqual(k.take(), [{ name: 'e', down: false }]);
});

test('reduced motion skips the remaining frames of a wipe without skipping engine tics', () => {
  const e = fixture(), ui = { services: { link: { reducedMotion: true } } };
  let calls = 0;
  e.tick = () => { calls++; return [e.frame, e.frame, e.frame]; };
  const p = createPlayer(ui, e);
  p.step(); p.step();
  assert.equal(calls, 2);
  ui.services.link.reducedMotion = false;
  p.step(); p.step(); p.step();
  assert.equal(calls, 3);
});

test('rejected images back off per caller, then retry on timeout or a geometry change', () => {
  const t = new MemoryTransport();
  t.caps.kittyGraphics = true;
  const session = new TerminalSession(t, { linkBytesPerSecond: 64 });
  let now = 0;
  const video = terminalDisplay(session, t, 'auto', () => now);
  const frame = new Raster().convert(fixture().frame, W, H);
  try {
    for (let i = 0; i < 20; i++) {
      frame.pixels[0] = i;
      assert.equal(video.display.present(frame), false);
      video.display.invalidate();
      now += 50;
    }
    assert.equal(video.report().fallback, 1);
    assert.equal(video.report().deferred, 19);
    now = 2000;
    assert.equal(video.display.present(frame), false);
    assert.equal(video.report().fallback, 2);
    t.resize(100, 30);
    assert.equal(video.display.present(frame), false);
    assert.equal(video.report().fallback, 3);
    assert.equal(t.take().length, 0);
  } finally { video.close(); session.close(); }
});

test('an open help panel follows live color changes and retires a revoked image', async () => {
  const t = new MemoryTransport();
  t.caps.kittyGraphics = true;
  try {
    await play(t, async ui => {
      const p = createPlayer(ui, fixture());
      p.step();
      p.key('f1');
      assert.ok(p.present());
      t.take();
      t.caps.color = 16;
      assert.equal(p.present(), false);
      p.draw(ui.screen);
      const high = () => Math.max(...ui.screen.fg, ...ui.screen.bg);
      assert.ok(high() < 16);
      ui.flush();
      assert.ok(Buffer.concat(t.take()).toString().includes('\x1b_Ga=d'));
      t.caps.kittyGraphics = false;
      t.caps.color = 256;
      p.draw(ui.screen);
      // The shadow is blended in RGB. Check the actual encoded stream too.
      assert.ok(ui.screen.fg.includes(221));
      ui.flush();
      const wire = Buffer.concat(t.take()).toString();
      assert.match(wire, /[34]8;5;/);
      assert.doesNotMatch(wire, /[34]8;2;/);
      t.caps.color = 'truecolor';
      p.draw(ui.screen);
      assert.ok(high() > 255);
      assert.ok(p.info().help);
      assert.equal(p.info().ticks, 1);
    }, { graphics: 'auto' });
  } finally { t.close(); }
});

test('byte pressure throttles pictures, preserves short presses and leaves the 35 Hz clock alone', async () => {
  let now = 0, info;
  const engine = fixture(), keyboard = new Keyboard();
  const link = { bytes: 0, bytesPerSecond: 1000 };
  const ui = { cols: 80, rows: 25, services: { link, keyboard,
    display: { enabled: true, present() { link.bytes += 500; return true; } }, stats: s => { info = s; } },
    async key(ms) {
      if (!now) {
        keyboard.event('f', true);
        keyboard.event('f', false);
      }
      if (now >= 1000) { keyboard.event('x', true, false, true); return; }
      now += ms;
    } };
  const end = await playDirect(ui, createPlayer(ui, engine), () => now);
  assert.equal(end.reason, 'left');
  assert.equal(info.ticks, 36);
  assert.equal(info.quality, 1);
  assert.equal(info.painted, 2);
  assert.ok(info.skipped > 30);
  assert.ok(engine.snapshots[1].includes(KEY.fire));
  assert.ok(!engine.snapshots[2].includes(KEY.fire));
});
