import test from 'node:test';
import assert from 'node:assert/strict';
import { Screen } from '@lowtolerance/taf/term/screen';
import { encodeCP437, decodeCP437 } from '@lowtolerance/taf/term/cp437';
import { makeCaps } from '@lowtolerance/taf/term/caps';
import { FINALE, LEVEL, TEXT, TITLE } from '../src/engine.js';
import { inks, menuDescription, overlay, panel, statusRow } from '../src/text.js';

const line = (s, y) => s.ch.slice(y * s.cols, (y + 1) * s.cols).join('');
const state = { health: 100, armor: 32, armorType: 2, episode: 1, level: 2, ammo: 60, weapon: 8, keys: 1 | 16 | 4,
  kills: 5, totalKills: 20, items: 4, totalItems: 8, secrets: 0, totalSecrets: 3, seconds: 69 };

test('the door HUD keeps the level and trailing clock in either palette', () => {
  for (const classic of [false, true]) {
    const s = new Screen(80, 24);
    statusRow(s, 23, state, inks(classic));
    assert.match(line(s, 23), /Health 100%.*Armor +32%.*Super Shotgun 60.*BYR.*E1M2.*K 5\/20.*I 4\/8.*S 0\/3.*1:09\s*$/);
    assert.equal(s.get(0, 22).ch, ' ');
  }
});

test('small HUD retains ammo and keys, wide meters cap at 100% without hiding boosts', () => {
  const s = new Screen(40, 14), ink = inks(false);
  statusRow(s, 13, { ...state, commercial: true, health: 18, ammo: 0 }, ink);
  const row = line(s, 13);
  assert.match(row, /HP +18%.*AR +32%.*SSG 0.*BYR.*MAP02.*1:09/);
  assert.equal(s.get(row.indexOf('18%'), 13).fg, ink.red);
  assert.equal(s.get(row.indexOf('SSG 0') + 4, 13).fg, ink.red);
  s.resize(120, 40);
  statusRow(s, 39, { ...state, health: 175, armor: 0, weapon: 0, ammo: -1 }, ink, 'running');
  assert.match(line(s, 39), /175% █{6}.*0% ░{6}.*Fist +BYR.*running.*E1M2/);
});

test('a short help panel wraps its pages and reflows after resizing', () => {
  const s = new Screen(30, 5), ink = inks(false);
  const rows = [{ text: 'Keys', title: true }, { text: '', title: true },
    ...Array.from({ length: 7 }, (_, i) => ({ text: 'Action ' + i, value: 'F' + i }))];
  for (const [page, first, counter] of [[0, 0, '1/3'], [1, 3, '2/3'], [-1, 6, '3/3'], [3, 0, '1/3']]) {
    panel(s, rows, ink, { page, wide: 38 });
    assert.match(line(s, 0), /Keys/);
    assert.ok(line(s, 1).includes('Action ' + first));
    assert.ok(line(s, 4).includes('Arrows ' + counter));
  }
  s.resize(30, 9);
  panel(s, rows, ink, { page: 42, wide: 38, foot: 'Esc close' });
  assert.match(line(s, 7), /Action 6 +F6/);
  assert.match(line(s, 8), /Esc close/);
});

test('classic menus track the selection and preserve a typed suffix without spilling past the border', () => {
  const s = new Screen(16, 4), ink = inks(true);
  s.clear({ fg: ink.text, bg: ink.dark });
  const rows = Array.from({ length: 6 }, (_, i) => ({ text: 'Slot ' + i }));
  rows.push({ text: 'Long save file name_', slot: true, on: true });
  panel(s, rows, ink, { wide: 30, foot: 'Enter save   Esc cancel' });
  assert.match(line(s, 2), /^║> .*name_║$/);
  assert.match(line(s, 3), /^╚.*»╝$/);
  const wire = s.render(makeCaps('ansi'));
  assert.equal(decodeCP437(encodeCP437(wire)), wire);
  assert.ok(s.fg.every(c => c < 16) && s.bg.every(c => c < 8));
  assert.doesNotMatch(wire, /[34]8;[25];/);
});

