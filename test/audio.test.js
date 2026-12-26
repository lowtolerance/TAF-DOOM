import test from 'node:test';
import assert from 'node:assert/strict';
import { Doom, KEY } from '../src/engine.js';
import { loadEngine, loadGame } from '../src/game.js';
import { doomBank, doomSongs, doomSound } from '../src/audio.js';

const module = loadEngine(), game = loadGame(), bank = doomBank(game.wad);
const names = new Map(), v = new DataView(game.wad.buffer, game.wad.byteOffset, game.wad.byteLength);
for (let i = 0; i < v.getInt32(4, true); i++) { const at = v.getInt32(8, true) + i * 16; names.set(i, Buffer.from(game.wad.subarray(at + 8, at + 16)).toString('latin1').replace(/\0.*$/s, '')); }
const step = (d, n) => { for (let i = 0; i < n && !d.over; i++) d.tick(); };

/** An audio service that writes down what it was asked for. */
function recorder() {
  const log = [];
  return { log, play(id, options) {
    const name = names.get(Number(id.slice(5)));
    assert.ok(bank.has(id), `${name} is in the bank`);
    log.push(['play', name, options]);
    return { stop: () => log.push(['stop', name]), pause: () => log.push(['pause', name]), resume: () => log.push(['resume', name]), adjust: change => log.push(['adjust', name, change]) };
  } };
}
const music = log => log.filter(([what, name]) => what === 'play' && /^D_/.test(name)).map(([, name]) => name);

test('each level starts its own song, once', () => {
  for (const [e, m] of [[1, 1], [1, 8], [2, 3]]) {
    const audio = recorder(), d = new Doom({ module, ...game, args: ['-warp', e, m], sound: doomSound(audio) });
    step(d, 100);
    assert.equal(music(audio.log).at(-1), `D_E${e}M${m}`);
    assert.equal(music(audio.log).filter(n => n === `D_E${e}M${m}`).length, 1);
  }
});

test('pausing the game pauses the song', () => {
  const audio = recorder(), d = new Doom({ module, ...game, args: ['-warp', 1, 1], sound: doomSound(audio) });
  step(d, 60); audio.log.length = 0;
  d.hold(KEY.pause, 2); step(d, 10);
  d.hold(KEY.pause, 2); step(d, 10);
  assert.deepEqual(audio.log.filter(([what]) => what === 'pause' || what === 'resume'), [['pause', 'D_E1M1'], ['resume', 'D_E1M1']]);
});

test('shots are heard in the middle, and the title has music', () => {
  const audio = recorder(), d = new Doom({ module, ...game, args: ['-warp', 1, 1], sound: doomSound(audio) });
  step(d, 60); d.hold(KEY.fire, 3); step(d, 20);
  const [, , { gain, pan }] = audio.log.find(([what, name]) => what === 'play' && name === 'DSPISTOL');
  assert.ok(gain > 0.3 && Math.abs(pan) < 0.05);
  const title = recorder(); step(new Doom({ module, ...game, sound: doomSound(title) }), 40);
  assert.match(music(title.log)[0], /^D_INTRO/);
});

test('a host that only plays effects still works', () => {
  const d = new Doom({ module, ...game, args: ['-warp', 1, 1], sound: { play() {}, stop() {} } });
  step(d, 60);
  assert.equal(d.over, null);
});

test('one song on its own is the same as in the bank, and effects are not songs', () => {
  const song = doomSongs(game.wad), lumps = new DataView(game.wad.buffer, game.wad.byteOffset).getInt32(4, true); let found = 0;
  for (let i = 0; i < lumps; i++) {
    const all = bank.get(`lump-${i}`), one = song(i);
    if (!all?.split) assert.equal(one, undefined);
    else { found++; assert.deepEqual([one.data, one.split, one.voices], [all.data, all.split, all.voices]); }
  }
  assert.ok(found > 20); assert.equal(song(-1), undefined);
});
