// Find the engine and a game file on disk. taf dev and taf start use the default export.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDoom } from './player.js';
import { folderStorage } from './host.js';

let engine;
export const loadEngine = () => engine ??= new WebAssembly.Module(readFileSync(fileURLToPath(new URL('../engine/doom.wasm', import.meta.url))));

/** A game file: a path, or the best one in games/. */
export function loadGame(path) {
  if (!path) {
    const home = fileURLToPath(new URL('../games', import.meta.url)), found = existsSync(home) ? readdirSync(home).filter(f => /\.wad$/i.test(f)) : [];
    const pick = ['freedoom1.wad', 'freedoom2.wad', 'doom.wad', 'doom2.wad', 'doom1.wad'].map(n => found.find(f => f.toLowerCase() === n)).find(Boolean) ?? found[0];
    if (!pick) throw Object.assign(new Error('No game file yet. Run: npm run get-game'), { code: 'NO_GAME' });
    path = join(home, pick);
  }
  const wad = readFileSync(path), kind = wad.subarray(0, 4).toString('latin1');
  if (kind !== 'IWAD') throw new Error(`${basename(path)} is not a complete game file (IWAD).`);
  return { wad, name: basename(path).toLowerCase(), game: /^freedoom/i.test(basename(path)) ? 'freedoom' : 'doom' };
}

export const app = (options = {}) => createDoom({ module: loadEngine(), ...loadGame(options.path), storage: () => folderStorage(options.saves ?? 'saves'), args: options.args });

let ready;
export default function doom(ui) { return (ready ??= app())(ui); }
