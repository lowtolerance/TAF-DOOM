import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Doom, TICS } from '../src/engine.js';
import { loadEngine, loadGame } from '../src/game.js';
import { createDoorServer } from '../src/door.js';
import { DuelInput } from '../src/duel.js';
import { arena } from '../test-support/arena.js';

const module = loadEngine(), game = { name: 'freedoom1.wad', wad: arena() };
function start(source = game) {
  return new Doom({ module, ...source, args: ['-tafduel', '-deathmatch', '-nomonsters', '-nosound', '-warp', 1, 1] });
}
const web = { display: { encoding: 'utf8', color: 'truecolor', maxFPS: 35 }, rgb565: true };
const classic = { display: { encoding: 'cp437', color: 16, maxFPS: 5 }, rgb565: true };
const request = (id, caps = classic, account = id) => ({
  t: 'open', id, cols: 80, rows: 25, ...caps, duel: { account: String(account), name: 'Guest' + id },
});
const text = m => String.fromCodePoint(...m.ch);

test('one world, two cameras, mirrored frags and respawn even with asymmetric rendering', () => {
  for (const shooter of [0, 1]) {
    const d = start(), control = start();
    assert.equal(d.over, null);
    assert.throws(() => d.duelState(2), /seat/);
    assert.notDeepEqual(d.duelView(0).pixels, d.duelView(1).pixels);
    const victim = 1 - shooter;
    let frag, respawn;
    for (let tick = 1; tick <= 240; tick++) {
      const cmd = [0, 0];
      if (!frag) cmd[shooter] = 64;
      else if (!respawn) cmd[victim] = 128;
      else cmd[victim] = 4;
      assert.equal(d.duelTick(...cmd), true);
      control.duelTick(...cmd);
      d.duelView(shooter);
      if (tick % 13 === 0) d.duelView(victim);
      const a = d.duelState(shooter), b = d.duelState(victim);
      assert.equal(a.tic, tick);
      assert.equal(b.tic, tick);
      assert.equal(a.frags, b.rivalFrags);
      assert.equal(a.rivalFrags, b.frags);
      assert.deepEqual(a, control.duelState(shooter));
      assert.deepEqual(b, control.duelState(victim));
      if (b.dead && !frag) { frag = tick; assert.equal(a.frags, 1); }
      if (frag && b.health === 100 && !respawn) respawn = tick;
    }
    assert.ok(frag > 0 && respawn > frag);
    assert.equal(d.duelState(shooter).frags, 1);
  }
});

test('the installed Freedoom level has a playable two-seat start', t => {
  let data;
  try { data = loadGame(); }
  catch (e) { if (e.code === 'NO_GAME') return t.skip('No installed IWAD'); throw e; }
  const d = start(data);
  assert.equal(d.over, null);
  for (let i = 0; i < 350; i++) {
    assert.equal(d.duelTick(1 | 4, 64 | 8), true);
    if (i % 4 === 0) assert.equal(d.duelView(0).pixels.length, 64000);
    if (i % 7 === 0) assert.equal(d.duelView(1).pixels.length, 64000);
    assert.equal(d.duelState(0).tic, d.duelState(1).tic);
  }
});

test('duel actions preserve taps and cancel held, pending, conflicting and unsupported controls', () => {
  const input = new DuelInput();
  input.key('f', true); input.key('f', false);
  assert.equal(input.take(), 64); assert.equal(input.take(), 0);
  input.key('w'); input.key('s');
  for (let i = 0; i < 5; i++) assert.equal(input.take(), 2);
  assert.equal(input.take(), 0);
  input.key('4'); input.key('f', true); input.clear();
  for (const key of ['p', 'f2', 'f3', 'f10', 'pause', 'unknown']) input.key(key, true);
  assert.equal(input.take(), 0);
  input.key('w', true); input.key('left'); input.key('f', true); input.key('f', false);
  input.warmup();
  assert.equal(input.take(), 1);
  input.key('w', false);
  assert.equal(input.take(), 0);
});

