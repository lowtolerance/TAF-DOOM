// A silent E1M1 fixture. No downloaded WAD, game artwork or recorded input.
// One convex room with a differently colored wall at each end makes the two
// cameras distinguishable. Starts lie on the same shooting line.
import { Buffer } from 'node:buffer';

const name = s => { const b = Buffer.alloc(8); b.write(s, 'ascii'); return b; };
const cat = (...parts) => Buffer.concat(parts);
function words(...values) {
  const data = Buffer.alloc(2 * values.length);
  values.forEach((v, i) => data.writeInt16LE(v, i * 2));
  return data;
}
function offsets(...values) {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => data.writeUInt32LE(v, i * 4));
  return data;
}

// Each patch column has a single opaque run and an end marker.
function patch(w, h, pixel, left = 0, top = 0) {
  const columns = Array.from({ length: w }, (_, x) =>
    Buffer.from([0, h, 0, ...Array.from({ length: h }, (_, y) => pixel(x, y)), 0, 255]));
  return cat(words(w, h, left, top),
    offsets(...columns.map((_, i) => 8 + 4 * w + i * (h + 5))), ...columns);
}

export function arena() {
  const data = [], directory = [];
  let at = 12;
  function add(key, bytes = Buffer.alloc(0)) {
    directory.push(offsets(at, bytes.length), name(key));
    data.push(bytes);
    at += bytes.length;
  }

  // Empty audio resources satisfy engine lookups without playing sound.
  add('D_E1M1', Buffer.alloc(32));
  for (const key of ['PISTOL', 'SWTCHN', 'SWTCHX', 'OOF', 'PLPAIN', 'PLDETH', 'TELEPT', 'PUNCH', 'NOWAY']) add('DS' + key, Buffer.alloc(16));

  // 3:3:2 RGB, identical damage and pickup palettes. No light attenuation.
  const palette = Buffer.alloc(256 * 3);
  for (let i = 0; i < 256; i++) palette.set([(i >> 5) * 36, ((i >> 2) & 7) * 36, (i & 3) * 85], i * 3);
  add('PLAYPAL', Buffer.concat(Array(14).fill(palette)));
  add('COLORMAP', Buffer.from(Array.from({ length: 34 * 256 }, (_, i) => i & 255)));

  // The status and font tables are loaded even with the view at full size.
  const blank = patch(1, 1, () => 0);
  for (let i = 33; i <= 127; i++) add('STCFN' + String(i).padStart(3, '0'), blank);
  for (const prefix of ['AMMNUM', 'STTNUM', 'STYSNUM', 'STGNUM'])
    for (let i = 0; i < 10; i++) add(prefix + i, blank);
  for (let i = 0; i < 6; i++) add('STKEYS' + i, blank);
  for (let i = 0; i < 5; i++) {
    for (const face of ['ST0', 'ST1', 'ST2', 'TR0', 'TL0']) add('STF' + face.slice(0, 2) + i + face[2], blank);
    for (const face of ['OUCH', 'EVL', 'KILL']) add('STF' + face + i, blank);
  }
  for (const key of ['STTMINUS', 'STTPRCNT', 'STARMS', 'STFB0', 'STFB1', 'STFGOD0', 'STFDEAD0', 'M_PAUSE']) add(key, blank);
  add('STBAR', patch(320, 32, () => 0));

  add('S_START');
  const target = patch(28, 56, (x, y) => x < 2 || x >= 26 || y < 2 || y >= 54 ? 0 : y < 16 ? 255 : 248, 14, 56);
  const fallen = patch(28, 6, () => 128, 14, 6);
  for (let i = 0; i < 23; i++) add('PLAY' + String.fromCharCode(65 + i) + '0', i < 7 ? target : fallen);
  for (const [prefix, count] of Object.entries({ PUNG: 4, PISG: 3, PISF: 1, BLUD: 3, PUFF: 4, TFOG: 10 }))
    for (let i = 0; i < count; i++) add(prefix + String.fromCharCode(65 + i) + '0', blank);
  add('S_END');
  add('F_START');
  for (const key of ['F_SKY1', 'FLOOR7_2', 'GRNROCK']) add(key, Buffer.alloc(4096, 37));
  add('F_END');

  // The engine looks up all episode-one switches at startup, even in a
  // map with no switches. Bind them to the same test pattern.
  const switches = 'BRCOM BRN1 BRN2 BRNGN BROWN COMM COMP DIRT EXIT GRAY GRAY1 METAL PIPE SLAD STARG STON1 STON2 STONE STRTN';
  const textures = ['DUMMY', 'WEST', 'EAST', 'SKY1', ...switches.split(' ').flatMap(s => ['SW1' + s, 'SW2' + s])];
  const walls = ['LINE', 'BLUE', 'RED'];
  for (const [i, key] of walls.entries()) add(key, patch(64, 128, (x, y) => x % 32 < 2 || y % 32 < 2 ? 0 : [77, 27, 228][i]));
  add('PNAMES', cat(offsets(walls.length), ...walls.map(name)));
  add('TEXTURE1', cat(offsets(textures.length, ...textures.map((_, i) => 4 + 4 * textures.length + 32 * i)),
    ...textures.map((key, i) => cat(name(key), offsets(0), words(64, 128), offsets(0), words(1, 0, 0, i < 3 ? i : 0, 1, 0)))));

  add('E1M1');
  const spawn = (x, type) => words(x, 0, x < 0 ? 0 : 180, type, 7);
  add('THINGS', cat(spawn(-24, 1), spawn(24, 2), ...[-24, 72, 24, 120].map(x => spawn(x, 11))));
  const sides = ['WEST', 'EAST', 'EAST', 'WEST'];
  add('LINEDEFS', cat(...sides.map((_, i) => words(i, (i + 1) % 4, 1, 0, 0, i, -1))));
  add('SIDEDEFS', cat(...sides.map(key => cat(words(0, 0), name('-'), name('-'), name(key), words(0)))));
  add('VERTEXES', words(-256, -256, -256, 256, 256, 256, 256, -256));
  add('SEGS', cat(...[16384, 0, -16384, -32768].map((a, i) => words(i, (i + 1) % 4, a, i, 0, 0))));
  add('SSECTORS', words(4, 0));
  add('NODES');
  add('SECTORS', cat(words(0, 128), name('FLOOR7_2'), name('GRNROCK'), words(224, 0, 0)));
  add('REJECT', Buffer.alloc(1));
  // A 6x6 grid with a one-cell margin. All cells share a list of four lines.
  add('BLOCKMAP', words(-384, -384, 6, 6, ...Array(36).fill(40), 0, 1, 2, 3, -1));
  return cat(Buffer.from('IWAD'), offsets(data.length, at), ...data, ...directory);
}
