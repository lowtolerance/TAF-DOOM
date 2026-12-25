// Doom as a door for a bulletin board. The board starts this file as a child process and talks to it
// over IPC. One process serves every caller, so they share one copy of the game file, and nothing
// that happens here can slow down or stop the board.
//
// From the board, each with the caller's id:
//   { t: 'open', id, cols, rows, saves, colors?, blocks?, sound? }   colors: 16 for classic terminals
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
//   { t: 'end', id, reason, error? }     'quit', 'left', 'closed' or 'error'
//
// A caller whose frame is not taken for a while is paused, so a sysop breaking in is not fatal.
import { MemoryTransport } from '@lowtolerance/taf/transport/memory';
import { TerminalSession, Disconnected } from '@lowtolerance/taf/session';
import { runApp } from '@lowtolerance/taf/runtime';
import { createDoom } from './player.js';
import { loadEngine, loadGame } from './game.js';
import { folderStorage } from './host.js';
import { Keyboard } from './keyboard.js';

const PAUSE_AFTER = 700;
const callers = new Map(), module = loadEngine(), game = loadGame(process.env.DOOM_WAD || undefined);
const send = message => { if (process.connected) process.send(message, () => {}); };

function soundFor(id) {
  const sent = new Set();
  return {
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

async function open({ id, cols, rows, saves, colors, blocks, sound }) {
  if (callers.has(id)) return;
  const transport = new MemoryTransport({ cols, rows, cells: true }), keyboard = new Keyboard();
  const link = { busy: false, heard: 0, since: 0, probe: () => send({ t: 'probe', id }) };
  transport.write = grid => {
    const ch = Uint32Array.from(grid.ch, c => c ? c.codePointAt(0) : 0);
    link.busy = true; link.since = performance.now();
    send({ t: 'frame', id, cols: grid.cols, rows: grid.rows, ch, fg: grid.fg, bg: grid.bg, at: grid.at });
    return true;
  };
  // Time stands still while nobody is looking.
  let lost = 0, seen = performance.now();
  const clock = () => {
    const now = performance.now();
    if (link.busy && now - link.since > PAUSE_AFTER) lost += now - seen;
    seen = now;
    return now - lost;
  };
  callers.set(id, { transport, keyboard, link });
  const services = { keyboard, link, blocks, ...(colors && { colors }), ...(sound && { sound: soundFor(id) }) };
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
  else if (message.t === 'shown') link.busy = false;
  else if (message.t === 'heard') link.heard++;
  else if (message.t === 'close') transport.close();
});
process.on('disconnect', () => process.exit()); // the board is gone
send({ t: 'ready' });
