import test from 'node:test';
import assert from 'node:assert/strict';
import { Doom, KEY, memoryStorage } from '../src/engine.js';
import { loadEngine, loadGame } from '../src/game.js';

const module = loadEngine(), game = loadGame(), step = (d, n) => { let f; for (let i = 0; i < n && !d.over; i++) f = d.tick(); return f; };
const start = (args, more = {}) => { const d = new Doom({ module, ...game, args, ...more }); d.display(true, 11); step(d, 60); return d; };

test('every level loads and survives a busy ten seconds', () => {
  for (let e = 1; e <= 4; e++) for (let m = 1; m <= 9; m++) {
    const d = start(['-warp', e, m, '-skill', 4]);
    for (const c of 'iddqdidkfa') { d.hold(c.charCodeAt(0), 1); step(d, 2); }
    d.hold(51, 2); d.press(KEY.fire);
    for (let i = 0; i < 35; i++) { d.hold([KEY.up, KEY.right, KEY.use, KEY.left, KEY.strafeLeft][i * 7 % 5], 8); step(d, 10); }
    assert.equal(d.over, null, `E${e}M${m}: ${d.over?.message}`);
    assert.deepEqual([d.state.episode, d.state.level, d.state.playing], [e, m, true]);
  }
});

test('a saved game comes back in a new Doom, for the same caller only', () => {
  const storage = memoryStorage(), d = start(['-warp', 1, 1, '-nomonsters'], { storage }); // or they knock you about
  d.press(KEY.up); step(d, 40); d.release(KEY.up); step(d, 140);
  const at = d.state;
  d.hold(KEY.f2, 2); step(d, 6); d.hold(KEY.enter, 2); step(d, 6);
  assert.equal(d.state.typing, true);
  for (const c of 'taf') { d.hold(c.charCodeAt(0), 1); step(d, 3); }
  d.hold(KEY.enter, 2); step(d, 20);
  assert.ok([...storage.map.keys()].some(k => /doomsav0/.test(k)), [...storage.map.keys()].join());
  const again = start(['-warp', 1, 2], { storage });
  again.hold(KEY.f3, 2); step(again, 6); again.hold(KEY.enter, 2); step(again, 80);
  assert.deepEqual([again.state.level, again.state.x, again.state.y], [1, at.x, at.y]);
  assert.equal(start(['-warp', 1, 2]).state.level, 2);
});

test('cheat codes work even when their letters are also movement keys', () => {
  const d = start(['-warp', 1, 1]);
  for (const c of 'idkfa') { d.hold(c.charCodeAt(0), 1); if (c === 'd') d.hold(KEY.strafeRight, 2); step(d, 3); }
  assert.equal(d.state.armor, 200);
});

test('sounds are handed to the host', () => {
  const heard = [];
  const d = start(['-warp', 1, 1], { sound: { play: s => heard.push(s.data().length), stop() {} } });
  d.hold(KEY.fire, 3); step(d, 20);
  assert.ok(heard.some(n => n > 1000));
  assert.equal(d.state.ammo, 49);
});

test('quitting from the menu ends the game', () => {
  const d = start(['-warp', 1, 1]);
  d.hold(KEY.f10, 2); step(d, 5); d.hold(121, 2); step(d, 20);
  assert.equal(d.over, 'quit');
});
