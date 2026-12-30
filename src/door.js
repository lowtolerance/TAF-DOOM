// Doom as a door for a bulletin board. The board starts this file as a child process and talks to it
// over IPC. One process serves every caller. Solo games get private worlds;
// two or four signed-in callers opting into deathmatch share one world.
//
// From the board, each with the caller's id:
//   { t: 'open', id, cols, rows, saves, display?, idx1?, rgb565?, maxFPS?, colors?, blocks?, sound?, music? }   colors: 16 for classic terminals
//   open.duel = { account, name, size? } from the board instead of saves. Default 2, or 4 with ready.four.
//   Optional open.destination '/doom/match/<id>' or '/doom/match/<id>/four'.
//   Only send after board permission, explicit consent, and ready.destinations.
//   { t: 'textOnly' | 'rgb565', id }    suspend/restore an initial pixel grant
//   { t: 'key', id, key }                a TAF key event, from a terminal that reports presses only
//   { t: 'press', id, name, down, repeat?, ctrl? } a key going down or up, where the terminal can tell
//   { t: 'cancel', id }                  release controls on loss of focus
//   { t: 'resize', id, cols, rows, display? }
//   { t: 'link', id, maxFPS?, display? }            live frame ceiling, from 1 through 60
// display: { encoding, color, maxFPS, reducedMotion? } from the board's TAF session.
//   { t: 'shown', id }                   the last frame was taken. The next one waits for this
//   { t: 'heard', id }                   the caller's terminal answered a probe
//   { t: 'close', id }
// To the board:
//   { t: 'ready', duel: true, four: true, destinations: true }
//   { t: 'frame', id, cols, rows, ch, fg, bg, at }   ch holds code points, 0 for the rest of a wide one
//   { t: 'rgb565', id, cols, rows, width, height, pixels }   one packed Uint16Array, same shown receipt
//   { t: 'probe', id }                   ask the terminal to answer once it has drawn everything so far
//   { t: 'clip', id, clip, rate, data }  a sound, sent before it is first played. 8-bit samples
//   { t: 'play' | 'mix', id, clip, channel, volume, pan }, { t: 'stop', id, channel }
//   { t: 'score', id, song, split, voices, data }   a song, sent before it is first played: its file, then
//                                        from byte split the FM instruments, for TAF's audio engine
//   { t: 'song', id, song, volume }      play it from the start, over and over. volume is 0 to 127
//   { t: 'song-volume', id, volume }, { t: 'song-pause' | 'song-resume' | 'song-stop', id }
//   { t: 'end', id, reason, error? }     'quit', 'left', 'closed' or 'error'
//
// A caller whose frame is not taken for a while is paused, so a sysop breaking in is not fatal.
import { makeCaps } from '@lowtolerance/taf/term/caps';
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { TerminalSession, Disconnected } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { doomSongs } from './audio.js';
import { TICS, W, H } from './engine.js';
import { createDoom } from './player.js';
import { join as joinPath } from 'node:path';
import { createHash } from 'node:crypto';
import { library, picker } from './library.js';
import { loadEngine, loadGame } from './game.js';
import { folderStorage } from './host.js';
import { Keyboard } from './keyboard.js';
import { createDuels } from './duel.js';

const PAUSE_AFTER = 700;

/** Songs go to boards that ask for music. While nobody is looking the game stands still, and so does its song. */
function musicFor(id, lookupSong, send) {
  const sent = new Set();
  let playing = false, volume = 64, paused = false, held = false;
  const still = () => paused || held, set = change => { const was = still(); change(); if (playing && still() !== was) send({ t: still() ? 'song-pause' : 'song-resume', id }); };
  return {
    hold(on) { if (on !== held) set(() => { held = on; }); },
    song(what, lump, value) {
      if (what === 'volume') { volume = value; if (playing) send({ t: 'song-volume', id, volume }); }
      else if (what === 'pause' || what === 'resume') set(() => { paused = what === 'pause'; });
      else if (what === 'stop') { if (playing) send({ t: 'song-stop', id }); playing = paused = false; }
      else {
        const song = lookupSong(lump);
        if (playing && !song) send({ t: 'song-stop', id });
        playing = !!song; paused = false;
        if (!song) return;
        if (!sent.has(lump)) { sent.add(lump); send({ t: 'score', id, song: lump, split: song.split, voices: song.voices, data: song.data }); }
        send({ t: 'song', id, song: lump, volume });
        if (held) send({ t: 'song-pause', id });
      }
    },
  };
}

