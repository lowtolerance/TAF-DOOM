import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { inflateSync } from 'node:zlib';
import { detectIndexed, indexedStream } from '../src/indexed.js';

test('require a complete version response and remove listener', async () => {
  const t = new EventEmitter();
  for (const [s, expected] of [['IDX1',false],['\x1bP>|Relay IDX10\x1b\\',false],['\x1bP>|Relay IDX1\x1b\\',true]]) {
    assert.equal(await detectIndexed(t, async () => {
      assert.equal(t.listenerCount("data"), 0);
      await Promise.resolve();
      for (const c of s) t.emit('data', Buffer.from(c));
    }),expected);
    assert.equal(t.listenerCount('data'),0);
  }
});

test('preserve indices, commit accepted frames only and key after resize', () => {
  let body, accept = true;
  const session = {cols:80,rows:25,bitmapReady:true,control(){},tryBitmap(bytes){
    body = inflateSync(Buffer.from([...bytes.toString().matchAll(/;([A-Za-z0-9+/=]+)\x1b\\/g)].map(m=>m[1]).join(''),'base64'));
    return accept;
  }};
  const s = indexedStream(session);
  const frame = {pixels:Buffer.alloc(64000,17),palette:{raw:Buffer.alloc(1024)}};
  frame.palette.raw.set([1,2,3,0]);
  assert.ok(s.send(frame,1));
  assert.deepEqual([...body.subarray(0,4)],[0,3,2,1]);
  assert.deepEqual(body.subarray(769),frame.pixels);
  frame.palette.raw[0]++;
  accept = false;
  assert.equal(s.send(frame,1),false);
  accept = true;
  assert.ok(s.send(frame,1));
  assert.deepEqual([...body.subarray(0,2)],[1,1]);
  session.cols++;
  assert.ok(s.send(frame,1));
  assert.equal(body[0],0);
  session.bitmapReady = false;
  assert.equal(s.send(frame,1),false);
});
