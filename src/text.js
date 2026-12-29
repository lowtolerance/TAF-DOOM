// Doom's menus, messages and status bar as real text, so they can be read at any size.
import { rgb, BOLD } from '@lowtolerance/taf/term/screen';
import { strWidth, truncate } from '@lowtolerance/taf/term/width';
import { dim } from './pixels.js';
import { TEXT, LEVEL, INTERMISSION, TITLE } from './engine.js';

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
export const WEAPONS = ['Fist', 'Pistol', 'Shotgun', 'Chaingun', 'Rockets', 'Plasma', 'BFG 9000', 'Chainsaw', 'Super Shotgun'];
const SHORT = ['Fist', 'Pst', 'SG', 'CG', 'RL', 'Pls', 'BFG', 'Saw', 'SSG'];

const paint = (color, index) => ({ color, index });
const INK = {
  red: paint(rgb(255, 105, 82), 9), dark: paint(rgb(9, 19, 30), 0), edge: paint(rgb(255, 151, 78), 1), text: paint(rgb(249, 244, 229), 7),
  bright: paint(rgb(255, 255, 255), 15), gold: paint(rgb(255, 201, 88), 11), quiet: paint(rgb(184, 207, 219), 7),
  green: paint(rgb(109, 231, 206), 10), blue: paint(rgb(135, 182, 255), 14),
};
/** Colors for this terminal: exact, or one of the classic 16. */
import {tier} from './chrome.js'
const indexed = {red:210,dark:233,edge:209,text:230,bright:231,gold:221,quiet:152,green:79,blue:111};
export function inks(classic, caps) {
  const level = tier(caps);
  if (!classic && level === 1) return {...indexed};
  const colors = Object.fromEntries(Object.entries(INK).map(([k,v]) => [k,classic ? v.index : v.color]));
  if (!classic && level === 3) colors.gold = rgb(255,224,140);
  return colors;
}

const fitText = (text, width, ink) => {
  const value = truncate(text, width);
  return ink.dark === 0 ? value.replace(/…$/, '»') : value;
};

/** Keep the frame and menu selection visible on short terminals. Help pages
 * wrap in either direction, even if the terminal changed size mid-page. */
export function panel(s, rows, ink, { classic = ink.dark === 0, foot = '', wide = 0, page, follow } = {}) {
  if (!rows.length) return;
  const frame = s.cols >= 8 && s.rows >= 3 ? 1 : 0;
  const inner = Math.min(s.cols - 2 * frame, Math.max(wide, strWidth(foot) + 2,
    ...rows.map(r => strWidth(r.text) + (r.value ? strWidth(r.value) + 2 : 0) + (r.title ? 4 : 5))));
  const w = inner + 2 * frame, x = (s.cols - w) >> 1, left = x + frame;
  const heading = frame && rows[0].title && rows[1]?.title && rows.some(r => !r.title) ? rows[0].text : '';
  if (heading) rows = rows.slice(rows[1].text ? 1 : 2);
  const capacity = s.rows - 2 * frame, count = Math.ceil(rows.length / capacity);
  // Balance help over its pages so a final binding never gets a tall empty panel.
  const room = page === undefined ? Math.min(rows.length, capacity) : Math.ceil(rows.length / count);
  const h = room + 2 * frame, y = (s.rows - h) >> 1;
  const on = rows.findIndex(r => r.on);
  let top = Math.max(0, Math.min(rows.length - room, (follow ?? on) - Math.floor(room / 2)));
  if (page !== undefined && count > 1) {
    const p = ((page % count) + count) % count;
    top = p * room;
    const number = `${p + 1}/${count}`;
    foot = inner >= 24 ? `Arrows ${number}   Esc close` : `< ${number} >`;
  }
  const middle = (at, text, fg, bold = false) =>
    s.center(at, fitText(text, inner, ink), { fg, bg: ink.dark, at: bold ? BOLD : 0 }, left, inner);
  if (!classic) dim(s, x + 1, y + 1, w, h, 0.4);
  s.fill(x, y, w, h, ' ', { bg: ink.dark });
  if (frame) {
    s.box(x, y, w, h, { fg: classic ? ink.red : ink.edge, bg: ink.dark }, { kind: classic ? 'double' : 'heavy', fillInside: false });
    if (heading) middle(y, ` ${heading} `, ink.gold, true);
    if (foot) middle(y + h - 1, ` ${foot} `, classic ? ink.text : ink.green);
  }
  const pad = inner >= 18 ? 1 : 0, marker = on < 0 ? 0 : inner >= 12 ? 2 : 1;
  rows.slice(top, top + room).forEach((r, i) => {
    const at = y + frame + i, bg = r.on ? ink.edge : ink.dark;
    if (r.title) return middle(at, r.text, r.quiet ? ink.quiet : ink.gold, true);
    if (r.on) {
      s.fill(left, at, inner, 1, ' ', { bg });
      s.put(left + pad, at, classic ? '>' : '►', { fg: classic ? ink.gold : ink.dark, bg });
    }
    const space = inner - pad * 2 - marker;
    const keep = Math.min(strWidth(r.text), Math.ceil(space / 2));
    const value = fitText(r.value ?? '', space - keep - 1, ink);
    const limit = space - strWidth(value) - (value ? 1 : 0);
    // Show the insertion point when the typed save name exceeds the slot.
    const label = r.slot && r.on && limit > 0 ? r.text.slice(-limit) : r.text;
    s.put(left + pad + marker, at, fitText(label, limit, ink), { fg: r.on ? (classic ? ink.bright : ink.dark) : ink.text, bg, at: r.on ? BOLD : 0 });
    if (value) s.put(left + inner - pad - strWidth(value), at, value, { fg: classic ? ink.gold : r.on ? ink.dark : ink.green, bg });
  });
}

