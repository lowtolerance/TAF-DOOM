import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../src/web.js';
import { Keyboard } from '../src/keyboard.js';
import { controls } from '../web/input.js';
import { rgba } from '../web/pixels.js';
import { integerWidth, localGame, gameStorage } from '../web/game.js';

test('browser copies RGB565 frames, skips row padding and keeps full channel range', () => {
  const pixels = Uint16Array.of(0xf800, 0x07e0, 0, 0x001f, 0xffff, 0);
  const data = new Uint8ClampedArray(16);
  rgba({ pixels, width: 2, height: 2, pitch: 3 }, data);
  pixels.fill(0);
  assert.deepEqual([...data], [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]);
});

test('browser keeps overlapping keys until the final release and cancels all sources on blur', () => {
  const keyboard = new Keyboard(), input = controls(keyboard);
  input.press('ArrowLeft', 'left');
  input.press('horizontal', 'left');
  input.release('ArrowLeft');
  assert.deepEqual(keyboard.take(), [{ name: 'left', down: true }]);
  input.press('horizontal', 'right');
  input.press(1, 'enter');
  input.press(2, 'enter');
  input.release(2);
  assert.deepEqual(keyboard.take(), [
    { name: 'left', down: false }, { name: 'right', down: true }, { name: 'enter', down: true },
  ]);
  keyboard.move(10);
  keyboard.buttons(1);
  input.reset();
  input.release(1);
  input.release('horizontal');
  assert.deepEqual(keyboard.take(), [{ name: 'right', down: false }, { name: 'enter', down: false }]);
  assert.equal(keyboard.mouse.buttons, 0);
  assert.equal(keyboard.mouse.dx, 0);
  input.press('KeyX', 'x', true);
  assert.deepEqual(keyboard.take(), [{ name: 'x', down: true, ctrl: true }]);
});

test('browser host serves the static module graph, engine and launch options without a game install', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'taf-doom-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.wad'), args = ['-warp', '1', '2'];
  writeFileSync(path, 'IWAD' + '\0'.repeat(8));
  const server = await serve({ port: 0, host: '127.0.0.1', path, args, sound: false });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const root = 'http://127.0.0.1:' + server.address().port + '/';
  const info = await (await fetch(root + 'game.json')).json();
  assert.deepEqual(info.args, args);
  assert.equal(info.sound, false);
  const page = await (await fetch(root)).text();
  const { imports } = JSON.parse(page.match(/<script type="importmap">([\s\S]+?)<\/script>/)[1]);
  for (const [file, mime] of [['style.css', 'text/css'], ['stacks.svg', 'image/svg+xml']]) {
    const response = await fetch(root + file);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), mime);
  }
  const modules = new Set([root + 'main.js', root + 'audio/web/worklet.js']);
  for (const url of modules) {
    assert.ok(url.startsWith(root), url);
    const response = await fetch(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get('content-type'), /javascript/);
    const source = await response.text();
    // Browser imports must resolve using only the HTTP routes and import map.
    for (const [, specifier] of source.matchAll(/^(?:import|export)\s+(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]/gm)) {
      const mapped = imports[specifier];
      assert.ok(mapped || specifier.startsWith('.'), specifier + ' imported by ' + url);
      modules.add(new URL(mapped ?? specifier, mapped ? root : url).href);
    }
  }
  assert.ok(modules.has(root + 'taf/session/index.js'));
  assert.ok(modules.has(root + 'app/player.js'));
  assert.ok(WebAssembly.validate(await (await fetch(root + 'doom.wasm')).arrayBuffer()));
});

test('a bad explicit game path cannot silently launch a different IWAD', async () => {
  await assert.rejects(serve({ host: '127.0.0.1', port: 0, path: join(tmpdir(), 'missing-taf-file-' + process.pid + '.wad') }), { code: 'ENOENT' });
});

test('local IWAD selection checks directory bounds before reading game data', async () => {
  const bytes = Buffer.alloc(28);
  bytes.write('IWAD');
  bytes.writeUInt32LE(1, 4);
  bytes.writeUInt32LE(12, 8);
  bytes.write('MAP01', 20);
  const read = (name = 'sample.WAD') => localGame(new File([bytes], name, { lastModified: 1234 }));
  const game = await read();
  assert.equal(game.name, 'sample.wad');
  assert.equal(game.game, 'doom');
  assert.deepEqual(game.wad, Uint8Array.from(bytes));
  assert.notEqual(game.scope, (await read('other.wad')).scope);
  await assert.rejects(read('../game.wad'), /filename/);
  await assert.rejects(localGame({ name: 'huge.wad', size: 67108865 }), /64 MiB/);
  bytes.write('TRACK', 20);
  await assert.rejects(read(), /maps/);
  bytes.write('E1M1\0', 20);
  assert.equal((await read('freedoom1.wad')).game, 'freedoom');
  bytes.writeUInt32LE(100, 16);
  await assert.rejects(read(), /entry/);
  bytes.writeUInt32LE(1 << 20, 4);
  await assert.rejects(read(), /directory/);
  bytes.write('PWAD');
  await assert.rejects(read(), /IWAD/);
});

test('host saves retain their original key while local IWADs get separate storage', t => {
  const entries = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true,
    value: { getItem: k => entries.get(k), setItem: (k, v) => entries.set(k, v), removeItem: k => entries.delete(k) } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const slot = 'save.bin', host = gameStorage(), local = gameStorage('local:one:');
  host.write(slot, Uint8Array.of(1));
  local.write(slot, Uint8Array.of(2));
  assert.ok(entries.has('taf-doom:save.bin'));
  assert.deepEqual(gameStorage().read(slot), Uint8Array.of(1));
  assert.deepEqual(gameStorage('local:one:').read(slot), Uint8Array.of(2));
  assert.equal(gameStorage('local:two:').read(slot), null);
  local.remove(slot);
  assert.equal(local.read(slot), null);
  assert.deepEqual(gameStorage().read(slot), Uint8Array.of(1));
});

test('integer scaling fits whole pixels even on fractional-density displays', () => {
  assert.equal(integerWidth(300, 900, 1), null);
  assert.equal(integerWidth(1920, 1080, 1), 1600);
  assert.equal(integerWidth(844, 390, 2), 480);
  assert.equal(integerWidth(800, 800, 1.5), 640);
});
