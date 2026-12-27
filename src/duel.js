// One match owns one WASM world. A terminal can fall behind on frames
// without stopping the other caller or advancing a second copy of the map.
import { Screen } from '@lowtolerance/taf/term/screen';
import { Doom, TICS, W, H } from './engine.js';
import { PixelSurface, Raster } from './pixels.js';
import { inks, panel } from './text.js';
import { fit } from './player.js';
import { paintDuel } from './overlay.js';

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
  clear() { this.held.clear(); this.pulse = this.weapon = 0; }
  // A browser may already be holding a movement key at the starting bell.
  // A press-only tap made during the countdown must not fire later.
  warmup() {
    for (const [name, life] of this.held) if (life !== Infinity) this.held.delete(name);
    this.pulse = this.weapon = 0;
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
    let mask = this.pulse | (this.weapon << 8);
    this.pulse = this.weapon = 0;
    for (const [name, life] of this.held) {
      mask |= keys.get(name);
      if (life <= 1) this.held.delete(name);
      else if (life !== Infinity) this.held.set(name, life - 1);
    }
    return mask;
  }
}

function view({ transport, video, classic, link, blocks }) {
  const ink = inks(classic), cells = new PixelSurface(), raster = new Raster();
  let screen, preview, credit = TICS, probes = 0, sent = 0, lastHeard = 0;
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
      const fps = Math.min(link.maxFPS, classic ? 5 : TICS);
      credit = Math.min(TICS + fps - 1, credit + fps * steps);
      if (info.countdown || preview) credit = TICS;
      if (credit < TICS || link.busy) return;
      if (link.heard !== lastHeard) {
        probes = Math.max(0, probes - (link.heard - lastHeard));
        lastHeard = link.heard;
      }
      if (now - sent > 2000) probes = 0;
      if (lastHeard && probes >= 4) return;
      credit %= TICS;
      preview = info.countdown;
      const frame = render();
      if (!frame) throw new Error('Missing deathmatch view');
      if (video?.enabled) {
        const image = raster.convert(frame, W, H, 1.3);
        paintDuel(image, info);
        video.present(image);
      } else {
        const s = grid(), { state, opponent, time, countdown, flash } = info;
        const row = s.rows > 1 ? 1 : 0;
        cells.draw(s, { ...frame, width: W, height: H }, fit(s.cols, s.rows - row),
          { blocks, classic, quality: fps <= 8 ? 3 : 1, gamma: classic ? 1.5 : 1.3 });
        const score = state.frags + '/' + state.rivalFrags;
        const hp = Math.max(0, state.health), ammo = state.ammo < 0 ? '-' : state.ammo;
        const label = s.cols >= 52
          ? ' YOU ' + state.frags + '  ' + opponent + ' ' + state.rivalFrags + '   ' + time + '   HP ' + hp + '  AMMO ' + ammo
          : score + ' ' + time + ' HP' + hp + ' A' + ammo;
        if (row) s.put(0, s.rows - 1, label.slice(0, s.cols), { fg: hp < 30 ? ink.red : ink.green, bg: ink.dark });
        const note = countdown ? ' READY  ' + countdown + ' ' : state.dead ? ' E TO RESPAWN ' : flash;
        if (note) s.center(Math.floor((s.rows - row) / 3), note.slice(0, s.cols), { fg: ink.gold, bg: ink.dark });
        transport.write(s);
      }
      if (probes < 8) { probes++; sent = now; link.probe(); }
    },
  };
}

function world(module, { name, wad }) {
  const commercial = /^(freedoom2|doom2|tnt|plutonia)\.wad$/i.test(name);
  const game = new Doom({ module, name, wad,
    args: ['-tafduel', '-deathmatch', '-nomonsters', '-nosound', '-warp', ...(commercial ? ['1'] : ['1', '1'])] });
  if (game.over) throw game.over;
  return game;
}

