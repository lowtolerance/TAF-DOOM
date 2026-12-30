import { FramePace } from '@lowtolerance/taf/term/frame-pace';
import {graphicsMode} from '@lowtolerance/taf/term/bitmap';
// One match owns one WASM world. A terminal can fall behind on frames
// without stopping the other caller or advancing a second copy of the map.
import { Screen } from '@lowtolerance/taf/term/screen';
import { Doom, TICS, W, H } from './engine.js';
import { PixelSurface, Raster } from './pixels.js';
import { inks, panel } from './text.js';
import { fit } from './player.js';
import { paintDuel, indexedDuel } from './overlay.js';

const LIMIT = 5, DURATION = 300, READY = 3000, PERIOD = 1000 / TICS;
const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
const keys = new Map(Object.entries({
  up: 1, w: 1, down: 2, s: 2, left: 4, right: 8, a: 16, ',': 16, d: 32, '.': 32,
  ctrl: 64, f: 64, x: 64, e: 128, ' ': 128, space: 128, enter: 128,
}));

// Edge-reporting keyboards retain a sub-tic tap. Plain terminals get
// bounded holds, renewed by key repeat. Only known commands occupy space.
export class DuelInput {
  held = new Map();
  pulse = 0;
  weapon = 0;
  dx = 0;
  move(dx) {
    if (Number.isSafeInteger(dx)) this.dx = Math.max(-2048, Math.min(2048, this.dx + dx));
  }
  clear() { this.held.clear(); this.dx = this.pulse = this.weapon = 0; }
  // A browser may already be holding a movement key at the starting bell.
  // A press-only tap made during the countdown must not fire later.
  warmup() {
    for (const [name, life] of this.held) if (life !== Infinity) this.held.delete(name);
    this.dx = this.pulse = this.weapon = 0;
  }
  key(name, down) {
    if (/^[1-7]$/.test(name)) {
      if (down !== false) this.weapon = Number(name);
      return;
    }
    const mask = keys.get(name);
    if (!mask) return;
    if (down === false) { this.held.delete(name); return; }
    if (down === undefined && mask < 64) {
      const opposite = mask & 21 ? mask * 2 : mask / 2;
      for (const k of this.held.keys()) if (keys.get(k) === opposite) this.held.delete(k);
      this.pulse &= ~opposite;
    }
    this.pulse |= mask;
    this.held.set(name, down ? Infinity : mask === 128 ? 1 : mask === 4 || mask === 8 ? 3 : 5);
  }
  take() {
    let mask = this.pulse | (this.weapon << 8) | (this.dx << 16);
    this.dx = this.pulse = this.weapon = 0;
    for (const [name, life] of this.held) {
      mask |= keys.get(name);
      if (life <= 1) this.held.delete(name);
      else if (life !== Infinity) this.held.set(name, life - 1);
    }
    return mask;
  }
}

