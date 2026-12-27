import test from 'node:test';
import assert from 'node:assert/strict';
import { TerminalSession } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { makeCaps } from '@lowtolerance/taf/term/caps';
import { Screen, rgb } from '@lowtolerance/taf/term/screen';
import { createDoom, play, memoryStorage, PixelSurface, Keyboard, kittyDecoder } from '../src/index.js';
import { loadEngine, loadGame } from '../src/game.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call({ caps = makeCaps('web'), args = ['-warp', '1', '1'], cols = 80, rows = 25, answers = false, services = {} }, script) {
  const t = new MemoryTransport({ cols, rows, caps }), seen = { text: '', bytes: 0, stats: null };
  t.write = b => { seen.bytes += b.length; const s = Buffer.from(b).toString('latin1'); seen.text = (seen.text + s).slice(-400000); if (answers && s.includes('\x1b[5n')) setTimeout(() => t.send(Buffer.from('\x1b[0n')), answers); return true; };
  const done = play(t, createDoom({ module: loadEngine(), ...loadGame(), args, storage: memoryStorage() }), { ...services, stats: s => { seen.stats = { ...s }; } }).catch(e => ({ reason: e.message }));
  await sleep(1900);
  try {
    await script(t, seen);
    t.send(Buffer.from('\x18'));
    return await Promise.race([done, sleep(2000).then(() => ({ reason: 'stuck' }))]);
  } finally { t.close(); }
}

test('plain keys walk, turn and shoot, and Ctrl+X leaves', async () => {
  const end = await call({}, async (t, seen) => {
    const a = seen.stats.state;
    for (let i = 0; i < 12; i++) { t.send(Buffer.from('\x1b[A')); await sleep(35); }
    t.send(Buffer.from('f')); await sleep(500);
    const b = seen.stats.state;
    assert.ok(b.x - a.x > 100, `${a.x} to ${b.x}`); assert.equal(b.ammo, 49);
    t.send(Buffer.from('\x1b[C')); await sleep(300);
    assert.notEqual(seen.stats.state.angle, b.angle);
  });
  assert.equal(end.reason, 'left');
});

test('kitty key releases stop you when you let go', async () => {
  await call({ caps: makeCaps('modern', { kittyKeyboard: true }) }, async (t, seen) => {
    assert.ok(seen.text.includes('\x1b[>11u'));
    t.send(Buffer.from('\x1b[119;1:1u')); await sleep(300); t.send(Buffer.from('\x1b[119;1:3u')); await sleep(2200); // Doom slides to a stop
    const a = seen.stats.state.x; await sleep(300);
    assert.ok(a > -416 + 40); assert.equal(seen.stats.state.x, a);
  });
});

test('a kitty sequence split across packets is still one key', () => {
  const k = new Keyboard(), other = [], d = kittyDecoder(k)(e => other.push(e), { encoding: 'utf8' });
  d.write(Buffer.from('\x1b[97;1:1u')); d.write(Buffer.from('\x1b[97;')); d.write(Buffer.from('1:3uq\x1b[0n'));
  assert.deepEqual(k.take(), [{ name: 'a', down: true }, { name: 'a', down: false }]);
  assert.deepEqual(other.map(e => e.ch ?? e.seq), ['q', '\x1b[0n']);
});

test('a slow terminal gets fewer frames, not a growing delay', async () => {
  const rate = async answers => { let n; await call({ answers }, async (t, seen) => { const a = seen.stats.painted; await sleep(2000); n = (seen.stats.painted - a) / 2; }); return n; };
  const fast = await rate(5), slow = await rate(400);
  assert.ok(fast > 28, `fast ${fast}`); assert.ok(slow < 14, `slow ${slow}`);
});

test('classic terminals get 16 colors and CP437 only', async () => {
  await call({ caps: makeCaps('ansi') }, async (t, seen) => { assert.ok(!/[34]8;[25];/.test(seen.text)); assert.ok(seen.text.includes('\xdc') || seen.text.includes('\xdf')); assert.ok(!seen.text.includes('\x1b[>11u')); });
});

