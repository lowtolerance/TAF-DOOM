// Doom's menus, messages and status bar as real text, so they can be read at any size.
import { rgb } from '@lowtolerance/taf/term/screen';
import { dim } from './pixels.js';
import { TEXT, LEVEL, INTERMISSION } from './engine.js';

const common = {
  M_NEWG: 'New Game', M_NGAME: 'New Game', M_OPTION: 'Options', M_OPTTTL: 'Options', M_LOADG: 'Load Game', M_SAVEG: 'Save Game',
  M_RDTHIS: 'Read This!', M_QUITG: 'Quit Game', M_SKILL: 'Choose Skill Level', M_EPISOD: 'Choose Episode', M_ENDGAM: 'End Game', M_MESSG: 'Messages',
  M_MSGON: 'on', M_MSGOFF: 'off', M_DETAIL: 'Graphic Detail', M_GDHIGH: 'high', M_GDLOW: 'low', M_SCRNSZ: 'Screen Size',
  M_MSENS: 'Mouse Sensitivity', M_SVOL: 'Sound Volume', M_SFXVOL: 'Sfx Volume', M_MUSVOL: 'Music Volume',
};
const NAMES = {
  freedoom: { ...common, M_DOOM: 'F R E E D O O M', M_JKILL: "Please don't kill me!", M_ROUGH: 'Will this hurt?', M_HURT: 'Bring on the pain.', M_ULTRA: 'Extreme Carnage.', M_NMARE: 'MAYHEM!',
    M_EPI1: 'Outpost Outbreak', M_EPI2: 'Military Labs', M_EPI3: 'Event Horizon', M_EPI4: 'Double Impact' },
  doom: { ...common, M_DOOM: 'D O O M', M_JKILL: "I'm too young to die.", M_ROUGH: 'Hey, not too rough.', M_HURT: 'Hurt me plenty.', M_ULTRA: 'Ultra-Violence.', M_NMARE: 'Nightmare!',
    M_EPI1: 'Knee-Deep in the Dead', M_EPI2: 'The Shores of Hell', M_EPI3: 'Inferno', M_EPI4: 'Thy Flesh Consumed' },
};
const TITLES = new Set(['M_DOOM', 'M_NEWG', 'M_SKILL', 'M_EPISOD', 'M_OPTTTL', 'M_LOADG', 'M_SAVEG', 'M_SVOL']);
const WEAPONS = ['Fist', 'Pistol', 'Shotgun', 'Chaingun', 'Rockets', 'Plasma', 'BFG 9000', 'Chainsaw', 'Super Shotgun'];

const paint = (color, index) => ({ color, index });
const INK = {
  red: paint(rgb(255, 72, 56), 9), dark: paint(rgb(18, 6, 6), 0), edge: paint(rgb(150, 30, 22), 1), text: paint(rgb(226, 214, 200), 7),
  bright: paint(rgb(255, 255, 255), 15), gold: paint(rgb(255, 196, 64), 11), quiet: paint(rgb(140, 124, 114), 8),
  green: paint(rgb(110, 220, 90), 10), blue: paint(rgb(100, 140, 255), 12),
};
/** Colors for this terminal: exact, or one of the classic 16. */
export const inks = classic => Object.fromEntries(Object.entries(INK).map(([k, v]) => [k, classic ? v.index : v.color]));

/** A window over the picture. rows: { text, value, title, on, dim } */
export function panel(s, rows, ink, { classic, foot = '', wide = 0 } = {}) {
  const inner = Math.min(s.cols - 4, Math.max(wide, foot.length + 2, ...rows.map(r => r.text.length + (r.value !== undefined ? r.value.length + 3 : 0) + (r.title ? 2 : 5))));
  const w = inner + 2, h = Math.min(s.rows, rows.length + 2), x = s.cols - w >> 1, y = Math.max(0, s.rows - h >> 1);
  if (classic) s.fill(x, y, w, h, ' ', { bg: 0 }); else { dim(s, x + 1, y + 1, w, h, 0.4); s.fill(x, y, w, h, ' ', { bg: ink.dark }); }
  s.box(x, y, w, h, { fg: ink.edge, bg: ink.dark }, { kind: classic ? 'double' : 'heavy', fillInside: false });
  // A long list follows the row that is picked.
  const room = h - 2, on = rows.findIndex(r => r.on), top = Math.max(0, Math.min(rows.length - room, on - room + 2));
  rows.slice(top, top + room).forEach((r, i) => {
    const at = y + 1 + i, bg = r.on ? ink.edge : ink.dark;
    if (r.on) s.fill(x + 1, at, inner, 1, ' ', { bg });
    if (r.title) return void s.put(x + 1 + (inner - r.text.length >> 1), at, r.text, { fg: r.quiet ? ink.quiet : ink.red, bg, at: 1 });
    if (r.on) s.put(x + 2, at, classic ? '>' : '►', { fg: ink.gold, bg });
    s.put(x + 4, at, r.text.slice(0, inner - 4), { fg: r.on ? ink.bright : ink.text, bg });
    if (r.value !== undefined) s.put(x + inner - r.value.length, at, r.value, { fg: ink.gold, bg });
  });
  if (foot && s.rows > h) s.put(x + (w - foot.length - 2 >> 1), y + h - 1, ` ${foot} `, { fg: ink.quiet, bg: ink.dark });
}

