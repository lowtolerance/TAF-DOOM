import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDoorServer } from '../src/door.js';
import { library } from '../src/library.js';
import { loadGame } from '../src/game.js';

test('persistent catalog, concurrent callers, resize, cancellation and per-game saves', async t => {
  const root = mkdtempSync(join(tmpdir(), 'wad-picker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const wad = Buffer.alloc(28);
  wad.write('IWAD'); wad.writeUInt32LE(1, 4); wad.writeUInt32LE(12, 8);
  const put = (file, data = wad) => writeFileSync(join(root, file), data);
  put('freedoom1.wad'); put('addon.wad', 'PWAD'); put('broken.wad', 'IWAD');
  const catalog = () => library(root, '');
  assert.equal(catalog().length, 1);
  const sent = [], starts = [];
  const receive = createDoorServer({ catalog, game: loadGame(catalog()[0]), send: m => sent.push(m),
    createApp: ({ name, storage }) => async () => {
      starts.push(name);
      storage.write('slot', Buffer.from(name));
      return { reason: 'left' };
    } });
  put('Second.WAD');
  const open = id => receive({ t: 'open', id, cols: 80, rows: 24, colors: 16, saves: root });
  const a = open(1), b = open(2);
  assert.match(String.fromCodePoint(...sent[0].ch), /Second.WAD/);
  receive({ id: 1, t: 'resize', cols: 28, rows: 9 });
  receive({ id: 1, t: 'press', name: 'down', down: true });
  receive({ id: 1, t: 'shown' });
  assert.equal(sent.at(-1).cols, 28);
  receive({ id: 1, t: 'press', name: 'enter', down: true });
  receive({ id: 2, t: 'key', key: { name: 'enter' } });
  await Promise.all([a, b]);
  assert.deepEqual(starts, ['second.wad', 'freedoom1.wad']);
  assert.equal(readFileSync(join(root, 'slot'), 'utf8'), 'freedoom1.wad');
  const c = open(3);
  receive({ id: 3, t: 'key', key: { name: 'escape' } });
  await c;
  assert.equal(sent.at(-1).reason, 'left');
  const d = open(4);
  receive({ id: 4, t: 'close' });
  await d;
  assert.equal(sent.at(-1).reason, 'closed');
  assert.equal(starts.length, 2);
});