test('queue, simultaneous matches, stale controls, forfeit, account reuse and both timeout paths', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const last = new Map(), events = [], previews = [];
  const receive = createDoorServer({ module, game, now: Date.now, observeDuel: e => events.push(e),
    send: m => {
      if (m.t !== 'probe') last.set(m.id, m);
      if (m.id === 2 && m.t === 'frame') previews.push(m);
    } });
  const close = id => receive({ id, t: 'close' });
  const shown = id => receive({ id, t: 'shown' });
  const tap = (id, name) => receive({ id, t: 'key', key: { name } });
  const a = receive(request(1, { ...web, idx1: true }));
  assert.match(text(last.get(1)), /Waiting for another caller/);
  await receive(request(3, classic, 1));
  assert.equal(last.get(3).reason, 'error');
  shown(1);
  const b = receive(request(2)), c = receive(request(3)), d = receive(request(4, web));
  assert.equal(last.get(1).t, 'idx1');
  assert.equal(last.get(1).pixels.length, 64000);
  assert.equal(last.get(1).raw.length, 1024);
  assert.equal(last.get(2).t, 'frame');
  assert.equal(last.get(4).t, 'rgb565');
  for (const id of [1, 2, 3, 4]) shown(id);
  receive({ id: 1, t: 'press', name: 'w', down: true });
  for (let n = 0; n < 14; n++) {
    t.mock.timers.tick(200);
    for (const id of [1, 2, 3, 4]) shown(id);
  }
  assert.equal(previews.length, 3);
  t.mock.timers.tick(200);
  assert.equal(events[0].commands[0], 1);
  receive({ id: 1, t: 'press', name: 'w', down: true });
  receive({ id: 1, t: 'cancel' });
  tap(2, 'left');
  t.mock.timers.tick(30);
  assert.deepEqual(events.slice(-2).map(e => e.commands), [[0, 4], [0, 0]]);
  close(1); await a;
  shown(2);
  assert.match(text(last.get(2)), /Opponent left/);
  tap(2, 'enter'); await b;
  assert.equal(last.get(2).reason, 'left');
  shown(3); shown(4);
  t.mock.timers.tick(300001);
  assert.match(text(last.get(4)), /Time limit/);
  assert.match(text(last.get(3)), /Draw/);
  close(3); close(4); await Promise.all([c, d]);
  const retry = receive(request(1));
  shown(1); t.mock.timers.tick(120000);
  assert.match(text(last.get(1)), /Queue expired/);
  t.mock.timers.tick(12000); await retry;
  const waiting = receive(request(1));
  tap(1, 'escape'); await waiting;
  assert.equal(last.get(1).reason, 'left');
});

test('mixed real-time callers stay synchronized through delayed receipts and resize', { timeout: 30000 }, async t => {
  const samples = [[], []], sent = [0, 0], frames = [0, 0], errors = [];
  const firstTic = Promise.withResolvers();
  let ticks = 0, hold = false, stalled = false, ready, last;
  const receive = createDoorServer({ module, game, observeDuel: e => {
    const { states: [a, b], commands } = e;
    const time = performance.now();
    if (!ticks) firstTic.resolve();
    if (a.tic !== b.tic || a.tic !== ++ticks || a.frags !== b.rivalFrags || b.frags !== a.rivalFrags)
      errors.push('different clocks or scores');
    for (let i = 0; i < 2; i++) if (sent[i] && commands[i] & (i ? 8 : 4)) {
      samples[i].push(time - sent[i]);
      sent[i] = 0;
    }
    last = commands;
  }, send: m => {
    if (m.t === 'probe') return setTimeout(() => receive({ t: 'heard', id: m.id }), 8);
    if (m.t === 'end') { if (m.reason === 'error') errors.push(m.error); return; }
    if (m.t === 'frame' || m.t === 'rgb565') {
      if (m.id === 2 && m.t !== 'frame') errors.push('classic received graphics');
      if (m.id === 2 && m.t === 'frame' && [...m.fg, ...m.bg].some(c => c > 15)) errors.push('classic received extended colors');
      if (m.id === 1 && m.t === 'rgb565' || m.id === 2) frames[m.id - 1]++;
      if (m.id === 2 && hold) { stalled = true; ready.resolve(); return; }
      setTimeout(() => receive({ t: 'shown', id: m.id }), m.id === 1 ? 4 : 27);
    }
  }});
  const both = [receive(request(1, web)), receive(request(2))];
  try {
    await firstTic.promise;
    const start = performance.now();
    for (let n = 0; n < 36; n++) {
      await sleep(89 + n % 5 * 9);
      for (let waits = 0; sent.some(Boolean) && waits < 100; waits++) await sleep(5);
      assert.ok(!sent.some(Boolean), 'prior input was not consumed');
      sent[0] = performance.now();
      receive({ id: 1, t: 'press', name: 'left', down: true });
      receive({ id: 1, t: 'press', name: 'left', down: false });
      await sleep(8 + n % 9);
      sent[1] = performance.now();
      receive({ id: 2, t: 'key', key: { name: 'right' } });
    }
    await sleep(120);
    for (const [i, s] of samples.entries()) {
      s.sort((a, b) => a - b);
      assert.equal(s.length, 36);
      t.diagnostic('DUEL ' + JSON.stringify({ client: i ? 'cp437' : 'rgb565', samples: s.length,
        inputToTicMs: { p50: +s[17].toFixed(2), p95: +s[34].toFixed(2), max: +s.at(-1).toFixed(2) } }));
    }
    const hz = (ticks - 1) * 1000 / (performance.now() - start);
    assert.ok(hz >= 30 && hz < 37, 'wall clock tics per second ' + hz);
    ready = Promise.withResolvers();
    hold = true;
    await ready.promise;
    const before = [...frames], beforeTic = ticks;
    receive({ id: 2, t: 'press', name: 'w', down: true });
    await sleep(1050);
    assert.ok(stalled && ticks - beforeTic >= 25 && frames[0] - before[0] >= 15);
    assert.equal(frames[1], before[1]);
    assert.equal(last[1], 0);
    hold = false;
    receive({ id: 2, t: 'resize', cols: 40, rows: 16 });
    receive({ id: 2, t: 'shown' });
    await sleep(350);
    assert.ok(frames[1] > before[1]);
    assert.deepEqual(errors, []);
    t.diagnostic('DUEL ' + JSON.stringify({ synchronizedTics: ticks, frames, hz: +hz.toFixed(2), heldReceiptMs: 1050 }));
  } finally {
    receive({ t: 'close', id: 1 }); receive({ t: 'close', id: 2 });
    await Promise.all(both);
  }
});

