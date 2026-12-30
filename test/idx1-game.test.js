import test from 'node:test';
import assert from 'node:assert/strict';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { makeCaps } from '@lowtolerance/taf/term/caps';
import { createDoom, play, memoryStorage } from '../src/index.js';
import { loadEngine, loadGame } from '../src/game.js';
test('WASM gameplay sends IDX1 after automatic Relay detection', async () => {
  const t=new MemoryTransport({cols:80,rows:25,caps:makeCaps('modern')});
  let frames=0;
  t.write=b=>{
   const s=Buffer.from(b).toString('latin1');
   const id=s.match(/_Gi=(\d+),s=1/);
   const reply=(s.includes('[>0q')?'\x1bP>|TAF Relay Native IDX1\x1b\\\x1b[6;16;8t':'')+
   (id?'\x1b_Gi='+id[1]+';OK\x1b\\':'')+(s.includes('[c')?'\x1b[?62;4;22c':'')+(s.includes('[5n')?'\x1b[0n':'');
   if(reply)setImmediate(()=>t.send(Buffer.from(reply)));
   if(s.includes('f=1001,'))frames++;
   return true;
  };
  setTimeout(()=>t.send(Buffer.from('\x18')),2400);
  await play(t,createDoom({module:loadEngine(),...loadGame(),args:['-warp','1','1'],storage:memoryStorage()}),{detect:true,graphics:'auto'});
  assert.ok(frames > 0);
});
