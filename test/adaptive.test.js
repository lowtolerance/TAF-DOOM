import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { TerminalSession } from '@lowtolerance/taf/session';
import { bitmapSurface } from '@lowtolerance/taf/term/bitmap';
import { capabilitiesFor } from '@lowtolerance/taf/term/client';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { W, H } from '../src/engine.js';
import { terminalDisplay } from '../src/display.js';

// A moving scene with a fine-grained status strip. No game data needed.
function scene() {
  let seed = 12345;
  const pixels = Uint16Array.from({ length: W * H }, (_, i) => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return i < W * (H - 32) ? (seed >>> 27) * 2125 : i % 2 ? 0xffff : 0;
  });
  pixels.set([0xf800, 0x07e0]);
  return { width: W, height: H, pixels };
}

function setup(t, mode = 'kitty', rate, capacity = 16) {
  const transport = new MemoryTransport({ cols: 80, rows: 26, capacity });
  Object.assign(transport.caps, { kittyGraphics: true, sixel: true, sixelColors: 64, cellWidth: 4, cellHeight: 8 });
  const session = new TerminalSession(transport, { linkBytesPerSecond: rate });
  let now = 0;
  const video = terminalDisplay(session, transport, mode, () => now);
  t.after(() => { video.close(); session.close(); });
  return { ...video, session, transport, tick(ms) { now += ms; }, take: () => Buffer.concat(transport.take()).toString('ascii') };
}

function kittyRGB(packet) {
  assert.match(packet, /s=320,v=200,/);
  const chunks = [...packet.matchAll(/\x1b_G[^;]+;([^\x1b]+)/g)];
  return inflateSync(Buffer.from(chunks.map(hit => hit[1]).join(''), 'base64'));
}

test('a rejected Kitty scene retries at lower cost and keeps the status strip sharp', t => {
  const a = setup(t, 'kitty', 200000), b = setup(t);
  const frame = scene(), saved = frame.pixels.slice();
  assert.equal(a.display.present(frame), false);
  assert.equal(a.take(), '');
  a.tick(1999);
  assert.equal(a.display.present(frame), false);
  assert.equal(a.report().deferred, 1);
  a.tick(1);
  assert.ok(a.display.present(frame));
  const packet = a.take();
  assert.ok(packet.length < 50000);
  const reduced = kittyRGB(packet);
  assert.deepEqual([...reduced.slice(0, 6)], [255, 0, 0, 255, 0, 0]);
  assert.deepEqual([...reduced.slice(-6)], [0, 0, 0, 255, 255, 255]);
  assert.deepEqual(frame.pixels, saved);
  assert.ok(a.display.present(frame));
  assert.equal(a.take(), '');
  assert.ok(b.display.present(frame));
  assert.deepEqual([...kittyRGB(b.take()).slice(0, 6)], [255, 0, 0, 0, 255, 0]);
  assert.equal(a.report().compact, 1);
  assert.equal(b.report().compact, 0);
});

for (const [limit, rate] of [[64, 400000], [8, 230000]]) test(`Sixel adapts within the ${limit}-register grant and honors revocation`, t => {
  const a = setup(t, 'sixel', rate), frame = scene();
  a.transport.caps.sixelColors = limit;
  assert.equal(a.display.present(frame), false);
  a.tick(2000);
  assert.ok(a.display.present(frame));
  const packet = a.take();
  assert.ok(packet.length <= rate / 4);
  assert.match(packet, /\x1bP0;0;0q/);
  const registers = [...packet.matchAll(/#(\d+);2;/g)].map(m => Number(m[1]));
  assert.equal(registers.length, Math.min(limit, 16));
  assert.ok(registers.every(n => n < limit));
  assert.equal(a.transport.caps.sixelColors, limit);
  a.transport.caps.sixel = false;
  assert.equal(a.display.present(frame), false);
  assert.equal(a.take(), '\x1b[2J');
  assert.equal(a.report().lastProtocol, 'sixel');
});

test('overlays keep their full detail or fall back to cells without stalling the next scene', t => {
  const a = setup(t, 'kitty', 200000), frame = scene();
  assert.equal(a.display.present(frame), false);
  const overlay = { ...frame, overlay: true, pixels: new Uint16Array(W * H) };
  overlay.pixels.set([0xf800, 0x07e0]);
  assert.ok(a.display.present(overlay));
  assert.deepEqual([...kittyRGB(a.take()).slice(0, 6)], [255, 0, 0, 0, 255, 0]);
  a.tick(2000);
  assert.equal(a.display.present({ ...frame, overlay: true }), false);
  assert.ok(a.display.present(frame));
  assert.equal(a.report().compact, 1);
  assert.equal(a.report().fallback, 2);
});

test('a low FPS ceiling triggers compact mode, then recovery needs headroom, time and writes', t => {
  const frame = scene();
  const cost = bitmapSurface({ kittyGraphics: true }, 'kitty').draw(frame, 80, 26).length;
  const a = setup(t, 'kitty', cost * 6);
  assert.ok(a.display.present(frame));
  a.take();
  assert.ok(capabilitiesFor(a.session).maxFPS <= 8);
  frame.pixels.fill(0);
  for (let i = 0; i < 32; i++) {
    frame.pixels[0] = i + 1;
    assert.ok(a.display.present(frame));
    a.take();
  }
  assert.equal(a.report().compact, 32);
  assert.ok(capabilitiesFor(a.session).maxFPS >= 20);
  a.tick(2100);
  assert.ok(a.display.present(frame)); // no new writes
  assert.equal(a.take(), '');
  frame.pixels.set([0xf800, 0x07e0]);
  assert.ok(a.display.present(frame));
  assert.deepEqual([...kittyRGB(a.take()).slice(0, 6)], [255, 0, 0, 255, 0, 0]);
  frame.pixels[2] = 0xffff;
  assert.ok(a.display.present(frame));
  assert.deepEqual([...kittyRGB(a.take()).slice(0, 6)], [255, 0, 0, 0, 255, 0]);
});

test('slow drains trigger a compact frame, then TAF suspends bitmaps completely', t => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const a = setup(t, 'kitty', undefined, 1), frame = scene();
  assert.ok(a.display.present(frame));
  assert.equal(a.session.bitmapReady, false);
  time += 100;
  a.take();
  assert.equal(capabilitiesFor(a.session).linkQuality, 'strained');
  assert.ok(a.display.present(frame));
  assert.equal(a.report().compact, 1);
  time += 350;
  a.take();
  assert.equal(capabilitiesFor(a.session).linkQuality, 'slow');
  assert.equal(a.display.present(frame), false);
  assert.ok(!a.take().includes('a=T'));
  assert.equal(a.report().submitted, 2);
});
