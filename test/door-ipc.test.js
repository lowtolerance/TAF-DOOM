import test from 'node:test';
import assert from 'node:assert/strict';
import { createDoorServer } from '../src/door.js';

// Run the real IPC handler, TAF transport and session against a controllable
// cell app, with no game data, child process, sleeps or physical terminal.
function server() {
  let time = 0;
  const apps = [], sent = [];
  const receive = createDoorServer({
    now: () => time,
    send: m => sent.push(m),
    createApp: ({ clock }) => async ui => {
      const keys = [];
      apps.push({ clock, ui, keys, ...ui.services });
      for (;;) {
        const key = await ui.key();
        if (key.name === 'f12') return { reason: 'left' };
        keys.push(key);
      }
    },
  });
  function open(id, options) {
    const done = receive({ t: 'open', id, cols: 80, rows: 25, ...options });
    const send = (t, data) => receive({ t, id, ...data });
    return { ...apps.at(-1), send, done, close() { send('close'); return done; } };
  }
  return { open, receive, sent, advance(ms) { time += ms; } };
}

test('Nightline display limits and live updates are independent of legacy callers', async () => {
  const { open, sent } = server();
  const a = open(1, { maxFPS: 30, display: { encoding: 'cp437', color: 16, maxFPS: 5, reducedMotion: true } });
  const b = open('legacy');
  const c = open(3, { display: { encoding: 'utf8', color: 256, maxFPS: 12 } });
  assert.equal(a.colors, 16);
  assert.equal(a.ui.capabilities.encoding, 'cp437');
  assert.equal(a.ui.reducedMotion, true);
  assert.equal(a.link.maxFPS, 5);
  assert.equal(b.link.maxFPS, 35);
  assert.equal(b.colors, undefined);
  assert.equal(c.ui.capabilities.color, 256);
  assert.equal(c.link.maxFPS, 12);
  c.send('link', { maxFPS: 3 });
  for (const maxFPS of [0, 61, 2.4, '4', NaN]) c.send('link', { maxFPS });
  assert.equal(c.link.maxFPS, 3);
  a.send('resize', { cols: 100, rows: 30, display: { maxFPS: 4 } });
  assert.equal(a.link.maxFPS, 4);
  assert.equal(a.link.reducedMotion, false);
  assert.equal(a.ui.cols, 100);
  assert.equal(b.ui.cols, 80);
  assert.equal(b.link.maxFPS, 35);
  await Promise.all([a.close(), b.close(), c.close()]);
  assert.equal(sent.filter(m => m.reason === 'closed').length, 3);
});

test('one outstanding grid per caller, exact pause accounting and no stale gameplay on resume', async () => {
  const { open, sent, advance } = server();
  const a = open(1), b = open(2);
  a.ui.screen.put(0, 0, 'A');
  a.ui.flush();
  a.ui.flush();
  b.ui.flush();
  assert.deepEqual(sent.map(m => m.id), [1, 2]);
  assert.equal(sent[0].ch[0], 65);
  assert.ok(sent[0].ch instanceof Uint32Array);
  b.send('shown');
  b.send('shown');
  a.send('press', { name: 'w', down: true });
  a.send('press', { name: 'w', down: true, repeat: true });
  assert.deepEqual(a.keyboard.take(), [{ name: 'w', down: true }]);
  advance(600);
  assert.equal(a.clock(), 600);
  advance(10000);
  a.send('press', { name: 'f', down: true });
  a.send('key', { key: { name: 'enter' } });
  assert.equal(a.clock(), 700);
  assert.equal(a.link.paused, true);
  assert.equal(b.link.paused, false);
  assert.deepEqual(a.keyboard.take(), [{ name: 'w', down: false }]);
  assert.equal(b.clock(), 10600);
  assert.equal(b.keyboard.generation, 0);
  a.send('shown');
  advance(50);
  assert.equal(a.clock(), 750);
  assert.equal(a.link.paused, false);
  a.ui.flush();
  advance(3000);
  a.send('shown'); // no intervening tick
  assert.equal(a.clock(), 1450);
  assert.equal(a.link.busy, false);
  a.send('press', { name: 'd', down: true });
  assert.deepEqual(a.keyboard.take(), [{ name: 'd', down: true }]);
  a.send('cancel');
  assert.deepEqual(a.keyboard.take(), [{ name: 'd', down: false }]);
  a.ui.flush();
  advance(800);
  a.send('key', { key: { name: 'f12' } });
  await a.done;
  assert.deepEqual(a.keys, []);
  assert.equal(sent.at(-1).reason, 'left');
  await b.close();
});

