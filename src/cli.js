#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createServer } from 'node:net';
import { makeCaps } from '@lowtolerance/taf/term/caps';
import { Disconnected } from '@lowtolerance/taf/session';
import { stdioTransport } from '@lowtolerance/taf/transport/stdio';
import { telnetTransport } from '@lowtolerance/taf/transport/telnet';
import { createLocalAudio } from '@lowtolerance/taf-audio';
import { doomBank, doomSound } from './audio.js';
import { loadEngine, loadGame } from './game.js';
import { memoryStorage } from './engine.js';
import { createDoom } from './player.js';
import { folderStorage, play } from './host.js';
import { BLOCKS } from './pixels.js';

const usage = `Usage: taf-doom [game.wad] [options]

  --warp <level>    start on a level: "1 1" for E1M1, "7" for MAP07
  --skill <1-5>     how hard, with --warp
  --blocks <kind>   half, quadrant (default) or sextant (sharpest, if your font has it)
  --bytes-per-second <n> soft per-caller terminal output budget
  --diagnostics     print the terminal session report on stderr after exit
  --detect          negotiate key releases before gameplay
  --graphics <mode> text (default), auto, kitty or sixel. Non-text requests probe graphics
  --ansi            classic BBS terminal: 16 colors and CP437 blocks
  --no-sound        play without sound
  --saves <dir>     where saved games go (default: saves)
  --telnet [port]   let callers play over Telnet (default port 2323, this computer only)
  --host <address>  the address to listen on, for --telnet and --web
  --web [port]      play in the browser (default port 3666)`;
let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { graphics: { type: 'string', default: 'text' }, 'bytes-per-second': { type: 'string' }, diagnostics: { type: 'boolean' }, detect: { type: 'boolean' }, warp: { type: 'string' }, skill: { type: 'string' }, blocks: { type: 'string', default: 'quadrant' }, ansi: { type: 'boolean' }, 'no-sound': { type: 'boolean' },
    saves: { type: 'string', default: 'saves' }, telnet: { type: 'boolean' }, web: { type: 'boolean' }, host: { type: 'string', default: '127.0.0.1' }, help: { type: 'boolean', short: 'h' } } });
} catch (error) { console.error(`${error.message}\n\n${usage}`); process.exit(2); }
const { values: flags, positionals } = parsed;
if (flags.help) { console.log(usage); process.exit(); }
const rate = flags['bytes-per-second'];
if (rate !== undefined && (!/^[1-9]\d*$/.test(rate) || !Number.isSafeInteger(Number(rate)))) {
  console.error('--bytes-per-second takes a positive integer.'); process.exit(2);
}
if (!['text', 'auto', 'kitty', 'sixel'].includes(flags.graphics)) {
  console.error('--graphics takes text, auto, kitty or sixel.'); process.exit(2);
}
if (flags.web && (rate !== undefined || flags.diagnostics || flags.graphics !== 'text')) {
  console.error('Terminal graphics settings, budgets and diagnostics apply to local and Telnet sessions.'); process.exit(2);
}
const terminalOptions = {
  ...(rate !== undefined && { linkBytesPerSecond: Number(rate) }),
  ...(flags.diagnostics && { onClientReport: report => console.error(JSON.stringify(report)) }),
};
if (!BLOCKS.includes(flags.blocks)) { console.error(`--blocks takes ${BLOCKS.join(', ')}.`); process.exit(2); }
const port = Number(positionals.find(p => /^\d+$/.test(p))) || (flags.web ? 3666 : 2323), path = positionals.find(p => !/^\d+$/.test(p));
const args = [...(flags.warp ? ['-warp', ...flags.warp.split(/[\s,]+/)] : []), ...(flags.skill ? ['-skill', flags.skill] : [])];
const services = { ...terminalOptions, detect: flags.detect || flags.graphics !== 'text', graphics: flags.graphics, blocks: flags.blocks, ...(flags.ansi && { colors: 16 }) };

try {
  if (flags.web) await (await import('./web.js')).serve({ port, host: flags.host, path, args, sound: !flags['no-sound'] });
  else if (flags.telnet) {
    // Each caller gets a Doom of their own, about 32 MB. The game file is shared between them.
    const game = loadGame(path), doom = createDoom({ module: loadEngine(), ...game, args, storage: () => memoryStorage() });
    createServer(socket => telnetTransport(socket, { allowPlaintext: true }, async transport => {
      try { await play(transport, doom, services); } catch (error) { if (!(error instanceof Disconnected)) console.error(error); }
      finally { transport.close(); }
    })).listen(port, flags.host, () => console.log(`Doom is answering at telnet ${flags.host} ${port}`));
  } else {
    const game = loadGame(path), terminal = stdioTransport(flags.ansi ? { caps: makeCaps('ansi') } : {});
    // This player sits at the machine, so its speakers are the right ones. Telnet callers never get this.
    const audio = flags['no-sound'] ? null : createLocalAudio({ bank: doomBank(game.wad) });
    const doom = createDoom({ module: loadEngine(), ...game, args, storage: () => folderStorage(flags.saves) });
    let end;
    try { end = await play(terminal, doom, { ...services, ...(audio && { sound: doomSound(audio.service) }) }); } catch (error) { if (!(error instanceof Disconnected)) throw error; } finally { terminal.close(); await audio?.close(); }
    if (end?.error) throw end.error;
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