function view({ transport, video, classic: forced, link, blocks }) {
  const cells = new PixelSurface(), raster = new Raster();
  let classic, ink, level;
  function refresh() {
    const caps = transport.caps;
    const current = forced || caps.encoding === 'cp437' ? 16 : caps.color;
    if (current === level && ink) return;
    level = current;
    classic = level === 16;
    ink = inks(classic, { ...caps, graphicsMode: graphicsMode(caps, 'auto') });
    cells.reset();
  }
  let screen, preview, credit = TICS, stamp = 0;
  const pace = new FramePace(link, () => stamp);
  function grid() {
    if (!screen || screen.cols !== transport.cols || screen.rows !== transport.rows) {
      screen = new Screen(transport.cols, transport.rows);
      cells.reset();
    }
    screen.clear({ bg: ink.dark, fg: ink.text });
    screen.hideCursor();
    return screen;
  }
  return {
    card(heading, lines, foot) {
      if (link.busy) return false;
      refresh();
      const s = grid();
      panel(s, [{ text: heading, title: true }, { text: '', title: true },
        ...lines.map(line => typeof line === 'string' ? { text: line, title: true } : line)],
        ink, { classic, wide: 40, foot });
      transport.write(s);
      return true;
    },
    invalidate() { preview = undefined; },
    draw(now, steps, render, info) {
      if (info.countdown && preview === info.countdown) return;
      refresh();
      const fps = Math.min(link.maxFPS, classic ? 5 : TICS);
      credit = Math.min(TICS + fps - 1, credit + fps * steps);
      if (info.countdown || preview) credit = TICS;
      stamp = now;
      if (credit < TICS || !pace.ready()) return;
      credit %= TICS;
      preview = info.countdown;
      const frame = render();
      if (!frame) throw new Error('Missing deathmatch view');
      if (video?.enabled) {
        if (video.presentIndexed?.(indexedDuel(frame, info), 1.3)) {
          pace.sent();
          return;
        }
        const image = raster.convert(frame, W, H, 1.3);
        paintDuel(image, info);
        video.present(image);
      } else {
        const s = grid(), { state, opponent, time, countdown, flash } = info;
        const row = s.rows > 1 ? 1 : 0;
        cells.draw(s, { ...frame, width: W, height: H }, fit(s.cols, s.rows - row),
          { blocks, classic, indexed: transport.caps?.color === 256, quality: 1, gamma: classic ? 1.5 : 1.3 });
        const score = state.frags + '/' + state.rivalFrags;
        const hp = Math.max(0, state.health), ammo = state.ammo < 0 ? '-' : state.ammo;
        const label = state.scores
          ? fourLabel(s.cols, state, time, hp, ammo, info.seat)
          : s.cols >= 52
          ? ' YOU ' + state.frags + '  ' + opponent + ' ' + state.rivalFrags + '   ' + time + '   HP ' + hp + '  AMMO ' + ammo
          : score + ' ' + time + ' HP' + hp + ' A' + ammo;
        if (row) s.put(0, s.rows - 1, label.slice(0, s.cols), { fg: hp < 30 ? ink.red : ink.green, bg: ink.dark });
        const note = countdown ? ' READY  ' + countdown + ' ' : state.dead ? ' E TO RESPAWN ' : flash;
        if (note) s.center(Math.floor((s.rows - row) / 3), note.slice(0, s.cols), { fg: ink.gold, bg: ink.dark });
        if (countdown && info.roster && s.rows >= 12) info.roster.forEach((name, i) => {
          s.center(Math.floor(s.rows / 3) + i + 1, (' P' + (i + 1) + '  ' + name.padEnd(16) + ' ').slice(0, s.cols),
            { fg: info.seat === i ? ink.green : ink.text, bg: ink.dark });
        });
        transport.write(s);
      }
      pace.sent();
    },
  };
}

function fourLabel(cols, { scores, frags, rivalFrags }, time, hp, ammo, seat) {
  const best = Math.max(frags, rivalFrags);
  const all = scores.map((v, i) => 'P' + (i + 1) + ' ' + (v ?? '-')).join('  ');
  const you = 'P' + (seat + 1);
  const long = ' YOU ' + frags + '  BEST ' + best + '   ' + time + '   HP ' + hp + '  AMMO ' + ammo;
  const full = long + '   ' + all + '   YOU ' + you;
  if (full.length <= cols) return full;
  const short = you + ':' + frags + ' BEST ' + best + ' ' + time + ' HP' + hp + ' A' + ammo;
  if (short.length + all.length + 2 <= cols) return short + '  ' + all;
  return short.length <= cols ? short : you + ':' + frags + '/' + best + ' HP' + hp + ' A' + ammo + ' ' + time;
}

function world(module, { name, wad }, size) {
  const commercial = /^(freedoom2|doom2|tnt|plutonia)\.wad$/i.test(name);
  const game = new Doom({ module, name, wad,
    args: [size === 4 ? '-tafffa' : '-tafduel', '-deathmatch', '-nomonsters', '-nosound', '-warp', ...(commercial ? ['1'] : ['1', '1'])] });
  if (game.over) throw game.over;
  return game;
}

