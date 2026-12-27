// Releases follow the original press, even if Shift or the menu changed since.
// Two fingers or two physical keys may be holding the same action.
export function controls(keyboard) {
  const held = new Map();
  function release(source) {
    const name = held.get(source);
    if (!name) return;
    held.delete(source);
    if (![...held.values()].includes(name)) keyboard.event(name, false);
  }
  function press(source, name, ctrl = false) {
    if (held.get(source) === name) return;
    release(source);
    if (![...held.values()].includes(name)) keyboard.event(name, true, false, ctrl);
    held.set(source, name);
  }
  function reset() { held.clear(); keyboard.reset(); }
  return { press, release, reset };
}

const NAMES = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'enter', Escape: 'escape', Tab: 'tab', Backspace: 'backspace', Shift: 'shift', Control: 'ctrl', Alt: 'alt', Pause: 'pause' };

// Each run owns its listeners. No repeated handlers or stale controls on replay.
export function bindInput({ canvas, keyboard, menu, useText, signal }) {
  const { press, release, reset } = controls(keyboard);
  const on = (target, name, fn) => target.addEventListener(name, fn, { signal });
  const stick = document.getElementById('stick'), knob = stick.firstElementChild;
  let drag, stickId;
  function clear() {
    drag = stickId = undefined;
    knob.style.transform = '';
    reset();
  }
  on(window, 'blur', clear);
  on(window, 'pagehide', clear);
  on(document, 'visibilitychange', () => { if (document.hidden) clear(); });
  on(document, 'pointerlockchange', () => { if (document.pointerLockElement !== canvas) clear(); });
  signal.addEventListener('abort', clear, { once: true });

  on(canvas, 'keydown', event => {
    if (event.metaKey || (event.key === 'Tab' && event.shiftKey)) return;
    const name = NAMES[event.key] ?? (/^F\d+$/.test(event.key) || event.key.length === 1 ? event.key.toLowerCase() : null);
    if (!name || /^f(5|11|12)$/.test(name)) return;
    event.preventDefault();
    if (event.repeat) return;
    if (name === 'b' && event.ctrlKey) useText();
    press(event.code || event.key, name, event.ctrlKey);
  });
  on(window, 'keyup', event => release(event.code || event.key));

  // With a hybrid mouse/touch device use the event source, not the primary pointer.
  on(canvas, 'contextmenu', event => event.preventDefault());
  on(canvas, 'mousedown', event => {
    if (event.sourceCapabilities?.firesTouchEvents) return;
    if (document.pointerLockElement === canvas) keyboard.buttons(event.buttons & 3);
    else if (typeof canvas.requestPointerLock === 'function') {
      try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* keyboard remains available */ }
    }
  });
  on(window, 'mouseup', event => { if (document.pointerLockElement === canvas) keyboard.buttons(event.buttons & 3); });
  on(window, 'mousemove', event => { if (document.pointerLockElement === canvas) keyboard.move(event.movementX * 5); });

  const endings = ['pointerup', 'pointercancel', 'lostpointercapture'];
  on(canvas, 'pointerdown', event => {
    canvas.focus();
    if (event.pointerType === 'mouse') return;
    event.preventDefault();
    if (menu()) {
      keyboard.event('enter', true);
      keyboard.event('enter', false);
    } else if (!drag) {
      drag = { id: event.pointerId, x: event.clientX };
      canvas.setPointerCapture(event.pointerId);
    }
  });
  on(canvas, 'pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    keyboard.move((event.clientX - drag.x) * 9);
    drag.x = event.clientX;
  });
  for (const name of endings) on(canvas, name, event => { if (drag?.id === event.pointerId) drag = undefined; });

  for (const button of document.querySelectorAll('[data-key]')) {
    const key = () => menu() && ['ctrl', ' '].includes(button.dataset.key) ? 'enter' : button.dataset.key;
    on(button, 'pointerdown', event => {
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      press(event.pointerId, key());
    });
    for (const name of endings) on(button, name, event => release(event.pointerId));
    on(button, 'click', event => {
      if (event.pointerType || event.detail !== 0 || event.sourceCapabilities?.firesTouchEvents) return; // keyboard or assistive activation
      press(button, key());
      release(button);
      canvas.focus();
    });
  }

  function move(event) {
    const r = stick.getBoundingClientRect();
    let x = (event.clientX - r.left) / r.width * 2 - 1, y = (event.clientY - r.top) / r.height * 2 - 1;
    const far = Math.max(1, Math.hypot(x, y));
    x /= far; y /= far;
    knob.style.transform = `translate(${x * 75}%, ${y * 75}%)`;
    if (Math.abs(x) > .4) press('horizontal', x < 0 ? 'left' : 'right'); else release('horizontal');
    if (Math.abs(y) > .35) press('vertical', y < 0 ? 'up' : 'down'); else release('vertical');
  }
  on(stick, 'pointerdown', event => {
    event.preventDefault();
    if (stickId !== undefined) return;
    stickId = event.pointerId;
    stick.setPointerCapture(stickId);
    move(event);
  });
  on(stick, 'pointermove', event => { if (event.pointerId === stickId) move(event); });
  for (const name of endings) on(stick, name, event => {
    if (event.pointerId !== stickId) return;
    stickId = undefined;
    knob.style.transform = '';
    release('horizontal');
    release('vertical');
  });
}
