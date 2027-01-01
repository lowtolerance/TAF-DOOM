// The far end of the line: Doom, and the half that turns what it drew into packets. The page gets those packets and nothing else.
import { Doom } from './doom/engine.js';
import { Host, Library } from './doom/rbi/host.js';

let game, library, run = 0, rate = Infinity, send = null;
const get = async url => { const r = await fetch(url); if (!r.ok) throw Error(`Could not load ${url}`); return r; };
async function load() {
  const module = WebAssembly.compile(await (await get('./doom.wasm')).arrayBuffer()), r = await get('./game.bin'), reader = r.body.getReader(), parts = [];
  for (let n = 0; ;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; postMessage({ loaded: n }); }
  const wad = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  game = { module: await module, wad };
  library = new Library(wad);
  postMessage({ ready: true });
}
function play(level) {
  const me = ++run, host = new Host({ library }), doom = new Doom({ ...game, args: ['-skill', '3', '-warp', '1', String(level)], sound: host.sound, rbi: true });
  const line = []; // packets on their way, each with the time its last byte lands
  let free = performance.now(), due = free, first = true, pending = [];
  send = m => {
    if (m.press) doom.press(m.press); else if (m.release) doom.release(m.release); else if (m.turn) doom.mouse(0, m.turn);
  };
  function step() {
    if (me !== run) return;
    const now = performance.now();
    while (line.length && line[0].at <= now) { const { packet, waiting, art } = line.shift(); postMessage({ run: me, packet, waiting, art }, [packet.buffer]); }
    // One tic in flight at a time beyond what the line can take. When it falls behind, the game waits for it.
    if (now >= due && free - now < 120) {
      due = Math.max(due + 1000 / 35, now - 60);
      if (!pending.length) { pending = first ? doom.frames : doom.tick(); first = false; }
      if (doom.over) return postMessage({ run: me, over: doom.over === 'quit' ? '' : doom.over.message });
      // A melt is many frames from one tic. They go out one by one.
      const f = pending.shift();
      if (f) {
        const room = rate === Infinity ? 24000 : Math.max(0, rate / 35 * 1.5 - Math.max(0, free - now) * rate / 1000 - 24), packet = host.frame(doom, f, room);
        free = Math.max(free, now) + packet.length / rate * 1000;
        line.push({ packet, at: free, waiting: host.waiting, art: host.carried });
      }
    }
    setTimeout(step, 3);
  }
  step();
}
onmessage = ({ data: m }) => {
  if (m.play) play(m.play); else if (m.rate) rate = m.rate; else if (m.stop) run++; else send?.(m);
};
load().catch(e => postMessage({ failed: e.message }));
