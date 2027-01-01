// Puts the page together in a folder, with episode one of Freedoom. node experiments/rbi/page/build.mjs games/freedoom1.wad out/
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
const [file, out] = process.argv.slice(2), root = new URL('../../../', import.meta.url), at = p => new URL(p, root);
mkdirSync(out + '/doom/rbi', { recursive: true });
for (const f of ['index.html', 'server.js', 'sound.js']) copyFileSync(new URL(f, import.meta.url), `${out}/${f}`);
copyFileSync(at('src/engine.js'), out + '/doom/engine.js');
for (const f of ['wire', 'squash', 'rooms', 'client', 'host']) copyFileSync(at(`src/rbi/${f}.js`), `${out}/doom/rbi/${f}.js`);
copyFileSync(at('engine/doom.wasm'), out + '/doom.wasm');
for (const f of ['bank.js', 'mixer.js', 'synth.js', 'sample.js', 'stream.js', 'fm', 'tracker', 'web/worklet.js', 'web/engine.js', 'web/unlock.js']) cpSync(at('node_modules/@lowtolerance/taf-audio/src/' + f), `${out}/audio/${f}`, { recursive: true });
// Keep every lump's place, and empty the levels and songs of the other episodes.
const wad = readFileSync(file), dir = wad.readInt32LE(8), lumps = []; let other = false;
for (let i = 0; i < wad.readInt32LE(4); i++) {
  const d = dir + i * 16, name = wad.toString('latin1', d + 8, d + 16).replace(/\0.*$/, ''), start = wad.readInt32LE(d), size = wad.readInt32LE(d + 4);
  if (/^E\dM\d$/.test(name)) other = name[1] !== '1'; else if (!/^(THINGS|LINEDEFS|SIDEDEFS|VERTEXES|SEGS|SSECTORS|NODES|SECTORS|REJECT|BLOCKMAP)$/.test(name)) other = false;
  lumps.push([name, other || /^D_E[234]/.test(name) || /^DEMO/.test(name) ? Buffer.alloc(0) : wad.subarray(start, start + size)]);
}
const head = Buffer.from(wad.subarray(0, 12)), list = Buffer.alloc(lumps.length * 16); let pos = 12;
lumps.forEach(([name, d], i) => { list.writeInt32LE(pos, i * 16); list.writeInt32LE(d.length, i * 16 + 4); list.write(name, i * 16 + 8, 'latin1'); pos += d.length; });
head.writeInt32LE(pos, 8);
const small = Buffer.concat([head, ...lumps.map(l => l[1]), list]), z = deflateSync(small, { level: 9 });
writeFileSync(out + '/game.bin', z);
copyFileSync(new URL('freedoom-COPYING.txt', new URL(file, `file://${process.cwd()}/`)), out + '/game-license.txt');
console.log('game', small.length, 'packed', z.length);