test('long option labels leave room for values, and narrow overlays retain prompts', () => {
  const s = new Screen(16, 4), ink = inks(false);
  panel(s, [{ text: 'Graphic Detail', value: 'high', on: true }], ink, { wide: 30 });
  assert.match(line(s, 1), /^┃► .*… high┃$/);
  overlay(s, { lines: [{ kind: TEXT.text, text: 'This message wraps onto several lines. Y/N?', y: 0 }] }, { menu: true }, ink, {});
  assert.match(line(s, 2), /Y\/N\?/);
  s.clear();
  overlay(s, { lines: [] }, { screen: TITLE }, ink, {});
  assert.match(line(s, 3), /Enter menu/);
  s.clear();
  overlay(s, { lines: [] }, { screen: TITLE }, ink, { help: true });
  assert.equal(line(s, 3).trim(), '');
});

test('menu sliders show the actual value, including a completely empty meter at zero', () => {
  const s = new Screen(36, 8);
  const lines = [{ kind: TEXT.label, text: 'M_SVOL', y: 38 },
    { kind: TEXT.label, text: 'M_SFXVOL', y: 60 }, { kind: TEXT.cursor, y: 60 },
    { kind: TEXT.thermo, a: 16, b: 0, y: 76 }, { kind: TEXT.label, text: 'M_MUSVOL', y: 92 },
    { kind: TEXT.thermo, a: 16, b: 15, y: 108 }];
  overlay(s, { lines }, { menu: true }, inks(false), {});
  assert.match(line(s, 1), /Sound Volume/);
  assert.match(line(s, 2), /► Sfx Volume/);
  assert.match(line(s, 3), /░{15} +0\/15/);
  assert.match(line(s, 5), /█{15} +15\/15/);
  assert.equal(menuDescription(lines), 'Sound Volume. Sfx Volume 0 of 15');
});

test('reader descriptions use known controls and save slot numbers only', () => {
  const label = (text, y) => ({ kind: TEXT.label, text, y });
  const cursor = { kind: TEXT.cursor, y: 72 };
  assert.equal(menuDescription(), '');
  assert.equal(menuDescription([{ kind: TEXT.hud, text: 'HUD', y: 0 }]), '');
  assert.equal(menuDescription([label('M_OPTTTL', 15), label('M_MSGON', 72), label('M_MESSG', 72), cursor]), 'Options. Messages on');
  const privateText = { kind: TEXT.text, text: 'private name', y: 72 };
  assert.equal(menuDescription([privateText]), 'Game prompt');
  assert.equal(menuDescription([privateText, cursor, label('not a known label', 72)]), 'Game menu');
  assert.equal(menuDescription([label('M_LOADG', 28), { kind: TEXT.field, y: 56 }, { kind: TEXT.field, y: 72 }, privateText, cursor]), 'Load Game. Slot 2');
});

test('the finale follows revealed text without giving away later lines', () => {
  const s = new Screen(16, 4), text = 'First line\nNext line\nFinal word';
  const show = a => overlay(s, { lines: [{ kind: TEXT.story, text, a }] }, { screen: FINALE }, inks(false), {});
  show(4);
  assert.match(line(s, 1), /Firs /);
  assert.doesNotMatch(s.ch.join(''), /Next|Final/);
  show(text.length);
  assert.match(line(s, 2), /Final word/);
});

test('extreme resize leaves no off-grid panel or HUD writes', () => {
  for (const [cols, rows] of [[1, 1], [7, 2], [8, 3], [9, 5], [40, 14], [160, 50]]) {
    const s = new Screen(cols, rows), ink = inks(true);
    const set = s.set.bind(s);
    s.set = (x, y, ...args) => {
      assert.ok(x >= 0 && x < cols && y >= 0 && y < rows);
      set(x, y, ...args);
    };
    statusRow(s, rows - 1, state, ink);
    panel(s, [{ text: 'A long label', value: 'value', on: true }], ink, { foot: 'Esc close' });
    overlay(s, { lines: [{ kind: TEXT.hud, text: 'Test' }] }, { screen: LEVEL }, ink, { area: { x: 0, y: 0, w: cols, h: rows } });
  }
});

test('menu highlights keep the cursor, label and value legible at both color depths', () => {
  for (const classic of [true, false]) {
    const screen = new Screen(48, 15), ink = inks(classic);
    panel(screen, [{ text: 'Graphic Detail', value: 'high', on: true }], ink, { classic, wide: 30 });
    const row = screen.ch.slice(7 * 48, 8 * 48).join('');
    for (const token of [classic ? '>' : '►', 'Graphic', 'high']) {
      const cell = screen.get(row.indexOf(token), 7);
      assert.equal(cell.bg, ink.edge);
      assert.notEqual(cell.bg, cell.fg);
      if (!classic) assert.equal(cell.fg, ink.dark);
    }
  }
});