export function createDuels({ module, game, now, observe }) {
  const accounts = new Set();
  let waiting;

  function pair(players) {
    let engine, timer, start, due, ticks = 0, done = false;
    const scores = [0, 0];
    function finish(reason, leaver) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      engine = null;
      for (const [i, p] of players.entries()) {
        if (p === leaver) continue;
        const diff = scores[i] - scores[1 - i];
        const result = leaver ? 'Opponent left' : reason === 'error' ? 'Match unavailable' :
          diff > 0 ? 'Victory' : diff < 0 ? 'Defeat' : 'Draw';
        p.result(result, reason === 'error' ? ['Check the game file and map starts.'] :
          [{ text: p.name, value: String(scores[i]) }, { text: players[1 - i].name, value: String(scores[1 - i]) },
            { text: reason, title: true }]);
      }
    }
    function run() {
      try {
        const time = now();
        const countdown = Math.max(0, Math.ceil((start - time) / 1000));
        for (const p of players) {
          p.sampleClock(time);
          if (p.link.paused) p.input.clear();
          else if (countdown || !ticks) p.input.warmup();
        }
        const count = Math.max(0, Math.floor((time - due) / PERIOD) + 1);
        // Never spend an unbounded burst catching up after a suspended host.
        due += count * PERIOD;
        const steps = Math.min(4, count);
        for (let n = 0; n < steps; n++) {
          const commands = players.map(p => p.input.take());
          const active = engine.duelTick(...commands);
          ticks++;
          const states = [engine.duelState(0), engine.duelState(1)];
          for (const [i, p] of players.entries()) {
            const s = states[i];
            if (s.frags > scores[i]) p.flashUntil = ticks + TICS;
            scores[i] = s.frags;
            p.state = s;
          }
          // Optional in-process test observer. No world data is sent to clients.
          observe?.({ ticks, commands, states });
          if (!active || scores.some(v => v >= LIMIT)) return finish(active ? 'Frag limit' : 'Level ended');
        }
        const left = Math.ceil(DURATION - Math.max(0, time - start) / 1000);
        if (left <= 0) return finish('Time limit');
        for (const [i, p] of players.entries()) {
          p.view.draw(time, steps, () => engine.duelView(i), {
            state: p.state, opponent: players[1 - i].name, time: clock(left), countdown, limit: LIMIT,
            flash: p.flashUntil > ticks ? ' FRAG +1 ' : '',
          });
        }
        timer = setTimeout(run, Math.max(1, Math.ceil(countdown ? Math.min(200, start - time) : due - time)));
      } catch (e) {
        console.error('Deathmatch stopped:', e?.message ?? e);
        finish('error');
      }
    }
    for (const p of players) {
      clearTimeout(p.timer);
      p.card = null;
      p.leave = () => finish('Forfeit', p);
    }
    try {
      engine = world(module, game);
      for (const [i, p] of players.entries()) p.state = engine.duelState(i);
      start = due = now() + READY;
      run();
    } catch (e) {
      console.error('Deathmatch could not start:', e?.message ?? e);
      finish('error');
    }
  }

  return function join(options) {
    const { account, name } = options.duel ?? {};
    if (typeof account !== 'string' || !/^[1-9]\d{0,15}$/.test(account) || accounts.has(account))
      throw new Error('Deathmatch requires a signed-in account with no other match.');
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
      if (waiting === p) waiting = null;
      accounts.delete(account);
      p.leave?.();
      resolve({ reason });
    }
    accounts.add(account);
    if (waiting) {
      const other = waiting;
      waiting = null;
      pair([other, p]);
    } else {
      waiting = p;
      p.card = ['DEATHMATCH  /  1 OF 2', [
        'Waiting for another caller', { text: 'Win', value: '5 frags or 5 min' },
        { text: 'Move / turn', value: 'W S / arrows' }, { text: 'Strafe / fire', value: 'A D / F' },
        { text: 'Use / respawn', value: 'E or Space' }, { text: 'Weapons', value: '1-7' },
      ], 'Esc to leave  /  2 min queue'];
      p.refresh();
      p.timer = setTimeout(() => {
        waiting = null;
        p.result('Queue expired', ['No opponent joined.']);
      }, 120000);
    }
    return {
      promise, close, cancel: () => p.input.clear(), refresh: p.refresh,
      ack() { if (p.pending) p.refresh(); },
      key(name, down, ctrl) {
        if (typeof name !== 'string') return;
        if (name.length === 1) name = name.toLowerCase();
        if (down !== false && (name === 'escape' || name === 'f12' || ctrl && name === 'x' ||
            p.card && p !== waiting && name === 'enter')) close('left');
        else if (!p.card && !p.closed && !p.link.paused) p.input.key(name, down);
      },
    };
  };
}
