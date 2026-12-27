// Serve the browser version: the same app, running in the page on TAF's cell transport.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { loadGame } from './game.js';

const here = p => fileURLToPath(new URL(p, import.meta.url));
const taf = fileURLToPath(new URL('.', import.meta.resolve('@lowtolerance/taf')));
const audio = fileURLToPath(new URL('.', import.meta.resolve('@lowtolerance/taf-audio')));
const TYPES = { css: 'text/css', svg: 'image/svg+xml', html: 'text/html; charset=utf-8', js: 'text/javascript', wasm: 'application/wasm' };

export async function serve({ port, host, path, args = [], sound = true }) {
  // The launcher can also read a caller's local IWAD entirely in the browser.
  // Preserve errors for explicitly requested or unreadable host files.
  let packed, info = { localOnly: true, args, sound };
  try {
    const { wad, name, game } = loadGame(path);
    packed = gzipSync(wad, { level: 6 });
    info = { name, game, args, sound, size: packed.length };
  } catch (error) {
    if (path || error.code !== 'NO_GAME') throw error;
  }
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x').pathname;
    const send = (type, body) => { response.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }); response.end(body); };
    try {
      if (packed && url === '/game.bin') return send('application/octet-stream', packed);
      if (url === '/game.json') return send('application/json', JSON.stringify(info));
      const file = url === '/' ? here('../web/index.html') :
        url === '/style.css' || url === '/stacks.svg' ? here('../web' + url) : url === '/doom.wasm' ? here('../engine/doom.wasm') :
        /^\/app\/[\w-]+\.js$/.test(url) ? here('.' + url.slice(4)) : /^\/taf\/[\w/-]+\.js$/.test(url) ? taf + url.slice(5) : /^\/audio\/[\w/-]+\.js$/.test(url) ? audio + url.slice(7) : /^\/[\w-]+\.js$/.test(url) ? here('../web' + url) : null;
      if (!file) throw 0;
      send(TYPES[file.split('.').at(-1)], await readFile(file));
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((ok, no) => server.once('error', no).listen(port, host, ok));
  console.log(`Doom is at http://${host}:${server.address().port}`);
  return server;
}
