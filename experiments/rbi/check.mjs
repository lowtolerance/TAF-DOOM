// Plays a recorded game, or a level with made-up input, through both halves, and compares every pixel.
// node experiments/rbi/check.mjs games/freedoom1.wad demo1 [tics] [--rate 1440] [--shot 700 out.ppm] [--log out.bin]
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Doom, KEY } from '../../src/engine.js';
import { Host, Library } from '../../src/rbi/host.js';
import { Client } from '../../src/rbi/client.js';

const flags = {}, rest = [];
for (let a = process.argv.slice(2), i = 0; i < a.length; i++) if (a[i].startsWith('--')) { const k = a[i].slice(2), n = k === 'shot' ? 2 : 1; flags[k] = a.slice(i + 1, i + 1 + n); i += n; } else rest.push(a[i]);
const [file, what = 'demo1', limit = 1e9] = rest, wad = new Uint8Array(readFileSync(file)), rate = +(flags.rate?.[0] ?? 0);
// The title screen plays DEMO1. To play another, swap their names in the game file's directory.
if (/^demo[2-9]/i.test(what)) {
  const v = new DataView(wad.buffer), name = n => Uint8Array.from(n.toUpperCase().padEnd(8, '\0'), c => c.charCodeAt(0));
  for (let i = 0, at = v.getInt32(8, true); i < v.getInt32(4, true); i++, at += 16) {
    const n = String.fromCharCode(...wad.subarray(at + 8, at + 16)).replace(/\0.*$/, '');
    if (n === 'DEMO1') wad.set(name(what), at + 8); else if (n === what.toUpperCase()) wad.set(name('DEMO1'), at + 8);
  }
}
const module = new WebAssembly.Module(readFileSync(new URL('../../engine/doom.wasm', import.meta.url)));
const host = new Host({ library: new Library(wad) }), client = new Client();
const demo = /^demo/i.test(what), args = demo ? [] : ['-skill', '4', '-warp', ...what.split(',')];
const doom = new Doom({ module, wad, name: basename(file), args, sound: host.sound, rbi: true });
// The status bar stays, and words are drawn by the game: display(false, 10) is where it starts.
let seed = 7;
const random = n => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0) / 2 ** 32 * n | 0;
const plain = [], sizes = [], parts = {}, late = [], seconds = [];
let frames = 0, wrong = 0, pixels = 0, unready = 0, backlog = 0, ours = 0, theirs = 0, all = 0, started = false, last = 0, drawn = 0, firstReady = null;
for (let tic = 0; tic < +limit && !doom.over; tic++) {
  if (!demo) {
    for (const k of [KEY.up, KEY.left, KEY.right, KEY.fire, KEY.use, KEY.strafeLeft]) if (!random(k === KEY.up ? 12 : 25)) (random(3) ? doom.press(k) : doom.release(k));
    if (doom.state.dead && tic % 40 === 0) doom.hold(KEY.use, 3);
    if (tic % 200 === 150 || tic % 200 === 190) doom.hold(KEY.tab); // the map, now and then
    if (tic % 500 === 300 || tic % 500 === 330) doom.hold(KEY.escape); // and the menu
  }
  const out = tic ? doom.tick() : doom.frames, s = doom.state; // starting up draws, too
  if (s.demo || (!demo && s.playing)) started = true; else if (demo && started) break;
  for (const f of out) {
    const t0 = performance.now(), room = rate ? Math.max(0, rate / 35 * 1.5 - backlog - 24) : Infinity;
    const packet = host.frame(doom, f, room), t1 = performance.now(), { picture, palette } = client.frame(packet), t2 = performance.now();
    ours += t1 - t0; theirs += t2 - t1; frames++; all += packet.length; sizes.push(packet.length);
    for (const [k, t] of Object.entries(host.last.parts)) parts[k] = (parts[k] ?? 0) + t.length / 3;
    backlog = rate ? Math.max(0, backlog + packet.length - rate / 35) : 0;
    late.push(rate ? backlog / rate * 1000 : 0);
    const sec = frames / 35 | 0; seconds[sec] = (seconds[sec] ?? 0) + packet.length;
    let bad = 0, off = 0;
    for (let i = 0; i < 64000; i++) if (picture[i] !== f.pixels[i]) bad++;
    for (let i = 0; i < 256; i++) for (let c = 0; c < 3; c++) if (palette[i * 3 + c] !== f.palette.raw[i * 4 + 2 - c]) { bad += 1e6; i = 256; break; }
    off = bad; plain.push(off / 64000);
    if (!host.last.exact) unready++;
    else { firstReady ??= frames; if (bad) { wrong++; pixels += bad; } }
    if (host.last.parts.fix.length) { drawn++; if (flags.verbose) console.log('fix', frames, tic, host.last.parts.fix.length / 3); }
    if (+flags.shot?.[0] === frames) {
      const ppm = new Uint8Array(64000 * 3); picture.forEach((c, i) => ppm.set(palette.subarray(c * 3, c * 3 + 3), i * 3));
      writeFileSync(flags.shot[1], Buffer.concat([Buffer.from('P6 320 200 255\n'), ppm]));
    }
  }
}
if (doom.over && doom.over !== 'quit') console.log('stopped:', doom.over.message, doom.over.stack?.split('\n')[1]);
const pick = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, a.length * p | 0)], steady = sizes.slice(350);
console.log(JSON.stringify({
  game: basename(file), what, frames, wrongFrames: wrong, wrongPixels: pixels, waitingForArt: unready, firstReady, repairedPixels: host.stats.repaired, repairedFrames: drawn,
  bytesAFrame: +(all / frames).toFixed(1), bytesASecond: Math.round(all / frames * 35), median: pick(sizes, .5), p90: pick(sizes, .9), p99: pick(sizes, .99), max: Math.max(...sizes), totalKB: Math.round(all / 1000),
  firstTenSecondsKB: Math.round(sizes.slice(0, 350).reduce((a, b) => a + b, 0) / 1000), busiestSecond: Math.max(...seconds),
  ...(rate ? { over50ms: +(late.filter(x => x > 50).length / late.length * 100).toFixed(1), worstWaitMs: Math.round(Math.max(...late)), p99WaitMs: Math.round(pick(late, .99)) } : {}),
  offPercent: +(plain.reduce((a, b) => a + b, 0) / plain.length * 100).toFixed(2), offAfterAMinute: +(plain.slice(2100).reduce((a, b) => a + b, 0) / plain.slice(2100).length * 100).toFixed(2),
  hostMs: +(ours / frames).toFixed(2), clientMs: +(theirs / frames).toFixed(2), numbersAFrame: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, +(v / frames).toFixed(2)])),
}));
