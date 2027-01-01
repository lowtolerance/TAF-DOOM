// Run the Doom engine (engine/doom.wasm). Uses no Node or browser APIs, so it works in both.
// Each Doom has its own memory. The game file is read through the host, so callers share one copy.
export const W = 320, H = 200;
export const TICS = 35; // game steps in a second

/** Key codes the engine understands. Anything else is a plain ASCII character. */
export const KEY = {
  right: 0xae, left: 0xac, up: 0xad, down: 0xaf, strafeLeft: 0xa0, strafeRight: 0xa1, use: 0xa2, fire: 0xa3,
  escape: 27, enter: 13, tab: 9, backspace: 127, shift: 0xb6, pause: 0xff, minus: 45, equals: 61,
  f1: 0xbb, f2: 0xbc, f3: 0xbd, f4: 0xbe, f5: 0xbf, f6: 0xc0, f7: 0xc1, f8: 0xc2, f9: 0xc3, f10: 0xc4, f11: 0xd7, f12: 0xd8,
};
export const LEVEL = 0, INTERMISSION = 1, FINALE = 2, TITLE = 3;
export const TEXT = { text: 0, label: 1, cursor: 2, thermo: 3, field: 4, hud: 5, story: 6 };

const SONG = ['stop', 'play', 'pause', 'resume', 'volume'];
const LINE = 640, latin = new TextDecoder('latin1'), utf8 = new TextEncoder();
const BADF = 8, NOENT = 44, NOSYS = 52, OK = 0;

class Exit extends Error { constructor(code) { super('exit'); this.code = code; } }

/** A few files in memory, enough for saved games and settings. */
function files(storage, memory, log, game) {
  const open = new Map(), staged = new Map();
  let next = 4;
  const u8 = () => new Uint8Array(memory().buffer), view = () => new DataView(memory().buffer);
  const name = (ptr, len) => latin.decode(u8().slice(ptr, ptr + len)).replace(/^(\.?\/)+/, '');
  // Doom only checks that its game file exists. It reads it through taf.read.
  const load = n => n === game ? new Uint8Array(0) : staged.get(n) ?? storage?.read(n) ?? null;
  const stat = (at, type, size) => { u8().fill(0, at, at + 64); view().setUint8(at + 16, type); view().setBigUint64(at + 32, BigInt(size), true); };
  const spans = (ptr, n) => Array.from({ length: n }, (_, i) => [view().getUint32(ptr + 8 * i, true), view().getUint32(ptr + 8 * i + 4, true)]);
  return {
    path_open(dir, look, ptr, len, flags, rights, inherit, fdflags, out) {
      const path = name(ptr, len), old = load(path);
      if (!old && !(flags & 1)) return NOENT;
      const file = { path, data: old && !(flags & 8) ? old : new Uint8Array(0), at: 0, dirty: !old || !!(flags & 8) };
      open.set(next, file); view().setUint32(out, next++, true);
      return OK;
    },
    fd_close(fd) {
      const f = open.get(fd);
      if (!f) return BADF;
      if (f.dirty) { if (/^temp/.test(f.path)) staged.set(f.path, f.data); else storage?.write(f.path, f.data); }
      open.delete(fd);
      return OK;
    },
    fd_read(fd, ptr, n, out) {
      const f = open.get(fd);
      if (!f) return BADF;
      let done = 0;
      for (const [to, len] of spans(ptr, n)) {
        const part = f.data.subarray(f.at, f.at + len);
        u8().set(part, to); f.at += part.length; done += part.length;
      }
      view().setUint32(out, done, true);
      return OK;
    },
    fd_write(fd, ptr, n, out) {
      let done = 0;
      const f = open.get(fd);
      if (!f && fd !== 1 && fd !== 2) return BADF;
      for (const [from, len] of spans(ptr, n)) {
        const part = u8().slice(from, from + len);
        done += len;
        if (!f) { log(latin.decode(part)); continue; }
        if (f.at + len > f.data.length) { const more = new Uint8Array(f.at + len); more.set(f.data); f.data = more; }
        f.data.set(part, f.at); f.at += len; f.dirty = true;
      }
      view().setUint32(out, done, true);
      return OK;
    },
    fd_seek(fd, offset, whence, out) {
      const f = open.get(fd);
      if (!f) return BADF;
      f.at = Number(offset) + (whence === 1 ? f.at : whence === 2 ? f.data.length : 0);
      view().setBigUint64(out, BigInt(f.at), true);
      return OK;
    },
    fd_fdstat_get(fd, at) {
      u8().fill(0, at, at + 24); view().setUint8(at, fd === 3 ? 3 : open.has(fd) ? 4 : 2);
      view().setBigUint64(at + 8, 0x1fffffffn, true); view().setBigUint64(at + 16, 0x1fffffffn, true);
      return OK;
    },
    fd_filestat_get(fd, at) { const f = open.get(fd); if (!f) return BADF; stat(at, 4, f.data.length); return OK; },
    fd_prestat_get(fd, at) { if (fd !== 3) return BADF; view().setUint32(at, 0, true); view().setUint32(at + 4, 1, true); return OK; },
    fd_prestat_dir_name(fd, ptr) { u8()[ptr] = 47; return OK; },
    path_filestat_get(fd, flags, ptr, len, at) { const f = load(name(ptr, len)); if (!f) return NOENT; stat(at, 4, f.length); return OK; },
    path_unlink_file(fd, ptr, len) { const n = name(ptr, len); if (!load(n)) return NOENT; staged.delete(n); storage?.remove?.(n); return OK; },
    path_rename(fd, a, an, fd2, b, bn) {
      const from = name(a, an), data = load(from);
      if (!data) return NOENT;
      staged.delete(from); storage?.write(name(b, bn), data);
      return OK;
    },
    path_create_directory: () => OK, path_remove_directory: () => OK, fd_fdstat_set_flags: () => OK,
  };
}

