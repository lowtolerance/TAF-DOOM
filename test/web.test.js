import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '../src/web.js';
import { Keyboard } from '../src/keyboard.js';
import { controls } from '../web/input.js';
import { rgba } from '../web/pixels.js';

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