/** Rebuild a menu from the pieces Doom drew: pieces at the same height share a row. */
export function menuRows(lines, game) {
  const names = NAMES[game] ?? NAMES.doom, rows = new Map();
  const row = y => { for (const [k, r] of rows) if (Math.abs(k - y) < 4) return r; const r = { text: '' }; rows.set(y, r); return r; };
  for (const l of lines) {
    if (l.kind > TEXT.field) continue;
    const r = row(l.y);
    if (l.kind === TEXT.cursor) r.on = true;
    else if (l.kind === TEXT.thermo) {
      const max = Math.max(0, l.a - 1), n = Math.max(0, Math.min(max, l.b));
      r.text = '  ' + '█'.repeat(n) + '░'.repeat(max - n);
      r.value = `${n}/${max}`;
      r.slider = `${n} of ${max}`;
    }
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

/** A reader can announce the selected control. Keep user-entered save
 * names, prompt contents and arbitrary game strings out of host metadata. */
export function menuDescription(lines = [], game) {
  if (!lines.some(l => l.kind <= TEXT.field)) return '';
  if (!lines.some(l => l.kind === TEXT.cursor)) return 'Game prompt';
  const names = NAMES[game] ?? NAMES.doom;
  const safe = lines.filter(l => l.kind === TEXT.cursor || l.kind === TEXT.field ||
    l.kind === TEXT.label && Object.hasOwn(names, l.text) ||
    l.kind === TEXT.thermo && Number.isInteger(l.a) && l.a > 0 && l.a <= 16 && Number.isInteger(l.b));
  const rows = menuRows(safe, game);
  const title = rows.findLast(r => r.title && r.text)?.text ?? 'Game menu';
  const slot = rows.filter(r => r.slot).findIndex(r => r.on);
  if (slot >= 0) return `${title}. Slot ${slot + 1}`;
  const index = rows.findIndex(r => r.on), item = rows[index];
  if (!item?.text) return title;
  const value = item.value ?? rows[index + 1]?.slider;
  return [title + '.', item.text, value].filter(Boolean).join(' ');
}

export const clock = n => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
export const levelName = s => s.commercial ? `MAP${String(s.level).padStart(2, '0')}` : `E${s.episode}M${s.level}`;

/** Reserve room for vitals, ammo and key colors before adding level statistics. */
export function statusRow(s, y, st, ink, extra = '') {
  const { cols } = s, bg = ink.dark, margin = cols >= 40 ? 1 : 0;
  s.fill(0, y, cols, 1, ' ', { bg });
  let x = margin;
  const bit = (text, fg, bold = false) => {
    x = s.put(x, y, fitText(text, cols - margin - x, ink), { fg, bg, at: bold ? BOLD : 0 });
  };
  const compact = cols < 62, tiny = cols < 34;
  function vital(label, amount, color, warning) {
    bit(label, color, true);
    const value = String(Math.max(0, amount));
    bit(tiny ? value : `${value.padStart(3)}%`, warning ? ink.red : ink.bright, true);
    if (cols >= 100) {
      // Meters saturate at 100. The number still shows power-ups above 100.
      const fill = Math.max(0, Math.min(6, Math.ceil(amount * 6 / 100)));
      bit(' ' + '█'.repeat(fill) + '░'.repeat(6 - fill), color);
    }
    x += compact ? 1 : 2;
  }
  vital(tiny ? 'H' : compact ? 'HP' : 'Health ', st.health, ink.red, st.health <= 25);
  vital(tiny ? 'A' : compact ? 'AR' : 'Armor ', st.armor, st.armorType === 2 ? ink.blue : ink.green);
  if (cols >= 23 || st.ammo < 0) bit((compact ? SHORT : WEAPONS)[st.weapon] ?? '', ink.text);
  if (st.ammo >= 0) bit(`${cols < 23 ? 'AM' : ' '}${st.ammo}`, st.ammo ? ink.gold : ink.red, true);
  if (st.keys) {
    x += compact ? 1 : 2;
    // Each color has a letter so the indicator works without color cues.
    if (st.keys & 9) bit('B', ink.blue, true);
    if (st.keys & 18) bit('Y', ink.gold, true);
    if (st.keys & 36) bit('R', ink.red, true);
  }
  const level = levelName(st), time = clock(st.seconds), gap = cols < 86 ? ' ' : '  ';
  let remaining = cols - margin - x - gap.length - level.length;
  if (remaining < 0) return;
  let end = '';
  if (remaining >= time.length + gap.length) { end = gap + time; remaining -= end.length; }
  if (extra && remaining >= strWidth(extra) + gap.length) {
    bit(gap + extra, ink.green);
    remaining -= strWidth(extra) + gap.length;
  }
  let stats = '';
  for (const item of [`K ${st.kills}/${st.totalKills}`, `I ${st.items}/${st.totalItems}`, `S ${st.secrets}/${st.totalSecrets}`]) {
    if (stats.length + gap.length + item.length > remaining) break;
    stats += gap + item;
  }
  x = cols - margin - level.length - stats.length - end.length;
  bit(level, ink.gold, true);
  if (stats) bit(stats, ink.quiet);
  if (end) bit(end, ink.text);
}

export function tallyRows(st) {
  const pct = v => v < 0 ? '' : `${v}%`, time = v => v < 0 ? '' : clock(v);
  return [{ text: `${levelName(st)} finished`, title: true }, { text: '', title: true }, { text: 'Kills', value: pct(st.percentKills) }, { text: 'Items', value: pct(st.percentItems) },
    { text: 'Secrets', value: pct(st.percentSecrets) }, { text: 'Time', value: time(st.time) }, ...(st.par > 0 ? [{ text: 'Par', value: time(st.par) }] : [])];
}

// Engine lines are Latin-1. Wrap the completed message first so words never
// jump between rows as the finale reveals them one character at a time.
function messageRows(text, width, shown = text.length) {
  const rows = [];
  let start = 0, follow = 0;
  for (let line of text.split('\n')) {
    do {
      let end = Math.min(width, line.length);
      if (end < line.length && line.lastIndexOf(' ', end) > 0) end = line.lastIndexOf(' ', end);
      if (start <= shown) follow = rows.length;
      rows.push({ text: line.slice(0, Math.max(0, Math.min(end, shown - start))) });
      const step = end + Number(line[end] === ' ');
      line = line.slice(step);
      start += step;
    } while (line);
    start++;
  }
  return { rows, follow };
}

/** Everything Doom would have written over its picture. */
export function overlay(s, frame, st, ink, { classic, game, area, small, help = false }) {
  const { lines } = frame, story = lines.find(l => l.kind === TEXT.story);
  const width = Math.max(1, s.cols - 4);
  if (story) {
    const { rows, follow } = messageRows(story.text, width, story.a);
    panel(s, rows, ink, { classic, follow, wide: Math.max(...story.text.split('\n').map(t => t.length)) + 4 });
  }
  if (st.screen === INTERMISSION && small && st.tally) panel(s, tallyRows(st), ink, { classic, wide: 26, foot: 'Enter' });
  if (st.screen === TITLE && !st.menu && !help) {
    const choices = [' Enter menu   F1 keys   Ctrl+X leave ', ' Enter menu   F1 keys ', 'Enter menu', 'Enter'];
    const text = choices.find(t => t.length <= s.cols) ?? 'Enter'.slice(0, s.cols);
    s.center(s.rows - 1, text, { fg: ink.gold, bg: ink.dark, at: BOLD });
  }
  if (st.screen === LEVEL) for (const l of lines) if (l.kind === TEXT.hud && l.text.trim()) {
    // Doom's own level names do not fit Freedoom's levels.
    const title = l.y > 100 && game === 'freedoom' ? levelName(st) : l.text.trim();
    const y = l.y > 100 ? area.y + area.h - 1 : area.y;
    s.put(area.x + 1, y, fitText(` ${title} `, area.w - 2, ink), { fg: ink.gold, bg: ink.dark, at: BOLD });
  }
  if (st.paused && !st.menu) panel(s, [{ text: 'P A U S E D', title: true }], ink, { classic, foot: 'P resume' });
  const rows = menuRows(lines, game);
  if (!rows.length) return;
  if (rows.some(r => r.on)) {
    panel(s, rows, ink, { classic, wide: 30, foot: st.typing ? 'Enter save   Esc cancel' : 'Arrows   Enter   Esc' });
  } else {
    // Keep a confirmation's response prompt visible on a short screen.
    const message = messageRows(rows.map(r => r.text).join('\n'), width);
    panel(s, message.rows.map(r => ({ ...r, title: true })), ink, { classic, wide: 30, follow: message.follow });
  }
}