function soundFor(id, music, send) {
  const sent = new Set();
  return {
    song: music && ((...args) => music.song(...args)),
    play({ id: clip, data, channel, volume, pan }) {
      if (!sent.has(clip)) {
        const d = data(), length = Math.min(d.length - 8, d.readUInt32LE?.(4) ?? (d[4] | d[5] << 8 | d[6] << 16)) - 32;
        if (length < 1) return;
        sent.add(clip); send({ t: 'clip', id, clip, rate: d[2] | d[3] << 8, data: d.slice(24, 24 + length) });
      }
      send({ t: 'play', id, clip, channel, volume, pan });
    },
    adjust: ({ channel, volume, pan }) => send({ t: 'mix', id, channel, volume, pan }),
    stop: channel => send({ t: 'stop', id, channel }),
  };
}

const validFPS = n => Number.isInteger(n) && n >= 1 && n <= 60;
function setBudget(link, { maxFPS, display }) {
  if (validFPS(maxFPS)) link.maxFPS = maxFPS;
  if (validFPS(display?.maxFPS)) {
    link.maxFPS = validFPS(maxFPS) ? Math.min(maxFPS, display.maxFPS) : display.maxFPS;
  }
  if (typeof display?.reducedMotion === 'boolean' || validFPS(display?.maxFPS))
    link.reducedMotion = display.reducedMotion === true;
}

