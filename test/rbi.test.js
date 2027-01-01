// Render by instruction. No game file needed: a small made-up room, and the coders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { squash, unsquash } from '../src/rbi/squash.js';
import { Out, Packet, Listener, Writer, Same, squeeze, unsqueeze } from '../src/rbi/wire.js';
import { Client } from '../src/rbi/client.js';
import { tablesMatch } from '../src/rbi/rooms.js';

let seed = 1;
const random = n => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0) / 2 ** 32 * n | 0;

test('angle tables are the ones Doom uses', () => assert.ok(tablesMatch));

test('squash gives back any bytes', () => {
  for (const n of [0, 1, 13, 4096]) for (const range of [1, 4, 256]) {
    const d = Uint8Array.from({ length: n }, () => random(range));
    assert.deepEqual(unsquash(squash(d, 64), n), d);
  }
});

test('named numbers come back in order, packet after packet', () => {
  const w = new Writer(), l = new Listener();
  for (let p = 0; p < 200; p++) {
    const o = new Out(), want = [];
    for (let i = random(12); i--;) {
      const n = [random(3), random(300), random(2 ** 31), 2 ** 32 + random(99)][random(4)];
      o.at('a').u(n); o.v(-n); o.byte(n & 255); o.at('b').u(5); want.push(n);
    }
    const r = new Packet(l, w.packet(o.t));
    for (const n of want) { assert.equal(r.at('a').u(), n); assert.equal(r.v() + 0, 0 - n); assert.equal(r.byte(), n & 255); assert.equal(r.at('b').u(), 5); }
    assert.ok(r.done);
  }
});

test('a frame with nothing new settles at no bytes', () => {
  const w = new Writer(); let last;
  for (let i = 0; i < 60; i++) last = w.packet([0, 'has0', 0]);
  assert.equal(last.length, 0);
});

test('sounds come back close', () => {
  const s = Uint8Array.from({ length: 4000 }, (_, i) => 128 + 90 * Math.sin(i / 9)), b = unsqueeze(squeeze(s), 4000);
  assert.ok(Math.sqrt(s.reduce((a, v, i) => a + (v - b[i]) ** 2, 0) / 4000) < 4);
});

test('damaged packets are refused or ignored, and never hang', () => {
  const start = performance.now();
  for (let i = 0; i < 1500; i++) {
    const c = new Client();
    try { for (let k = 0; k < 4; k++) c.frame(Uint8Array.from({ length: random(300) }, () => random(256))); } catch (e) { assert.ok(e instanceof Error); }
  }
  assert.ok(performance.now() - start < 60000);
});
