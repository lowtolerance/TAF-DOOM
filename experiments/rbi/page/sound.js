// Plays what the packets name. Every sound and song here came down the line first.
import { defineBank } from './audio/bank.js';
import { createUnlock } from './audio/web/unlock.js';

export function createSound() {
  const unlock = createUnlock(true), assets = new Map(), channels = new Map(), lumps = new Map();
  let context, node, voice = 0, music = 0, song = 0, volume = 64, muted = false, store;
  const post = m => node?.port.postMessage(m), id = n => 'lump-' + n;
  const add = (n, sound) => { try { const a = defineBank({ [id(n)]: sound }).get(id(n)); assets.set(n, a); post({ op: 'asset', asset: a }); return true; } catch { return false; } };
  const place = (v, pan) => ({ gain: v / 127, pan: Math.max(-1, Math.min(1, (pan - 128) / 127)) });
  const stop = v => post({ op: 'stop', voice: v, immediate: false });
  const level = () => muted ? 0 : 1;
  // A song starts when it and the instruments have both arrived.
  function tune() {
    if (!song || music || !node || !store) return;
    if (!assets.has(song)) {
      const data = store.lumps.get(song), all = [...store.lumps.values()].find(p => p.size === 11908);
      if (!data?.ready || !all?.ready || !add(song, { fm: { song: data.b, instruments: all.b }, voices: 18, loop: true, gain: .8 })) return;
    }
    music = ++voice;
    post({ op: 'start', voice: music, asset: id(song), channel: 'music', level: level(), gain: volume / 127 });
  }
  return {
    hooks: {
      clip(n, pcm, rate) { add(n, { sample: pcm, raw: { rate, bits: 8 }, gain: .6 }); },
      play({ id: n, channel, volume: v, pan }) {
        if (channels.has(channel)) stop(channels.get(channel));
        channels.delete(channel);
        if (!assets.has(n)) return; // still on its way: it will be there next time
        channels.set(channel, ++voice);
        post({ op: 'start', voice, asset: id(n), channel: 'effects', level: level(), ...place(v, pan) });
      },
      adjust({ channel, volume: v, pan }) { if (channels.has(channel)) post({ op: 'adjust', voice: channels.get(channel), ...place(v, pan) }); },
      stop(channel) { if (channels.has(channel)) stop(channels.get(channel)); channels.delete(channel); },
      song(what, n, value) {
        if (what === 'volume') { volume = value; if (music) post({ op: 'adjust', voice: music, gain: value / 127, pan: 0 }); }
        else if (what === 'play' || what === 'stop') { if (music) stop(music); music = 0; song = what === 'play' ? n : 0; }
        else if (music) post({ op: what, voice: music });
      },
    },
    /** After each packet, in case a song has just finished arriving. */
    tick(from) { store = from; tune(); },
    reset() { post({ op: 'clear' }); channels.clear(); music = song = 0; },
    /** From a tap. */
    async start() {
      unlock.ask();
      if (context) return;
      try {
        context = new AudioContext({ latencyHint: 'interactive' });
        await unlock.open(context);
        await context.audioWorklet.addModule('./audio/web/worklet.js');
        node = new AudioWorkletNode(context, 'taf-audio', { numberOfInputs: 0, outputChannelCount: [2] });
        node.connect(context.destination);
        for (const a of assets.values()) post({ op: 'asset', asset: a });
      } catch { /* The game goes on in silence. */ }
    },
    mute(on) { muted = on; if (context) on ? context.suspend() : context.resume(); },
    get on() { return !!node; }, get parts() { return { context, node, assets, music }; },
  };
}