/** Keep saved games in memory. A host can pass any { read(name), write(name, bytes), remove(name) }. */
export function memoryStorage(map = new Map()) {
  return { map, read: n => map.get(n) ?? null, write: (n, b) => { map.set(n, b); }, remove: n => { map.delete(n); } };
}

export class Doom {
  #active = new Set();
  #x; #module; #queue = []; #held = new Map(); #log = '';
  over = null; // why the game ended: 'quit', or an Error
  frames = [];

  /**
   * module: a compiled WebAssembly.Module. wad: the game file, as bytes. name: its file name, which
   * tells Doom which game it is. sound: play({ id, data, channel, volume, pan }), adjust, stop(channel)
   * and song(what, lump, value), where what is 'stop', 'play', 'pause', 'resume' or 'volume'.
   */
  constructor({ module, wad, name = 'freedoom1.wad', storage = memoryStorage(), args = [], sound = null, rbi = false }) {
    const memory = () => this.#x.memory, bytes = (p, n) => new Uint8Array(memory().buffer, p, n);
    const wasi = files(storage, memory, s => { this.#log = (this.#log + s).slice(-2000); }, name);
    const imports = { taf: {
      size: () => wad.length,
      read: (offset, to, n) => { const part = wad.subarray(offset, offset + n); bytes(to, n).set(part); return part.length; },
      sound: (id, p, n, channel, volume, pan) => id < 0 ? sound?.adjust?.({ channel, volume, pan }) :
        sound?.play({ id, data: () => bytes(p, n).slice(), channel, volume, pan }),
      stop: channel => sound?.stop(channel),
      song: (what, lump, value) => sound?.song?.(SONG[what], lump, value),
      frame: (pixels, palette, lines, n) => { this.frames.push({ pixels: bytes(pixels, W * H).slice(), palette: this.#palette(bytes(palette, 1024)), lines: this.#lines(lines, n), ...(rbi ? { log: this.#log32() } : {}) }); },
    }, wasi_snapshot_preview1: {} };
    for (const { module: from, name: fn } of WebAssembly.Module.imports(module)) if (from.startsWith('wasi'))
      imports[from][fn] = fn === 'proc_exit' ? code => { throw new Exit(code); } : wasi[fn] ?? (() => NOSYS);
    this.#x = new WebAssembly.Instance(module, imports).exports;
    this.#x._initialize();
    for (const arg of ['doom', '-iwad', name, ...args]) {
      const text = utf8.encode(String(arg));
      bytes(this.#x.taf_arg(text.length), text.length).set(text);
    }
    if (rbi) this.#x.taf_rbi(1);
    this.#run(() => this.#x.taf_start());
  }
  // What the frame drew, as numbers. See engine/doom/taf_rbi.c.
  #log32() { const n = this.#x.taf_rbi_count(); return new Int32Array(this.#x.memory.buffer, this.#x.taf_rbi_log(), n).slice(); }
  /** Parts of the level and textures, for render by instruction. what: node, sub, size, texture or moved. */
  part(what, i) { const n = this.#x['taf_rbi_' + what](i); return new Int32Array(this.#x.memory.buffer, this.#x.taf_rbi_out(), n).slice(); }
  bytes(at, n) { return new Uint8Array(this.#x.memory.buffer, at, n).slice(); }
  ints(at, n) { return new Int32Array(this.#x.memory.buffer, at, n); }

  #lastPalette = null;
  #palette(raw) { // b, g, r, unused -> one shared array until the colors change
    const old = this.#lastPalette;
    if (old) { let same = true; for (let i = 0; i < 1024 && same; i++) same = raw[i] === old.raw[i]; if (same) return old; }
    return this.#lastPalette = { raw: raw.slice() };
  }
  #lines(ptr, n) {
    const out = [];
    if (!n) return out;
    const v = new DataView(this.#x.memory.buffer), b = new Uint8Array(this.#x.memory.buffer);
    for (let i = 0; i < n; i++, ptr += LINE) {
      const [kind, x, y, a, c] = [0, 4, 8, 12, 16].map(o => v.getInt32(ptr + o, true)), end = b.indexOf(0, ptr + 20);
      out.push({ kind, x, y, a, b: c, text: latin.decode(b.slice(ptr + 20, end)) });
    }
    return out;
  }
  #run(fn) {
    if (this.over) return;
    try { fn(); } catch (error) {
      if (!(error instanceof Exit)) this.over = error;
      else this.over = error.code ? new Error(this.#log.trim().split('\n').at(-1) || 'Doom stopped') : 'quit';
    }
  }

  /** Move the game on by one tic. Returns its frames: usually one, more for a screen melt. */
  tick() {
    this.frames = [];
    this.#run(() => {
      for (const [pressed, key] of this.#queue.splice(0)) {
        this.#x.taf_key(pressed, key);
        if (pressed) this.#active.add(key); else this.#active.delete(key);
      }
      this.#x.taf_tick();
    });
    for (const [key, left] of this.#held) if (left <= 1) { this.#held.delete(key); this.#queue.push([0, key]); } else this.#held.set(key, left - 1);
    return this.frames;
  }
  press(key) { this.#held.delete(key); this.#queue.push([1, key]); }
  release(key) { this.#held.delete(key); this.#queue.push([0, key]); }
  /** Press a key and let go after some tics, for terminals that never report a release. */
  hold(key, tics = 2) { if (!this.#held.has(key)) this.#queue.push([1, key]); this.#held.set(key, tics); }
  letGo() { for (const key of this.#held.keys()) this.#queue.push([0, key]); this.#held.clear(); }
  // Drop unapplied commands on interruption. Only release inputs the
  // engine has already seen, including a release pending on the next tic.
  cancelKeys() {
    this.#queue = Array.from(this.#active, key => [0, key]);
    this.#held.clear();
  }
  holding(key) { return this.#held.has(key); }
  mouse(buttons, dx, dy = 0) { this.#run(() => this.#x.taf_mouse(buttons, dx, dy)); }
  /** text: hand menus and messages over as text. blocks: 10 keeps the status bar, 11 is full view. */
  display(text, blocks) { this.#run(() => this.#x.taf_display(text ? 1 : 0, blocks)); }

  get state() { return this.#readState(this.#x.taf_state()); }

  // Host-only deathmatch entry points. Each seat keeps its original index
  // even after departures. Rendering a view never advances the game clock.
  #checkSeat(seat) {
    if (this.over) throw this.over;
    const seats = this.#x.taf_duel_seats?.() ?? 2;
    if (!seats) throw new Error('Deathmatch was not initialized');
    if (!Number.isInteger(seat) || seat < 0 || seat >= seats) throw new RangeError('Invalid deathmatch seat');
    return seats;
  }
  duelTick(first, second, third = 0, fourth = 0) {
    let active;
    this.#run(() => { active = !!this.#x.taf_duel_tick(first, second, third, fourth); });
    if (this.over) throw this.over;
    return active;
  }
  duelLeave(seat) {
    this.#checkSeat(seat);
    return !!this.#x.taf_duel_leave(seat);
  }
  duelView(seat) {
    this.#checkSeat(seat);
    this.frames = [];
    this.#run(() => this.#x.taf_duel_render(seat));
    if (this.over) throw this.over;
    return this.frames.at(-1);
  }
  duelState(seat) {
    const seats = this.#checkSeat(seat);
    const pointer = this.#x.taf_duel_state(seat);
    if (!pointer) throw new Error('Deathmatch was not initialized');
    return this.#readState(pointer, seats);
  }
  #readState(pointer, seats = 0) {
    const s = new Int32Array(this.#x.memory.buffer, pointer, seats === 4 ? 53 : 48);
    let i = 0;
    const n = () => s[i++], list = count => Array.from({ length: count }, n);
    const o = {
      screen: n(), menu: !!n(), paused: !!n(), map: !!n(), demo: !!n(), playing: !!n(), episode: n(), level: n(), skill: n(), seconds: n(),
      health: n(), armor: n(), armorType: n(), weapon: n(), ammo: n(), dead: n() === 1, hurt: n(),
      kills: n(), totalKills: n(), items: n(), totalItems: n(), secrets: n(), totalSecrets: n(), keys: n(), weapons: n(),
    };
    const ammo = list(8);
    o.supply = [0, 1, 2, 3].map(k => [ammo[2 * k], ammo[2 * k + 1]]);
    [o.percentKills, o.percentItems, o.percentSecrets, o.time, o.par] = list(5);
    o.typing = !!n(); o.commercial = !!n(); o.tally = n() === 0; o.x = n(); o.y = n(); o.angle = n();
    if (seats) { o.frags = s[44]; o.rivalFrags = s[45]; o.tic = s[46]; }
    if (seats === 4) { o.scores = Array.from(s.subarray(48, 52)); o.active = !!s[52]; }
    return o;
  }
  get log() { return this.#log; }
}