test('a failed open or hangup only ends its caller and an id can be reused', async () => {
  const { open, receive, sent } = server();
  const other = open(2);
  receive(null);
  await receive({ t: 'open', id: 1, cols: 0, rows: 25 });
  assert.equal(sent.at(-1).reason, 'error');
  const a = open(1, { colors: 16 });
  assert.equal(a.colors, 16);
  await receive({ t: 'open', id: 1 });
  a.ui.flush();
  a.send('close');
  a.send('close');
  await a.done;
  a.send('shown');
  assert.equal(a.ui.signal.aborted, true);
  assert.equal(other.ui.signal.aborted, false);
  const replacement = open(1);
  assert.equal(replacement.link.busy, false);
  assert.equal(replacement.colors, undefined);
  await replacement.close();
  await other.close();
  assert.deepEqual(sent.filter(m => m.t === 'end').map(m => m.reason), ['error', 'closed', 'closed', 'closed']);
});

test('only a board that grants RGB565 for a compatible caller can switch formats', async () => {
  const { open, sent, advance } = server();
  const allowed = { encoding: 'utf8', color: 'truecolor' };
  const a = open('pixels', { display: allowed, rgb565: true });
  const b = open('legacy', { display: allowed });
  const c = open('ansi', { display: { encoding: 'cp437', color: 16 }, rgb565: true });
  const d = open('invalid', { rgb565: 1, display: allowed });
  const e = open('unknown', { rgb565: true });
  for (const client of [b, c, d, e]) {
    client.send('rgb565');
    assert.equal(client.display, undefined);
  }
  const raster = { pixels: new Uint16Array(64000).fill(0xf800), width: 320, height: 200 };
  const submit = () => a.display.present(raster);
  assert.equal(a.display.present({ ...raster, pixels: new Uint8Array(64000) }), false);
  assert.equal(a.display.present({ ...raster, width: 0 }), false);
  assert.ok(submit());
  raster.pixels[0] = 0;
  assert.equal(sent[0].pixels[0], 0xf800);
  assert.equal(sent[0].t, 'rgb565');
  assert.equal(sent[0].id, 'pixels');
  advance(900);
  assert.equal(a.clock(), 700);
  assert.equal(b.clock(), 900);
  a.send('textOnly');
  assert.equal(a.display.enabled, false);
  a.ui.flush();
  assert.equal(sent.length, 1);
  b.ui.flush();
  assert.equal(sent[1].t, 'frame');
  a.send('shown');
  assert.equal(a.link.paused, false);
  assert.equal(submit(), false);
  a.ui.flush();
  assert.equal(sent[2].t, 'frame');
  a.send('rgb565');
  assert.equal(submit(), false);
  a.send('shown');
  a.send('resize', { cols: 111, rows: 39 });
  assert.equal(submit(), true);
  assert.deepEqual([sent[3].cols, sent[3].rows], [111, 39]);
  assert.equal(submit(), false);
  await Promise.all([a,b,c,d,e].map(client => client.close()));
  assert.equal(submit(), false);
});

test('live display profiles lower and restore only a previously granted RGB path', async () => {
  const { open } = server();
  const display = { encoding: 'utf8', color: 'truecolor' };
  const a = open('a', { display, rgb565: true });
  const b = open('b', { display: { encoding: 'cp437', color: 16 }, rgb565: true });
  assert.ok(a.display.enabled);
  a.send('link', { display: { color: 16, reducedMotion: true } });
  assert.equal(a.ui.capabilities.color, 16);
  assert.ok(a.ui.reducedMotion);
  assert.equal(a.display.enabled, false);
  a.send('textOnly');
  a.send('resize', { cols: 80, rows: 25, display: { color: 256 } });
  assert.equal(a.ui.capabilities.color, 256);
  assert.equal(a.display.enabled, false);
  a.send('rgb565');
  assert.ok(a.display.enabled);
  b.send('link', { display });
  b.send('rgb565');
  assert.equal(b.ui.capabilities.color, 'truecolor');
  assert.equal(b.display, undefined);
  await Promise.all([a.close(), b.close()]);
});
