// Key presses and releases. Doom needs to know when a key comes up, and plain terminals never say.
//
// Two sources do: a browser page, and terminals with the kitty keyboard protocol. Both feed a
// Keyboard, which a host grants to the app as services.keyboard. Without one the app falls back to
// guessing from key repeat.
import { createKeyDecoder } from '@lowtolerance/taf/term/decoder';

export class Keyboard {
  #events = [];
  #held = new Set();
  #overflow = false;
  #cancelled = 0;
  generation = 0;
  real = false; // true once a release-aware source has spoken
  mouse = { dx: 0, buttons: 0, used: false };
  event(name, down, repeat = false, ctrl = false, key) {
    if (typeof name !== 'string' || !name || name.length > 64 || typeof down !== 'boolean') return;
    this.real = true;
    if (repeat || this.#overflow) return;
    if (this.#events.length === 256) {
      // A lost release would otherwise leave the emulator holding a key.
      // Discard the unconsumed batch, then cancel only previously sent keys.
      this.#overflow = true;
      this.#events.length = 0;
      return;
    }
    this.#events.push({ name, down, ...(ctrl && { ctrl: true }), ...(key && Object.keys(key).some(k=>k!=="ch" && k!=="name") && {key}) });
  }
  // Keep the raw edge history for observers. Gameplay ignores anything
  // received before the latest focus loss, even in the same input packet.
  blur() {
    this.generation++;
    this.#cancelled = this.#events.length;
  }
  // Cancel unapplied commands and any actions the player has already latched.
  reset() {
    this.generation++;
    this.#overflow = false;
    this.#cancelled = 0;
    this.#events = Array.from(this.#held, name => ({ name, down: false }));
    this.#held.clear();
    this.mouse.dx = this.mouse.buttons = 0;
  }
  move(dx) {
    if (!Number.isFinite(dx)) return;
    this.mouse.dx = Math.max(-4096, Math.min(4096, this.mouse.dx + dx));
    this.mouse.used = true;
  }
  buttons(bits) { this.mouse.buttons = bits; this.mouse.used = true; }
  take(activeOnly = false) {
    const cancelled = this.#cancelled;
    this.#cancelled = 0;
    if (this.#overflow) {
      this.generation++;
      this.#overflow = false;
      this.mouse.dx = this.mouse.buttons = 0;
      const releases = Array.from(this.#held, name => ({ name, down: false }));
      this.#held.clear();
      return releases;
    }
    const events = this.#events.splice(0);
    if (!events.length) return events;
    const held = new Set(this.#held);
    for (const event of events) {
      if (!event.down) held.delete(event.name);
      else if (held.size < 256 || held.has(event.name)) held.add(event.name);
      else {
        this.#overflow = true;
        return this.take();
      }
    }
    this.#held = held;
    return activeOnly && cancelled ? events.slice(cancelled) : events;
  }
}

import { keyReports } from './key-reports.js';

export const KEYS_ON = '\x1b[>31u', KEYS_OFF = '\x1b[<u';

export function kittyDecoder(keyboard, { interrupt, confirmed = false } = {}) {
  return (emit, options) => {
    const base=createKeyDecoder(emit,options);
    const reports=keyReports({
      navigation:true,clock:options?.clock,delay:options?.escapeMs,
      press:(name,down,key)=>keyboard.event(name,down,false,false,key),
      chord:name=>name==='c' ? interrupt?.() : emit({name,ctrl:true}),
      expire:()=>emit({name:'escape'}),
      blur:()=>keyboard.blur?.(),
    });
    return {
      write(data) {
        if (!confirmed && !keyboard.real && !/\x1b\[[\d;:]*(u|:\d+[A-Z~])/.test(data)) return base.write(data);
        const left=reports.filter(data);
        if (left.length) base.write(left);
      },
      reset() { reports.reset(); base.reset(); },
    };
  };
}