export function createDuels({ module, game, now, observe }) {
  const accounts = new Set();
  const queues = { 2: [], 4: [] };

  // Each named queue holds at least one signed-in account, and uses the
  // same expiration and disconnect rules as the anonymous queues.
  const rooms = new Map();
  function match(players, room) {
    let engine, timer, start, due, ticks = 0, done = false;
    const scores = players.map(() => 0);
    const four = players.length === 4;
    const roster = () => players.map(p => p.closed ? 'Left' : p.name);
    function finish(reason) {
      if (done) return;
      done = true;
      if (room) rooms.delete(room);
      clearTimeout(timer);
      engine = null;
      const active = scores.filter((_, i) => !players[i].closed);
      const best = Math.max(...active), tie = active.filter(v => v === best).length > 1;
      for (const [i, p] of players.entries()) {
        if (p.closed) continue;
        const result = reason === 'error' ? 'Match unavailable' :
          !four && reason === 'Forfeit' ? 'Opponent left' :
          scores[i] < best ? 'Defeat' : tie ? 'Draw' : 'Victory';
        const lines = four ? players.map((other, j) => ({
          text: 'P' + (j + 1) + ' ' + other.name, value: other.closed ? 'Left' : String(scores[j]),
        })) : [{ text: p.name, value: String(scores[i]) }, { text: players[1 - i].name, value: String(scores[1 - i]) }];
        p.result(result, reason === 'error' ? ['Check the game file and map starts.'] :
          [...lines, { text: reason, title: true }]);
      }
    }
    function depart(i) {
      if (done) return;
      if (players.filter(p => !p.closed).length === 1) return finish('Forfeit');
      try {
        engine.duelLeave(i);
        for (const [j, other] of players.entries()) if (!other.closed) {
          other.flash = ' P' + (i + 1) + ' LEFT ';
          other.flashUntil = ticks + TICS * 2;
          other.state = engine.duelState(j);
          other.view.invalidate();
        }
      } catch (e) {
        console.error('Departure failed:', e?.message ?? e);
        finish('error');
      }
    }
    function run() {
      try {
        const time = now();
        const countdown = Math.max(0, Math.ceil((start - time) / 1000));
        for (const p of players) {
          if (p.closed) continue;
          p.sampleClock(time);
          if (p.link.paused) p.input.clear();
          else if (countdown || !ticks) p.input.warmup();
        }
        const count = Math.max(0, Math.floor((time - due) / PERIOD) + 1);
        // Never spend an unbounded burst catching up after a suspended host.
        due += count * PERIOD;
        const steps = Math.min(4, count);
        for (let n = 0; n < steps; n++) {
          const commands = players.map(p => p.closed ? 0 : p.input.take());
          const active = engine.duelTick(...commands);
          ticks++;
          const states = players.map((_, i) => engine.duelState(i));
          for (const [i, p] of players.entries()) {
            if (p.closed) continue;
            const s = states[i];
            if (s.frags > scores[i]) {
              p.flash = ' FRAG +1 ';
              p.flashUntil = ticks + TICS;
            }
            scores[i] = s.frags;
            p.state = s;
          }
          // Optional in-process test observer. No world data is sent to clients.
          observe?.({ ticks, commands, states });
          if (!active || scores.some(v => v >= LIMIT)) return finish(active ? 'Frag limit' : 'Level ended');
        }
        const left = Math.ceil(DURATION - Math.max(0, time - start) / 1000);
        if (left <= 0) return finish('Time limit');
        const standings = four && scores.map((v, j) => players[j].closed ? null : v);
        for (const [i, p] of players.entries()) {
          if (p.closed) continue;
          p.view.draw(time, steps, () => engine.duelView(i), {
            state: four ? { ...p.state, scores: standings } : p.state, seat: i,
            opponent: four ? 'BEST' : players[1 - i].name, roster: four && countdown ? roster() : undefined,
            time: clock(left), countdown, limit: LIMIT, flash: p.flashUntil > ticks ? p.flash : '',
          });
        }
        timer = setTimeout(run, Math.max(1, Math.ceil(countdown ? Math.min(200, start - time) : due - time)));
      } catch (e) {
        console.error('Deathmatch stopped:', e?.message ?? e);
        finish('error');
      }
    }
    for (const [i, p] of players.entries()) {
      clearTimeout(p.timer);
      p.card = null;
      p.pending = false;
      p.leave = () => depart(i);
    }
    try {
      engine = world(module, game, players.length);
      for (const [i, p] of players.entries()) p.state = engine.duelState(i);
      start = due = now() + READY;
      run();
    } catch (e) {
      console.error('Deathmatch could not start:', e?.message ?? e);
      finish('error');
    }
  }

  function refreshQueue(queue, size) {
    for (const p of queue) {
      p.card = ['DEATHMATCH  /  ' + queue.length + ' OF ' + size, [
        size === 4 ? 'Waiting for more callers' : 'Waiting for another caller',
        ...(size === 4 ? queue.map((q, i) => ({ text: 'P' + (i + 1), value: q.name })) : []),
        { text: 'Win', value: '5 frags or 5 min' },
        { text: 'Move / turn', value: 'W S / arrows' }, { text: 'Strafe / fire', value: 'A D / F' },
        { text: 'Use / respawn', value: 'E or Space' }, { text: 'Weapons', value: '1-7' },
      ], 'Esc to leave  /  2 min queue'];
      p.refresh();
    }
  }

  return function join(options) {
    const { account, name, size = 2 } = options.duel ?? {};
    if (size !== 2 && size !== 4) throw new Error('Choose a two- or four-player match.');
    if (typeof account !== 'string' || !/^[1-9]\d{0,15}$/.test(account) || accounts.has(account))
      throw new Error('Deathmatch requires a signed-in account with no other match.');
    let room = options.destination;
    if (room === '/doom') room = undefined;
    if (room != null) {
      const target = typeof room === 'string' && /^\/doom\/match\/([a-z0-9][a-z0-9_-]{0,63})(\/four)?$/.exec(room);
      if (!target || size !== (target[2] ? 4 : 2)) throw new Error('Invalid match destination.');
      if (rooms.get(room) === null) throw new Error('Match already in progress.');
    }
    const queue = room ? (rooms.get(room) ?? []) : queues[size];
    const { promise, resolve } = Promise.withResolvers();
    const p = {
      name: String(name ?? '').replace(/[^\x20-\x7e]|\|/g, '').trim().slice(0, 16) || 'Caller',
      input: new DuelInput(), link: options.link, sampleClock: options.sampleClock, view: view(options),
      result(title, lines) {
        p.leave = null;
        p.card = [title, lines, 'Enter to return'];
        p.refresh();
        p.timer = setTimeout(() => close('left'), 12000);
      },
      refresh() {
        p.view.invalidate();
        p.pending = !!p.card && !p.view.card(...p.card);
      },
    };
    function close(reason) {
      if (p.closed) return;
      p.closed = true;
      clearTimeout(p.timer);
      accounts.delete(account);
      p.leave?.();
      resolve({ reason });
    }
    accounts.add(account);
    queue.push(p);
    if (queue.length === size) {
      if (room) rooms.set(room, null);
      match(queue.splice(0), room);
    } else {
      if (room) rooms.set(room, queue);
      p.leave = () => {
        const index = queue.indexOf(p);
        if (index !== -1) queue.splice(index, 1);
        if (room && queue.length === 0) rooms.delete(room);
        refreshQueue(queue, size);
      };
      refreshQueue(queue, size);
      p.timer = setTimeout(() => {
        p.leave();
        p.result('Queue expired', [size === 4 ? 'Not enough callers joined.' : 'No opponent joined.']);
      }, 120000);
    }
    return {
      move(dx) {
        if (!p.card && !p.closed && !p.link.paused) p.input.move(dx);
      },
      promise, close, cancel: () => p.input.clear(), refresh: p.refresh,
      ack() { if (p.pending) p.refresh(); },
      key(name, down, ctrl) {
        if (typeof name !== 'string') return;
        if (name.length === 1) name = name.toLowerCase();
        if (down !== false && (name === 'escape' || name === 'f12' || ctrl && name === 'x' ||
            p.card && !p.leave && name === 'enter')) close('left');
        else if (!p.card && !p.closed && !p.link.paused) p.input.key(name, down);
      },
    };
  };
}
