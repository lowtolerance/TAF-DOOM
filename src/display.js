// Node byte hosts own the terminal protocol. Players can only submit pixels.
import { bitmapSurface, graphicsMode } from '@lowtolerance/taf/term/bitmap';

export function terminalDisplay(session, transport, request) {
  if (transport.cells || graphicsMode(transport.caps, request) === 'text') return;
  let surface, signature, previous, last, closed = false;
  const counters = { submitted: 0, reused: 0, fallback: 0 };
  function release() {
    surface?.release(session);
    previous = undefined;
  }
  const display = Object.freeze({
    invalidate,
    get enabled() {
      return !closed && !session.closed && graphicsMode(transport.caps, request) !== 'text';
    },
    present(frame) {
      if (!display.enabled || !session.bitmapReady) { release(); return false; }
      const caps = transport.caps;
      const key = [graphicsMode(caps, request), caps.cellWidth, caps.cellHeight, caps.sixelColors,
        session.cols, session.rows, frame.width, frame.height].join('/');
      if (key !== signature) {
        release();
        surface = bitmapSurface(caps, request);
        signature = key;
      }
      // The player mutates one buffer. Compare its contents before compression.
      const bytes = Buffer.from(frame.pixels.buffer, frame.pixels.byteOffset, frame.pixels.byteLength);
      if (previous?.equals(bytes)) { counters.reused++; return true; }
      if (!surface.present(session, frame, { clear: true })) {
        counters.fallback++;
        previous = undefined;
        return false;
      }
      counters.submitted++;
      last = surface.mode;
      if (previous?.length !== bytes.length) previous = Buffer.allocUnsafe(bytes.length);
      bytes.copy(previous);
      return true;
    },
  });
  // Ordinary flushes, including menus, retire an exclusive bitmap in TAF.
  // Invalidate our copy too, even if the next frame is byte-for-byte identical.
  function invalidate() { previous = undefined; }
  transport.on('resize', invalidate);
  return {
    display,
    report: () => ({ ...counters, lastProtocol: last ?? 'text' }),
    close() { closed = true; transport.off('resize', invalidate); release(); },
  };
}
