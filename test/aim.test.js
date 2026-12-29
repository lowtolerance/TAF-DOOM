import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Doom, KEY } from '../src/engine.js';
import { DuelInput } from '../src/duel.js';
import { Keyboard, kittyDecoder } from '../src/keyboard.js';
import { createPlayer } from '../src/player.js';

const module = new WebAssembly.Module(readFileSync(new URL('../engine/doom.wasm', import.meta.url)));
const wad = readFileSync(new URL('../games/freedoom1.wad', import.meta.url));

test('motion is signed, bounded, consumed once and cancelled on interruption', () => {
  const seat = new DuelInput();
  seat.move(-30);
  seat.move(10);
  seat.key('f', true);
  assert.equal(seat.take(), (-20 << 16) | 64);
  assert.equal(seat.take(), 64);
  seat.move(9999);
  assert.equal(seat.take() >> 16, 2048);
  seat.move(45);
  seat.clear();
  assert.equal(seat.take(), 0);
  seat.move(-45);
  seat.warmup();
  assert.equal(seat.take(), 0);
});

for (const size of [1, 2, 4]) test('relative aim and firing in a ' + size + '-player world', () => {
  const engine = new Doom({ module, wad, args: [
    ...(size === 1 ? [] : [size === 2 ? '-tafduel' : '-tafffa', '-deathmatch']),
    '-nomonsters', '-nosound', '-warp', '1', '1',
  ] });
  const keyboard = new Keyboard();
  const decoder = kittyDecoder(keyboard, { confirmed: true })(() => {});
  const seats = Array.from({ length: size }, () => new DuelInput());
  const player = size === 1 ? createPlayer({ cols: 100, rows: 35, services: { keyboard }, reducedMotion: true }, engine, 'freedoom') : null;
  function advance(n) {
    while (n--) {
      if (player) player.step();
      else engine.duelTick(...seats.map(input => input.take()));
    }
  }
  const state = i => player ? engine.state : engine.duelState(i);
  advance(80);
  for (const [i, input] of seats.entries()) {
    const before = seats.map((_, j) => state(j));
    (player ? keyboard : input).move(i % 2 ? -100 : 100);
    decoder.write('\x1b[102;1:1u\x1b[102;1:3u');
    for (const edge of keyboard.take(true)) (player || input).key(edge.name, edge.down);
    advance(24);
    assert.equal(state(i).ammo, before[i].ammo - 1);
    const turn = ((state(i).angle - before[i].angle + 128) & 255) - 128;
    assert.ok(i % 2 ? turn > 0 : turn < 0);
    for (let j = 0; j < size; j++) if (j !== i) {
      assert.equal(state(j).ammo, before[j].ammo);
      assert.equal(state(j).angle, before[j].angle);
    }
  }
});

// Exercise every phase of the 35 Hz clock. A single fixed warmup can miss
// the double/zero command sampling caused by rounding through milliseconds.
for (const start of ['warp', 'menu']) test('solo samples every tic after ' + start, () => {
  for (let phase = 0; phase < 7; phase++) {
    const engine = new Doom({ module, wad, args: [
      '-nosound', '-nomonsters', ...(start === 'warp' ? ['-warp', '1', '1'] : []),
    ] });
    function advance(n) {
      while (n--) engine.tick();
    }
    if (start === 'menu') {
      advance(40);
      for (const key of [KEY.escape, KEY.enter, KEY.enter, KEY.enter]) {
        engine.hold(key, 2);
        advance(15);
      }
    }
    advance(80 + phase);
    const before = engine.state;
    assert.ok(before.playing && !before.menu && !before.demo);
    engine.mouse(0, 95);
    engine.press(KEY.fire);
    engine.tick();
    engine.release(KEY.fire);
    for (let i = 0; i < 23; i++) {
      engine.mouse(0, 0);
      engine.tick();
    }
    const after = engine.state;
    assert.notEqual(after.angle, before.angle, 'lost turn at phase ' + phase);
    assert.equal(after.ammo, before.ammo - 1, 'lost shot at phase ' + phase);
  }
});
