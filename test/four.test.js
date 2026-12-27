import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Doom } from '../src/engine.js';
import { loadEngine, loadGame } from '../src/game.js';
import { createDoorServer } from '../src/door.js';
import { arena } from '../test-support/arena.js';

const module = loadEngine(), game = { name: 'freedoom1.wad', wad: arena() };
const seats = [0, 1, 2, 3];
const world = (source = game) => new Doom({ module, ...source,
  args: ['-tafffa', '-deathmatch', '-nomonsters', '-nosound', '-warp', 1, 1] });
const open = (id, size = 4, web = false, account = id) => ({
  t: 'open', id, cols: 80, rows: 25, rgb565: true,
  display: web ? { encoding: 'utf8', color: 'truecolor', maxFPS: 35 } : { encoding: 'cp437', color: 16, maxFPS: 5 },
  duel: { name: 'Guest' + id, account: String(account), size },
});

test('four independent cameras, all shooters and respawns agree with a renderless world', () => {
  const target = [1, 0, 1, 2];
  for (const source of seats) {
    const a = world(), b = world();
    assert.equal(a.over, null);
    assert.throws(() => a.duelView(4), /seat/);
    assert.throws(() => a.duelLeave(-1), /seat/);
    assert.equal(new Set(seats.map(i => a.duelState(i).x)).size, 4);
    let death = 0, respawn = 0;
    for (let tick = 1; tick <= 205; tick++) {
      const masks = seats.map(i => !death ? (i === source ? 64 : 0) : (i === target[source] && !respawn ? 128 : 0));
      assert.ok(a.duelTick(...masks));
      b.duelTick(...masks);
      for (const i of [3, 1, 0, 2]) if (tick % (1 + i * 3) === 0)
        assert.equal(a.duelView(i).pixels.length, 64000);
      const states = seats.map(i => a.duelState(i));
      const scores = states.map(s => s.frags);
      for (const [i, s] of states.entries()) {
        assert.equal(s.tic, tick);
        assert.deepEqual(s.scores, scores);
        assert.equal(s.rivalFrags, Math.max(...scores.filter((_, j) => j !== i)));
        assert.deepEqual(s, b.duelState(i));
      }
      if (states[target[source]].dead) death ||= tick;
      if (death && states[target[source]].health === 100) respawn ||= tick;
    }
    assert.ok(death && respawn > death);
    assert.deepEqual(a.duelState(0).scores, seats.map(i => +(i === source)));
  }
});

test('a departing avatar stops blocking shots and its slot stays inactive', () => {
  const d = world();
  assert.equal(d.duelLeave(1), true);
  assert.equal(d.duelLeave(1), false);
  assert.equal(d.duelState(1).active, false);
  assert.equal(d.duelView(1), undefined);
  for (let n = 0; n < 225 && !d.duelState(2).dead; n++) d.duelTick(64, 64 | 128, 0, 0);
  assert.equal(d.duelState(1).ammo, 50);
  assert.equal(d.duelState(2).dead, true);
  assert.equal(d.duelState(0).frags, 1);
  assert.ok(d.duelLeave(0));
  assert.equal(d.duelState(3).rivalFrags, 0);
  for (let n = 0; n < 50; n++) d.duelTick(0, 0, 128, 0);
  assert.equal(d.duelState(2).health, 100);
  assert.equal(d.duelState(3).scores[0], 1);
});

test('installed level supports all four starts and a departure', t => {
  let data;
  try { data = loadGame(); }
  catch (e) { if (e.code === 'NO_GAME') return t.skip('No installed IWAD'); throw e; }
  const d = world(data);
  assert.equal(d.over, null);
  for (let tick = 1; tick <= 280; tick++) {
    if (tick === 101) assert.equal(d.duelLeave(0), true);
    assert.ok(d.duelTick(1, 4, 8, 64));
    for (const i of seats) {
      const s = d.duelState(i);
      assert.equal(s.tic, tick);
      if (s.active && tick % 9 === i) assert.equal(d.duelView(i).pixels.length, 64000);
    }
  }
});

function board(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const last = new Map(), events = [];
  const receive = createDoorServer({ module, game, now: Date.now, observeDuel: e => events.push(e),
    send(m) { if (m.t !== 'probe') last.set(m.id, m); } });
  const ack = (...ids) => ids.forEach(id => receive({ t: 'shown', id }));
  return { receive, last, events, ack, tick: n => t.mock.timers.tick(n),
    close: id => receive({ t: 'close', id }),
    text: id => String.fromCodePoint(...last.get(id).ch),
    key: (id, name) => receive({ id, t: 'key', key: { name } }) };
}

test('different queue sizes never mix, redrawing on cancel and independent timeout', async t => {
  const { receive, last, ack, tick, close, text, key } = board(t);
  await receive(open(9, 3));
  assert.equal(last.get(9).reason, 'error');
  const a = receive(open(1)), duel = receive(open(2, 2));
  ack(1, 2);
  await receive(open(8, 2, false, 1));
  assert.equal(last.get(8).reason, 'error');
  tick(60000);
  const b = receive(open(3)), c = receive(open(4));
  ack(1, 3, 4);
  assert.match(text(1), /3 OF 4/);
  assert.match(text(2), /1 OF 2/);
  key(4, 'escape');
  await c;
  ack(3, 1);
  assert.match(text(3), /2 OF 4/);
  assert.doesNotMatch(text(3), /Guest4/);
  tick(60001);
  ack(1, 2, 3);
  assert.match(text(3), /1 OF 4/);
  assert.match(text(1), /Queue expired/);
  assert.match(text(2), /Queue expired/);
  close(1); close(2); close(3);
  await Promise.all([a, b, duel]);
});

