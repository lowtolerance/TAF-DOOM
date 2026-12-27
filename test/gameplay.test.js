import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Screen } from '@lowtolerance/taf/term/screen';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { TerminalSession } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { KEY, LEVEL, W, H } from '../src/engine.js';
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

test('exclusive gameplay yields to help, automap, HUD messages, pause and user-selected row', () => {
  const e = fixture(), display = { enabled: true, present: f => f.width === W && f.height === H };
  const ui = { cols: 80, rows: 25, services: { display } };
  const p = createPlayer(ui, e);
  p.step();
  assert.equal(e.size, 10);
  assert.ok(p.present());
  for (const flag of ['menu', 'map', 'paused']) {
    e.state[flag] = true; assert.ok(!p.present()); e.state[flag] = false;
  }
  e.frame.lines.push({ text: 'Message' }); assert.ok(!p.present()); e.frame.lines.pop();
  p.key('f1'); p.step(); assert.ok(!p.present());
  p.key('right'); assert.ok(p.info().help);
  p.key('escape'); assert.ok(p.present());
  p.key('h'); p.step(); assert.equal(e.size, 11); assert.ok(!p.present());
  const screen = new Screen(80, 25);
  p.draw(screen);
  assert.match(screen.ch.slice(-80).join(''), /Health.*100%.*E1M1/);
  ui.services.colors = 16;
  const classic = createPlayer(ui, fixture());
  classic.step();
  assert.ok(!classic.present());
});

test('only a granted protocol can present, with cleanup on menu, resize, revocation and exit', async () => {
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
        p.key('f1'); assert.ok(!p.present());
        ui.services.display.invalidate(); p.draw(ui.screen); ui.flush();
        const menu = take();
        assert.ok(menu.includes(clear) && menu.includes('KEYS'));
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
      assert.equal(report.terminal.counters.bitmapFrames, 4);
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
