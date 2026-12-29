import {graphicsMode} from '@lowtolerance/taf/term/bitmap';
import { closeSync, fstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Screen } from '@lowtolerance/taf/term/screen';
import { inks, panel } from './text.js';

const home = fileURLToPath(new URL('../games', import.meta.url));
const priority = ['freedoom1.wad', 'freedoom2.wad', 'doom.wad', 'doom2.wad', 'doom1.wad'];
const rank = name => priority.indexOf(name.toLowerCase()) + 1 || 99;

// Read only the header while browsing. Ignore incomplete uploads and add-ons.
function complete(path) {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(12);
    if (readSync(fd, header) !== 12 || header.toString('latin1', 0, 4) !== 'IWAD') return false;
    const count = header.readUInt32LE(4), start = header.readUInt32LE(8);
    return count > 0 && start >= 12 && start + count * 16 <= fstatSync(fd).size;
  } finally { closeSync(fd); }
}

export function library(root = process.env.DOOM_WAD_DIR || home, preferred = process.env.DOOM_WAD) {
  const files = [];
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.wad$/i.test(entry.name)) continue;
      const path = resolve(root, entry.name);
      try { if (complete(path)) files.push(path); } catch { /* upload moved */ }
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const first = preferred && resolve(preferred);
  if (first && !files.includes(first) && complete(first)) files.push(first);
  return files.sort((a, b) => Number(b === first) - Number(a === first) ||
    rank(basename(a)) - rank(basename(b)) || a.localeCompare(b));
}

export function picker(files, transport, link, forced) {
  let index = 0, dirty = true, done = false;
  const { promise, resolve: finish } = Promise.withResolvers();
  function draw() {
    if (!dirty || link.busy || done) return;
    dirty = false;
    const classic = forced || transport.caps?.encoding === 'cp437' || transport.caps?.color === 16;
    const s = new Screen(transport.cols, transport.rows), ink = inks(classic, {...transport.caps, graphicsMode:graphicsMode(transport.caps,'auto')});
    s.clear({ bg: ink.dark, fg: ink.text });
    s.hideCursor();
    panel(s, [
      { title: true, text: 'DOOM  /  Choose WAD' }, { title: true, text: '' },
      ...files.map((path, i) => ({ on: i === index,
        text: (i < 9 ? (i + 1) + '. ' : '   ') + basename(path).replace(/[\p{Cc}\p{Cf}]/gu, '?') })),
    ], ink, { classic, wide: 54, foot: s.cols < 40 ? 'Enter play  Esc exit' : 'Up/Down   Enter play   Esc exit' });
    transport.write(s);
  }
  function select(path) {
    done = true;
    finish(path);
  }
  function key(name, ctrl) {
    if (done) return;
    if (['f12','escape','q'].includes(name) || (ctrl && name === 'x')) return select();
    if (name === 'enter') return select(files[index]);
    if (/^[1-9]$/.test(name) && files[name - 1]) return select(files[name - 1]);
    if (name === 'up' || name === 'w') index = (index + files.length - 1) % files.length;
    else if (name === 'down' || name === 's') index = (index + 1) % files.length;
    else return;
    dirty = true;
    draw();
  }
  draw();
  return { promise, key, close: () => select(), ack: draw, resize() { dirty = true; draw(); } };
}
