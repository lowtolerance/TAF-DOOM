// Doom as a door for a bulletin board. The board starts this file as a child process and talks to it
// over IPC. One process serves every caller, so they share one copy of the game file, and nothing
// that happens here can slow down or stop the board.
//
// From the board, each with the caller's id:
//   { t: 'open', id, cols, rows, saves, maxFPS?, colors?, blocks?, sound?, music? }   colors: 16 for classic terminals
//   { t: 'key', id, key }                a TAF key event, from a terminal that reports presses only
//   { t: 'press', id, name, down }       a key going down or up, where the terminal can tell
//   { t: 'resize', id, cols, rows }
//   { t: 'shown', id }                   the last frame was taken. The next one waits for this
//   { t: 'heard', id }                   the caller's terminal answered a probe
//   { t: 'close', id }
// To the board:
//   { t: 'ready' }
//   { t: 'frame', id, cols, rows, ch, fg, bg, at }   ch holds code points, 0 for the rest of a wide one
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
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { TerminalSession, Disconnected } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { doomSongs } from './audio.js';
import { createDoom } from './player.js';
import { loadEngine, loadGame } from './game.js';
import { folderStorage } from './host.js';
import { Keyboard } from './keyboard.js';

const PAUSE_AFTER = 700;
const callers = new Map(), module = loadEngine(), game = loadGame(process.env.DOOM_WAD || undefined);
const send = message => { if (process.connected) process.send(message, () => {}); };

let songs;
/** Songs go to boards that ask for music. While nobody is looking the game stands still, and so does its song. */
function musicFor(id) {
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
        const song = (songs ??= doomSongs(game.wad))(lump);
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

function soundFor(id, music) {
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

async function open({ id, cols, rows, saves, maxFPS, colors, blocks, sound, music: wanted }) {
  if (callers.has(id)) return;
  const transport = new MemoryTransport({ cols, rows, cells: true }), keyboard = new Keyboard();
  // The in-process cell grid is IPC, not the physical display. Without
  // a board-supplied limit keep the original door cadence and shown ACKs.
  const link = { maxFPS: Number.isInteger(maxFPS) && maxFPS >= 1 && maxFPS <= 60 ? maxFPS : 35, busy: false, heard: 0, since: 0, probe: () => send({ t: 'probe', id }) };
  transport.write = grid => {
    const ch = Uint32Array.from(grid.ch, c => c ? c.codePointAt(0) : 0);
    link.busy = true; link.since = performance.now();
    send({ t: 'frame', id, cols: grid.cols, rows: grid.rows, ch, fg: grid.fg, bg: grid.bg, at: grid.at });
    return true;
  };
  // Time stands still while nobody is looking.
  let lost = 0, seen = performance.now();
  const music = sound && wanted ? musicFor(id) : null;
  const clock = () => {
    const now = performance.now(), unseen = link.busy && now - link.since > PAUSE_AFTER;
    if (unseen) lost += now - seen;
    music?.hold(unseen);
    seen = now;
    return now - lost;
  };
  callers.set(id, { transport, keyboard, link });
  const services = { keyboard, link, blocks, ...(colors && { colors }), ...(sound && { sound: soundFor(id, music) }) };
  let end;
  try { end = await runApp(new TerminalSession(transport), createDoom({ module, ...game, storage: folderStorage(saves), clock }), services); }
  catch (error) { end = error instanceof Disconnected ? { reason: 'closed' } : { reason: 'error', error }; }
  callers.delete(id); transport.close();
  send({ t: 'end', id, reason: end.reason, ...(end.error && { error: String(end.error.message) }) });
}

process.on('message', message => {
  if (message.t === 'open') return void open(message);
  const caller = callers.get(message.id);
  if (!caller) return;
  const { transport, keyboard, link } = caller;
  if (message.t === 'key') transport.send(message.key);
  else if (message.t === 'press') keyboard.event(message.name, message.down);
  else if (message.t === 'resize') transport.resize(message.cols, message.rows);
  else if (message.t === 'link' && Number.isInteger(message.maxFPS) && message.maxFPS >= 1 && message.maxFPS <= 60) link.maxFPS = message.maxFPS;
  else if (message.t === 'shown') link.busy = false;
  else if (message.t === 'heard') link.heard++;
  else if (message.t === 'close') transport.close();
});
process.on('disconnect', () => process.exit()); // the board is gone
send({ t: 'ready' });