test('caller exits during countdown and play leave a live match, then award the last caller', async t => {
  const { receive, ack, tick, close, text, key, events } = board(t);
  const all = [1, 2, 3, 4];
  const calls = all.map(id => receive(open(id)));
  ack(...all); tick(200); ack(...all);
  close(1);
  for (let i = 0; i < 14; i++) { tick(200); ack(2, 3, 4); }
  assert.match(text(2), /P1 -  P2 0  P3 0  P4 0/);
  key(4, 'f'); tick(200); ack(2, 3, 4);
  assert.ok(events.some(e => e.commands[3] === 64));
  close(3);
  tick(230); ack(2, 4);
  assert.match(text(2), /P1 -  P2 0  P3 -  P4 0/);
  assert.deepEqual(events.at(-1).states.map(s => s.active), [false, true, false, true]);
  close(4); ack(2);
  assert.match(text(2), /Victory/);
  assert.match(text(2), /Forfeit/);
  key(2, 'enter'); await Promise.all(calls);
  const retry = receive(open(2, 2)); close(2); await retry;
});

test('four-way draw and frag limit produce complete scorecards and release all callers', async t => {
  const { receive, ack, tick, text, key, events } = board(t);
  const ids = [1, 2, 3, 4];
  for (const play of [false, true]) {
    events.length = 0;
    const calls = ids.map(id => receive(open(id)));
    ack(...ids); tick(200); ack(...ids);
    if (!play) tick(304000);
    else {
      for (const id of ids) receive({ t: 'press', id, name: 'f', down: true });
      for (let i = 0; i < 14; i++) { tick(200); ack(...ids); }
      for (let i = 0; i < 2100 && !events.at(-1).states.some(s => s.frags >= 5); i++) {
        for (const [j, s] of events.at(-1).states.entries()) if (s.dead) key(j + 1, 'e');
        tick(29); ack(...ids);
      }
    }
    ack(...ids);
    for (const id of ids) {
      const winner = events.at(-1).states[id - 1].frags === 5;
      assert.match(text(id), play ? (winner ? /Victory/ : /Defeat/) : /Draw/);
      assert.match(text(id), play ? /Frag limit/ : /Time limit/);
      for (const sid of ids) assert.ok(text(id).includes('Guest' + sid));
      key(id, 'enter');
    }
    await Promise.all(calls);
  }
});

test('four real-time inputs share a clock while a CP437 caller is stalled', { timeout: 25000 }, async t => {
  const data = seats.map(() => ({ samples: [], frames: 0 }));
  const first = Promise.withResolvers(), hold = Promise.withResolvers(), errors = [];
  let ticks = 0, freeze = false, last;
  const receive = createDoorServer({ module, game,
    observeDuel({ states, commands }) {
      const at = performance.now();
      if (!ticks++) first.resolve(at);
      for (const [i, s] of states.entries()) {
        if (s.tic !== ticks || s.scores.some((v, j) => v !== states[j].frags)) errors.push('state mismatch');
        if (data[i].sent && commands[i] & 128) {
          data[i].samples.push(at - data[i].sent);
          data[i].sent = 0;
        }
      }
      last = commands;
    },
    send(m) {
      const i = m.id - 1;
      if (m.t === 'probe') return setTimeout(() => receive({ t: 'heard', id: m.id }), 8);
      if (m.t === 'frame' || m.t === 'rgb565') {
        if (i % 2 && (m.t !== 'frame' || m.fg.some(c => c > 15) || m.bg.some(c => c > 15))) errors.push('classic format');
        if (m.t === 'rgb565' || i % 2) data[i].frames++;
        if (freeze && i === 3) { hold.resolve(); return; }
        setTimeout(() => receive({ t: 'shown', id: m.id }), i % 2 ? 28 : 6);
      }
    },
  });
  const calls = seats.map(i => receive(open(i + 1, 4, i % 2 === 0)));
  try {
    const start = await first.promise;
    for (let n = 0; n < 24; n++) {
      for (const i of seats) {
        await wait(12 + (i + n) % 8);
        for (let j = 0; j < 150 && data[i].sent; j++) await wait(4);
        assert.ok(!data[i].sent);
        data[i].sent = performance.now();
        if (i % 2) receive({ t: 'key', id: i + 1, key: { name: 'char', ch: 'e' } });
        else for (const down of [true, false]) receive({ t: 'press', id: i + 1, name: 'e', down });
      }
    }
    freeze = true;
    await hold.promise;
    const before = data.map(d => d.frames);
    receive({ t: 'press', id: 4, name: 'w', down: true });
    await wait(1100);
    assert.equal(last[3], 0);
    assert.equal(data[3].frames, before[3]);
    for (let i = 0; i < 3; i++) assert.ok(data[i].frames - before[i] >= (i === 1 ? 3 : 14));
    freeze = false;
    receive({ t: 'shown', id: 4 });
    await wait(420);
    const hz = (ticks - 1) * 1000 / (performance.now() - start);
    assert.ok(data[3].frames > before[3]);
    assert.deepEqual(errors, []);
    assert.ok(hz >= 30 && hz < 37, 'Hz ' + hz);
    const p95 = data.map(d => {
      assert.equal(d.samples.length, 24);
      return +d.samples.sort((a, b) => a - b)[22].toFixed(2);
    });
    t.diagnostic('FFA ' + JSON.stringify({ ticks, hz: +hz.toFixed(2), frames: data.map(d => d.frames),
      samplesEach: 24, inputToTicP95Ms: p95, heldReceiptMs: 1100 }));
  } finally {
    for (const i of seats) receive({ t: 'close', id: i + 1 });
    await Promise.all(calls);
  }
});