test('the pixel surface finds edges, and keeps cells that already look right', () => {
  const raw = new Uint8Array(1024); raw.set([0, 0, 255], 4); raw.set([4, 4, 255], 8);
  const pixels = Uint8Array.from({ length: 16 }, (_, i) => i % 4 < 2 ? 1 : 0), s = new Screen(2, 2), p = new PixelSurface(), pic = { pixels, palette: { raw }, width: 4, height: 4 }, at = { x: 0, y: 0, w: 1, h: 1 };
  assert.equal(p.draw(s, pic, at), 1);
  assert.deepEqual(s.get(0, 0), { ch: '▌', fg: rgb(255, 0, 0), bg: rgb(0, 0, 0), at: 0 });
  assert.equal(p.draw(s, { ...pic, pixels: pixels.map(v => v * 2) }, at), 0);
});

test('the live engine presents graphical help, falling back to readable help if the grant ends', async () => {
  const t = new MemoryTransport({ caps: makeCaps('modern', { kittyGraphics: true }) });
  let images = 0, retired = 0, help = false, latest;
  t.write = bytes => {
    if (bytes.includes('\x1b_Ga=T')) images++;
    if (bytes.includes('\x1b_Ga=d')) retired++;
    if (bytes.includes('KEYS')) help = true;
    return true;
  };
  const done = play(t, createDoom({ module: loadEngine(), ...loadGame(), args: ['-warp', '1', '1', '-nomonsters'] }),
    { graphics: 'auto', stats: s => { latest = s; } });
  async function until(check) {
    const deadline = performance.now() + 6000;
    while (!check() && performance.now() < deadline) await sleep(25);
    assert.ok(check(), JSON.stringify({ images, retired, help, mode: latest?.mode, ticks: latest?.ticks }));
  }
  try {
    await until(() => images > 0 && latest?.mode === 'pixels' && latest.ticks > 3);
    const before = images;
    t.send('\x1bOP');
    await until(() => images > before && latest.help && latest.mode === 'pixels');
    help = false;
    t.caps.kittyGraphics = false;
    await until(() => retired > 0 && help && latest.mode === 'text');
    const after = images;
    t.caps.kittyGraphics = true;
    t.send(' ');
    await until(() => images > after && !latest.help && latest.mode === 'pixels');
    t.send('\x18');
    assert.equal((await done).reason, 'left');
    assert.ok(retired >= 2);
  } finally { t.close(); await done.catch(() => {}); }
});

test('embedded TAF simulation drives the engine, recovers from blur and announces a real menu', async () => {
  const t = new MemoryTransport({ cells: true, cols: 80, rows: 25 });
  let grid, description = '', latest;
  t.write = snapshot => { grid = snapshot; return true; };
  const session = new TerminalSession(t, { keyPhases: true,
    onSemantics: items => { description = items.map(item => item.label).join(' '); } });
  const app = createDoom({ module: loadEngine(), ...loadGame(), args: ['-warp', '1', '1', '-nomonsters'] });
  const done = runApp(session, app, { stats: s => { latest = s; } });
  async function until(check) {
    const deadline = performance.now() + 6000;
    while (!check() && performance.now() < deadline) await Promise.race([sleep(25), done.then(() => { throw Error('unexpected exit'); })]);
    assert.ok(check(), description);
  }
  try {
    await until(() => latest?.ticks > 3 && grid?.actionRevision && description.includes('Health'));
    const x = latest.state.x;
    t.send({ name: 'char', ch: 'w', phase: 'press', actionRevision: grid.actionRevision });
    await until(() => latest.state.x > x + 20);
    t.send({ name: 'cancel', phase: 'cancel', actionRevision: grid.actionRevision });
    t.send({ name: 'escape' });
    await until(() => latest.state.menu && description.includes('New Game'));
    t.resize(44, 16);
    t.send({ name: 'f1' });
    await until(() => grid.cols === 44 && description.includes('Keyboard help'));
    t.send({ name: 'f12' });
    assert.deepEqual(await done, { reason: 'left' });
  } finally { t.close(); await done.catch(() => {}); }
});
