// Embedded TAF and Studio hosts own the simulation timer, keyboard phases,
// replay, output ceiling and lifecycle. The renderer never advances the game.
import { Screen } from '@lowtolerance/taf/term/screen';
import { createElement as h } from '@lowtolerance/taf/ui/node';
import { runView } from '@lowtolerance/taf/ui/view';
import { TICS } from './engine.js';

const bindings = ['up', 'down', 'left', 'right', 'w', 's', 'a', 'd', 'e', 'space', 'f', 'x', 'ctrl', 'tab', 'enter', 'escape', 'pause', 'p', ',', '.', '-', '=', '+'];
const actions = Object.fromEntries(bindings.map((key, i) => ['key' + i, [key]]));

function describe({ state, help, menu }) {
  if (help) return 'Keyboard help. Use the arrows to change pages or Escape to close.';
  if (state.menu) return (menu || 'Game menu') + '. Choose with the arrows and Enter, or press Escape to return.';
  if (!state.playing) return 'Enter opens the game menu. F1 for keys. Ctrl+X to leave.';
  const level = state.commercial ? 'Map ' + state.level : 'Episode ' + state.episode + ', map ' + state.level;
  return [state.paused ? 'Paused' : state.map ? 'Automap' : level, 'Health ' + state.health,
    'Armor ' + state.armor, state.ammo >= 0 ? 'Ammo ' + state.ammo : 'Melee'].join('. ');
}

export function playView(ui, player) {
  const screen = new Screen(ui.cols, ui.rows), held = new Set();
  let painted = 0;
  // TAF clears action holds on blur without synthesizing releases.
  // Reconcile before accepting fresh input as well as on idle ticks, or a
  // command arriving just after focus returns gets erased by the next tick.
  function reconcile(ctx, pressed) {
    for (const name of held) if (name === pressed || !ctx.actions.held(name)) {
      held.clear();
      player.cancel();
      break;
    }
  }
  function input(name, down, ctrl, ctx) {
    if (player.key(name, down, ctrl) === 'left') ctx.exit({ reason: 'left' });
  }
  return runView(ui, () => {
    if (screen.cols !== ui.cols || screen.rows !== ui.rows) screen.resize(ui.cols, ui.rows);
    player.draw(screen);
    const description = describe(player.info());
    return h('surface', { id: 'game', frame: screen, w: ui.cols, h: ui.rows, describe: () => description });
  }, {
    actions, coalesceFrames: true,
    onAction({ name, phase }, ctx) {
      const binding = bindings[Number(name.slice(3))];
      if (phase === 'release') held.delete(name);
      reconcile(ctx, phase === 'press' ? name : undefined);
      if (phase === 'press') held.add(name);
      input(binding === 'space' ? ' ' : binding, phase === 'tap' ? undefined : phase === 'press', false, ctx);
    },
    onKey({ key }, ctx) {
      reconcile(ctx);
      input(key.name === 'char' ? key.ch : key.name, undefined, key.ctrl, ctx);
    },
    onResize() { held.clear(); player.resize(); },
    simulation: {
      tickRate: TICS, maxFPS: TICS, maxSteps: 8,
      update(dt, tick, commands, ctx) {
        reconcile(ctx);
        const end = player.step();
        if (end) ctx.exit(end);
      },
    },
    onFrame({ coalesced }) {
      if (!coalesced) painted++;
      ui.services.stats?.({ ...player.info(), painted, quality: 1, mode: 'text' });
    },
  });
}
