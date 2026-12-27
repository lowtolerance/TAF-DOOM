// Read only the file the caller chose. No file path, name or game data goes
// to the host. Validate the directory before the audio bank or WASM sees it.
const LIMIT = 64 * 1024 * 1024;

export async function localGame(file) {
  if (!file || !/^[a-z\d][a-z\d _.()+-]{0,95}\.wad$/i.test(file.name))
    throw new Error('Choose a .wad file with a simple filename such as game.wad.');
  if (file.size > LIMIT) throw new Error('Choose an IWAD up to 64 MiB.');
  const wad = new Uint8Array(await file.arrayBuffer()), view = new DataView(wad.buffer);
  if (wad.length < 12 || view.getUint32(0) !== 0x49574144) throw new Error('Choose a full game (IWAD). Add-on files need a base game.');
  const count = view.getUint32(4, true), start = view.getUint32(8, true);
  if (!count || count > 65536 || start < 12 || start + count * 16 > wad.length)
    throw new Error('The IWAD directory is incomplete or too large.');
  let map = false;
  const decode = new TextDecoder('ascii');
  for (let at = start; at < start + count * 16; at += 16) {
    const pos = view.getUint32(at, true), size = view.getUint32(at + 4, true);
    if (size && pos + size > wad.length) throw new Error('The IWAD contains an incomplete entry.');
    if (!map) map = /^(?:E\dM\d|MAP\d\d)\0/i.test(decode.decode(wad.subarray(at + 8, at + 16)));
  }
  if (!map) throw new Error('No playable maps found in this IWAD.');
  const name = file.name.toLowerCase();
  return { name, wad, game: name.startsWith('freedoom') ? 'freedoom' : 'doom',
    scope: 'local:' + name + ':' + wad.length + ':' + file.lastModified + ':' };
}

// Keep the legacy server saves intact and each local file in a separate
// namespace. In private browsing, the in-memory copy survives a replay.
export function gameStorage(scope = '', saved = new Map()) {
  const prefix = 'taf-doom:' + scope;
  return {
    read(name) {
      if (saved.has(name)) return saved.get(name);
      try {
        const t = localStorage.getItem(prefix + name);
        return t ? Uint8Array.from(atob(t), c => c.charCodeAt(0)) : null;
      } catch { return null; }
    },
    write(name, bytes) {
      saved.set(name, bytes);
      try {
        let t = '';
        for (const b of bytes) t += String.fromCharCode(b);
        localStorage.setItem(prefix + name, btoa(t));
      } catch { /* Private mode or quota reached. */ }
    },
    remove(name) {
      saved.delete(name);
      try { localStorage.removeItem(prefix + name); } catch {}
    },
  };
}

// Use the panel's device pixels, so high-DPI phones get the largest whole
// multiplier that fits. With less than 320 × 200, fall back to a native fit.
export function integerWidth(width, height, ratio) {
  const multiple = Math.floor(Math.min(width / 320, height / 200) * ratio);
  return multiple > 0 ? 320 * multiple / ratio : null;
}