/** Rebuild a menu from the pieces Doom drew: pieces at the same height share a row. */
export function menuRows(lines, game) {
  const names = NAMES[game] ?? NAMES.doom, rows = new Map();
  const row = y => { for (const [k, r] of rows) if (Math.abs(k - y) < 4) return r; const r = { text: '' }; rows.set(y, r); return r; };
  for (const l of lines) {
    if (l.kind > TEXT.field) continue;
    const r = row(l.y);
    if (l.kind === TEXT.cursor) r.on = true;
    else if (l.kind === TEXT.thermo) { const n = Math.max(0, Math.min(l.a - 1, l.b)); r.text = '  ' + '█'.repeat(n + 1) + '░'.repeat(Math.max(0, l.a - 1 - n)); }
    else if (l.kind === TEXT.field) r.slot = true;
    else if (l.kind === TEXT.text) r.text += l.text;
    else {
      const text = names[l.text] ?? l.text.replace(/^M_/, '');
      if (TITLES.has(l.text) && l.y < 40) { r.title = true; r.text = text; }
      else if (r.text) r.value = text; else if (/^(on|off|high|low)$/.test(text)) r.value = text; else r.text = text;
    }
  }
  const out = [...rows].sort((a, b) => a[0] - b[0]).map(r => r[1]);
  if (!lines.some(l => l.kind === TEXT.cursor)) return out.map(r => ({ ...r, title: true, quiet: false })); // a question or a notice
  const titles = out.findLastIndex(r => r.title);
  if (titles >= 0) out.splice(titles + 1, 0, { text: '', title: true });
  return out;
}

const clock = n => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
const levelName = s => s.commercial ? `MAP${String(s.level).padStart(2, '0')}` : `E${s.episode}M${s.level}`;

/** One row with everything the status bar says. */
export function statusRow(s, y, st, ink, extra = '') {
  s.fill(0, y, s.cols, 1, ' ', { bg: ink.dark });
  const bg = ink.dark, bit = (x, text, fg, at = 1) => s.put(x, y, text, { fg, bg, at });
  let x = 1;
  const classic = ink.dark === 0; // CP437 has these hearts among its control codes, so few lines carry them
  x = bit(x, classic ? 'Health ' : '♥ ', ink.red); x = bit(x, `${st.health}%`.padEnd(5), st.health <= 25 ? ink.red : ink.bright);
  x = bit(x, classic ? 'Armor ' : '♦ ', st.armorType === 2 ? ink.blue : ink.green); x = bit(x, `${st.armor}%`.padEnd(5), ink.bright);
  x = bit(x, WEAPONS[st.weapon] ?? '', ink.quiet, 0) + 1;
  if (st.ammo >= 0) x = bit(x, String(st.ammo), st.ammo ? ink.gold : ink.red) + 1;
  [[1, 8, ink.blue], [2, 16, ink.gold], [4, 32, ink.red]].forEach(([card, skull, c]) => { if (st.keys & (card | skull)) x = bit(x, '■', c); });
  const right = [levelName(st), `K ${st.kills}/${st.totalKills}`, `I ${st.items}/${st.totalItems}`, `S ${st.secrets}/${st.totalSecrets}`, clock(st.seconds)];
  while (right.length > 1 && x + right.join('  ').length + 2 > s.cols) right.splice(right.length > 2 ? right.length - 2 : 1, 1);
  const text = right.join('  ');
  if (extra && x + extra.length + text.length + 4 < s.cols) bit(x + 2, extra, ink.green, 0);
  if (x + text.length + 1 < s.cols) bit(s.cols - text.length - 1, text, ink.quiet, 0);
}

export function tallyRows(st) {
  const pct = v => v < 0 ? '' : `${v}%`, time = v => v < 0 ? '' : clock(v);
  return [{ text: `${levelName(st)} finished`, title: true }, { text: '', title: true }, { text: 'Kills', value: pct(st.percentKills) }, { text: 'Items', value: pct(st.percentItems) },
    { text: 'Secrets', value: pct(st.percentSecrets) }, { text: 'Time', value: time(st.time) }, ...(st.par > 0 ? [{ text: 'Par', value: time(st.par) }] : [])];
}

/** Everything Doom would have written over its picture. */
export function overlay(s, frame, st, ink, { classic, game, area, small }) {
  const { lines } = frame, story = lines.find(l => l.kind === TEXT.story);
  if (story) panel(s, story.text.slice(0, story.a).split('\n').concat(Array(Math.max(0, story.text.split('\n').length - story.text.slice(0, story.a).split('\n').length)).fill(''))
    .map(text => ({ text })), ink, { classic, wide: Math.max(...story.text.split('\n').map(t => t.length)) + 6 });
  if (st.screen === INTERMISSION && small && st.tally) panel(s, tallyRows(st), ink, { classic, wide: 26, foot: 'Enter' });
  if (st.screen === LEVEL) for (const l of lines) if (l.kind === TEXT.hud && l.text.trim()) {
    // Doom's own level names do not fit Freedoom's levels.
    const title = l.y > 100 && game === 'freedoom' ? levelName(st) : l.text.trim();
    const text = ` ${title} `, y = l.y > 100 ? area.y + area.h - 1 : area.y;
    s.put(area.x + 1, y, text.slice(0, area.w - 2), { fg: ink.gold, bg: ink.dark, at: 1 });
  }
  if (st.paused && !st.menu) panel(s, [{ text: 'P A U S E D', title: true }], ink, { classic });
  const rows = menuRows(lines, game);
  if (rows.length) panel(s, rows, ink, { classic, wide: 30, foot: st.typing ? 'type a name, then Enter' : lines.some(l => l.kind === TEXT.cursor) ? 'arrows, Enter, Esc' : '' });
}