test('first to five settles both scorecards, then frees both accounts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100 });
  const out = new Map();
  let snapshot;
  const receive = createDoorServer({ module, game, now: Date.now, observeDuel: e => { snapshot = e; },
    send: m => { if (m.t === 'frame') out.set(m.id, m); } });
  const players = [receive(request(1)), receive(request(2))];
  for (const id of [1, 2]) {
    receive({ id, t: 'shown' });
    receive({ id, t: 'press', name: 'f', down: true });
  }
  t.mock.timers.tick(3000);
  for (let n = 0; n < 2000; n++) {
    for (const id of [1, 2]) receive({ id, t: 'shown' });
    if (snapshot.states.some(s => s.frags === 5)) break;
    for (const [slot, s] of snapshot.states.entries())
      if (s.dead) receive({ id: slot + 1, t: 'key', key: { name: 'char', ch: 'e' } });
    t.mock.timers.tick(29);
  }
  const winner = snapshot.states.findIndex(s => s.frags === 5);
  assert.notEqual(winner, -1);
  assert.match(text(out.get(winner + 1)), /Victory/);
  assert.match(text(out.get(2 - winner)), /Defeat/);
  for (const id of [1, 2]) {
    assert.match(text(out.get(id)), /Frag limit/);
    receive({ id, t: 'key', key: { name: 'enter' } });
  }
  await Promise.all(players);
  const retry = receive(request(1));
  assert.match(text(out.get(1)), /Waiting for another caller/);
  receive({ id: 1, t: 'close' }); await retry;
});

test('maps lacking the four required starts fail cleanly', () => {
  const wad = arena();
  const things = wad.readUInt32LE(wad.lastIndexOf('THINGS') - 8);
  wad.writeUInt16LE(0, things + 26);
  const d = start({ ...game, wad });
  assert.match(d.over.message, /Only 3 deathmatch spots, 4 required/);
});

test('named matches isolate callers from anonymous queues and reject mismatched admission', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const last = new Map(), events = [];
  const receive = createDoorServer({ module, game, now: Date.now, observeDuel: e => events.push(e),
    send: m => { if (m.t !== 'probe') last.set(m.id, m); } });
  const open = (id, destination, size = 2) => {
    const msg = request(id, id % 2 ? classic : web);
    msg.duel.size = size;
    return receive({ ...msg, destination });
  };
  const close = id => receive({ t: 'close', id });
  const alpha = '/doom/match/17';
  const waiting = [open(1, alpha), open(2), open(3, '/doom/match/18'), open(4, alpha + '/four', 4)];
  t.mock.timers.tick(3100);
  assert.equal(events.length, 0);
  for (const path of [alpha + '/four', '/doom/match/../17', 17, '/doom/match/' + 'a'.repeat(65)]) {
    await open(5, path);
    assert.equal(last.get(5).reason, 'error');
  }
  waiting.push(open(5, alpha));
  t.mock.timers.tick(3100);
  assert.ok(events.length);
  await open(6, alpha);
  assert.equal(last.get(6).reason, 'error');
  for (let id = 1; id <= 5; id++) close(id);
  await Promise.all(waiting);
  const reused = open(1, alpha);
  assert.match(text(last.get(1)), /Waiting for another caller/);
  close(1);
  await reused;
});