/** One door process, with a separate TAF session and presentation clock per caller. */
export function createDoorServer({ module, game, catalog, defaultPath, send, createApp = createDoom, now = () => performance.now(), observeDuel }) {
  const callers = new Map();
  const join = createDuels({ module, game, now, observe: observeDuel });
  const scores = new WeakMap();

  async function open(request) {
    const { id, cols, rows, saves, display, blocks, sound, music: wanted } = request;
    if (callers.has(id)) return;
    const classic = request.colors === 16 || display?.encoding === 'cp437' || display?.color === 16;
    const caps = makeCaps(display?.encoding === 'cp437' ? 'ansi' : 'web',
      { color: classic ? 16 : display?.color === 256 ? 256 : 'truecolor' });
    const transport = new MemoryTransport({ cols, rows, cells: true, caps });
    const keyboard = new Keyboard();
    let selected = game, menu;
    const lookupSong = lump => {
      if (!scores.has(selected)) scores.set(selected, doomSongs(selected.wad));
      return scores.get(selected)(lump);
    };
    const music = sound && wanted ? musicFor(id, lookupSong, send) : null;
    // Legacy boards don't supply physical display limits. IPC cell size is
    // unrelated to line speed, so retain the original cadence in that case.
    const link = { maxFPS: TICS, busy: false, paused: false, heard: 0, probe: () => send({ t: 'probe', id }) };
    if (classic && request.colors !== 16) link.negotiatedColors = true;
    function updateDisplay(message) {
      setBudget(link, message);
      transport.reducedMotion = link.reducedMotion === true;
      const next = message.display;
      if (!next || request.colors === 16) return;
      if (next.encoding === 'cp437' || next.encoding === 'utf8') caps.encoding = next.encoding;
      if ([16, 256, 'truecolor'].includes(next.color)) caps.color = next.color;
    }
    updateDisplay(request);
    let pauseAt, lost = 0, duel;
    // Both formats share one slot and the same interruption clock. The board
    // owns protocol selection, terminal cleanup and every wire write.
    function submit(message) {
      link.busy = true;
      pauseAt = now() + PAUSE_AFTER;
      send(message);
      return true;
    }
    const granted = request.rgb565 === true && !classic && display?.encoding === 'utf8' &&
      (display.color === 'truecolor' || display.color === 256);
    let enabled = granted;
    const video = granted && Object.freeze({
      get enabled() { return enabled && !transport.closed && caps.encoding !== 'cp437' && caps.color !== 16; },
      presentIndexed: request.idx1 === true ? ({ pixels, palette }, gamma) => {
        if (!video.enabled || link.busy || pixels.length !== W * H || palette.raw.length !== 1024) return false;
        return submit({ t: 'idx1', id, cols: transport.cols, rows: transport.rows,
          width: W, height: H, pixels: Uint8Array.from(pixels), raw: Uint8Array.from(palette.raw), gamma });
      } : undefined,
      present({ pixels, width, height }) {
        if (!video.enabled || link.busy || width !== W || height !== H ||
            !(pixels instanceof Uint16Array) || pixels.length !== W * H) return false;
        // The player reuses its raster while IPC may still be sending it.
        return submit({ t: 'rgb565', id, cols: transport.cols, rows: transport.rows,
          width, height, pixels: pixels.slice() });
      },
    });
    transport.write = grid => {
      if (link.busy) return true;
      const ch = new Uint32Array(grid.ch.length);
      for (let i = 0; i < ch.length; i++) ch[i] = grid.ch[i]?.codePointAt(0) ?? 0;
      return submit({ t: 'frame', id, cols: grid.cols, rows: grid.rows, ch, fg: grid.fg, bg: grid.bg, at: grid.at });
    };
    function clock(time = now()) {
      if (!link.busy || time < pauseAt) return time - lost;
      if (!link.paused) {
        link.paused = true;
        keyboard.reset();
        duel?.cancel();
        music?.hold(true);
      }
      return pauseAt - lost;
    }
    function receive(message) {
      if (transport.closed) return;
      const { t, key } = message;
      if (t === 'shown' && link.busy) {
        // Charge the exact unobserved interval, even if the event loop
        // was busy and the game hasn't sampled its clock since the pause.
        const time = now();
        clock(time);
        if (link.paused) {
          lost += time - pauseAt;
          link.paused = false;
          music?.hold(false);
        }
        link.busy = false;
        menu?.ack();
        duel?.ack();
      } else if (t === 'heard') link.heard++;
      else if (t === 'close') { menu?.close(); duel?.close('closed'); transport.close(); }
      else if (t === 'textOnly' || t === 'rgb565') enabled = granted && t === 'rgb565';
      else if (t === 'link') {
        const { color, encoding } = caps;
        updateDisplay(message);
        if (caps.color !== color || caps.encoding !== encoding) { menu?.resize(); duel?.refresh(); }
      }
      else if (t === 'resize') {
        updateDisplay(message);
        keyboard.reset();
        transport.resize(message.cols, message.rows);
        duel?.cancel();
        menu?.resize();
        duel?.refresh();
      } else if (t === 'cancel') { keyboard.reset(); duel?.cancel(); }
      else if (t === 'motion') {
        clock();
        if (menu || link.paused || !Number.isSafeInteger(message.dx) || Math.abs(message.dx) > 2048) return;
        if (duel) duel.move(message.dx);
        else keyboard.move(message.dx);
      }
      else if (t === 'press' || t === 'key') {
        clock();
        // Ignore gameplay during an interruption, but always let a caller leave.
        const input = t === 'press' ? message : key;
        const name = input?.name === 'char' ? input.ch : input?.name;
        if (menu) {
          if (t === 'key' || (message.down === true && !message.repeat)) menu.key(name, input?.ctrl);
          return;
        }
        if (duel) {
          if (t === 'key' || typeof message.down === 'boolean' && !message.repeat)
            duel.key(name, t === 'press' ? message.down : undefined, input?.ctrl === true);
          return;
        }
        if (link.paused && name !== 'f12' && !(input?.ctrl === true && name === 'x')) return;
        if (t === 'press') keyboard.event(name, message.down, message.repeat === true, message.ctrl === true);
        else transport.send(key);
      }
    }
    callers.set(id, receive);
    let end;
    try {
      if (request.duel !== undefined) {
        duel = join({ duel: request.duel, destination: request.destination, transport, video, classic: request.colors === 16, blocks, link, sampleClock: clock });
        end = await duel.promise;
      } else {
        if (request.destination != null && request.destination !== '/doom')
          throw new Error('A match link requires explicit deathmatch admission.');
        let saveRoot = saves;
        const files = catalog?.();
        if (files) {
          let path = files[0];
          if (files.length > 1) {
            menu = picker(files, transport, link, request.colors === 16);
            path = await menu.promise;
            menu = undefined;
            if (!path || transport.closed) {
              send({ t: 'end', id, reason: transport.closed ? 'closed' : 'left' });
              return;
            }
          }
          if (!path) throw new Error('No complete IWAD installed.');
          selected = path === defaultPath ? game : loadGame(path);
          if (selected.name !== game.name) {
            const slot = createHash('sha256').update(selected.name).digest('hex');
            saveRoot = joinPath(saves, 'wads', slot);
          }
        }
        const services = { keyboard, link, blocks, ...(video && { display: video }),
          ...(classic && { colors: 16 }), ...(sound && { sound: soundFor(id, music, send) }) };
        const app = createApp({ module, ...selected, storage: folderStorage(saveRoot), clock });
        end = await runApp(new TerminalSession(transport), app, services);
      }
    } catch (error) {
      end = error instanceof Disconnected ? { reason: 'closed' } : { reason: 'error', error };
    } finally {
      callers.delete(id);
      transport.close();
    }
    send({ t: 'end', id, reason: end.reason, ...(end.error && { error: String(end.error.message) }) });
  }

  return message => {
    const id = message?.id;
    if (!Number.isSafeInteger(id) && !(typeof id === 'string' && id)) return;
    if (message.t === 'open') return open(message);
    callers.get(id)?.(message);
  };
}

if (process.send && import.meta.main !== false) {
  const send = message => { if (process.connected) process.send(message, () => {}); };
  const module = loadEngine(), first = library()[0];
  if (!first) throw new Error('No complete IWAD installed.');
  const game = loadGame(first);
  process.on('message', createDoorServer({ module, game, catalog: library, defaultPath: first, send }));
  process.on('disconnect', () => process.exit()); // the board is gone
  send({ t: 'ready', duel: true, four: true, destinations: true });
}
