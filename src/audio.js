// Doom's sounds and music on TAF's audio engine. Uses no Node or browser APIs.
import { defineBank } from '@lowtolerance/taf-audio/bank';

const latin = new TextDecoder('latin1'), id = lump => `lump-${lump}`;

/** The lumps in a game file, named, in order. */
function lumpsOf(wad) {
  const v = new DataView(wad.buffer, wad.byteOffset, wad.byteLength), count = v.getInt32(4, true), from = v.getInt32(8, true), lumps = [];
  for (let i = 0; i < count; i++) {
    const at = from + i * 16, start = v.getInt32(at, true), size = v.getInt32(at + 4, true);
    lumps.push({ i, name: latin.decode(wad.subarray(at + 8, at + 16)).replace(/\0.*$/s, '').toUpperCase(), data: wad.subarray(start, start + size) });
  }
  return lumps;
}
const instrumentsOf = lumps => lumps.find(l => l.name === 'GENMIDI')?.data;
const songOf = (song, instruments) => ({ fm: { song, instruments }, voices: 18, loop: true, fadeOut: 0.15, gain: 0.8 });
// A sound that cannot be read is silent. It should not keep anyone from playing.
const bankOf = sounds => defineBank(sounds, { onskip() {} });

/** Every sound and song in a game file, named by its place there. */
export function doomBank(wad) {
  const lumps = lumpsOf(wad), instruments = instrumentsOf(lumps), sounds = {};
  for (const { i, name, data } of lumps) {
    if (/^DS/.test(name) && data.length > 40 && (data[0] | data[1] << 8) === 3) {
      // Eight bytes of heading, then samples with 16 of padding at each end.
      const rate = data[2] | data[3] << 8, n = Math.min(data.length - 8, data[4] | data[5] << 8 | data[6] << 16) - 32;
      if (n > 0) sounds[id(i)] = { sample: data.subarray(24, 24 + n), raw: { rate, bits: 8 }, gain: 0.6 };
    } else if (/^D_/.test(name) && instruments) sounds[id(i)] = songOf(data, instruments);
  }
  return bankOf(sounds);
}

/** One song at a time, for a host that has others waiting: reading them all takes half a second. */
export function doomSongs(wad) {
  const lumps = lumpsOf(wad), instruments = instrumentsOf(lumps), ready = new Map();
  return lump => {
    if (!ready.has(lump)) { const l = lumps[lump]; ready.set(lump, l && /^D_/.test(l.name) && instruments ? bankOf({ [id(lump)]: songOf(l.data, instruments) }).get(id(lump)) : undefined); }
    return ready.get(lump);
  };
}

/** What createDoom wants as `sound`, from the service of an engine that holds doomBank. */
export function doomSound(audio) {
  const channels = new Map();
  let music = null, volume = 64;
  const place = (v, pan) => ({ gain: v / 127, pan: (pan - 128) / 127 });
  return {
    play({ id: lump, channel, volume: v, pan }) { this.stop(channel); channels.set(channel, audio.play(id(lump), place(v, pan))); },
    adjust({ channel, volume: v, pan }) { channels.get(channel)?.adjust(place(v, pan)); },
    stop(channel) { channels.get(channel)?.stop(); channels.delete(channel); },
    song(what, lump, value) {
      if (what === 'volume') { volume = value; music?.adjust({ gain: value / 127 }); }
      else if (what === 'play') { music?.stop(); music = audio.play(id(lump), { gain: volume / 127 }); }
      else if (what === 'stop') { music?.stop(); music = null; }
      else music?.[what]();
    },
  };
}
