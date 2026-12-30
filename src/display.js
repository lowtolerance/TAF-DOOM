import { indexedStream } from './indexed.js';
// Node byte hosts own the terminal protocol. Players can only submit pixels.
import { bitmapSurface, graphicsMode } from '@lowtolerance/taf/term/bitmap';
import { capabilitiesFor } from '@lowtolerance/taf/term/client';
import { W, H } from './engine.js';

// Keep the raster placement, original palette samples and the entire bottom
// status strip. Repeated runs cost less in both Kitty's zlib and Sixel's RLE.
function simplify(src, dst) {
  const end = W * (H - 32);
  for (let row = 0; row < end; row += W * 2) {
    for (let i = row; i < row + W; i += 2)
      dst[i] = dst[i + 1] = dst[i + W] = dst[i + W + 1] = src[i];
  }
  dst.set(src.subarray(end, W * H), end);
}

export function terminalDisplay(session, transport, request, now = () => performance.now(), idx1 = false) {
  if (transport.cells || graphicsMode(transport.caps, request) === 'text') return;
  const stream = idx1 && request === 'auto' ? indexedStream(session) : undefined;
  let surface, signature, previous, last, closed = false, scratch;
  let compact = false, stableSince, clean = 0, palette;
  const retryAt = { scene: 0, overlay: 0 };
  const counters = { submitted: 0, reused: 0, fallback: 0, deferred: 0, compact: 0 };
  function release() {
    surface?.release(session);
    previous = undefined;
  }
  const display = Object.freeze({
    invalidate,
    get enabled() {
      return !closed && !session.closed && graphicsMode(transport.caps, request) !== 'text';
    },
    presentIndexed(frame, gamma) {
      if (!stream || !display.enabled || !session.bitmapReady ||
          graphicsMode(transport.caps, request) !== 'kitty') return false;
      if (previous) release();
      if (!stream.send(frame, gamma)) return false;
      last = 'idx1';
      counters.submitted++;
      return true;
    },
    present(frame) {
      stream?.clear();
      if (!display.enabled || !session.bitmapReady) { release(); return false; }
      const caps = transport.caps, mode = graphicsMode(caps, request);
      const key = [mode, caps.cellWidth, caps.cellHeight, caps.sixelColors,
        session.cols, session.rows, frame.width, frame.height].join('/');
      if (key !== signature) {
        release();
        surface = undefined;
        signature = key;
        retryAt.scene = retryAt.overlay = 0;
        compact = false;
        clean = 0;
      }
      // Encoding Sixel can cost most of a tic. If an image did not fit
      // the link budget, stay on cells briefly. A costly overlay should
      // not prevent a smaller scene from resuming as soon as it closes.
      const time = now(), kind = frame.overlay ? 'overlay' : 'scene';
      if (time < retryAt[kind]) { counters.deferred++; return false; }
      const { maxFPS, linkQuality } = capabilitiesFor(session);
      if (maxFPS <= 8 || linkQuality !== 'normal') compact = true;
      if (maxFPS < 20 || linkQuality !== 'normal') clean = 0;
      const reduce = compact && !frame.overlay && frame.width === W && frame.height === H &&
        (frame.pitch ?? W) === W && frame.pixels instanceof Uint16Array && frame.pixels.length === W * H;
      if (reduce) {
        scratch ??= { width: W, height: H, pixels: new Uint16Array(W * H) };
        simplify(frame.pixels, scratch.pixels);
        frame = scratch;
      }
      const colors = reduce && mode === 'sixel' ? Math.min(16, caps.sixelColors ?? 256) : caps.sixelColors;
      if (!surface || palette !== colors) {
        release();
        palette = colors;
        surface = bitmapSurface({ ...caps, sixelColors: colors }, request);
        if (!session.bitmapReady) return false; // cleanup itself can block
      }
      // The player mutates one buffer. Compare its contents before compression.
      const bytes = Buffer.from(frame.pixels.buffer, frame.pixels.byteOffset, frame.pixels.byteLength);
      if (previous?.equals(bytes)) { counters.reused++; return true; }
      if (!surface.present(session, frame, { clear: true })) {
        counters.fallback++;
        retryAt[kind] = time + 2000;
        if (kind === 'scene') compact = true;
        clean = 0;
        previous = undefined;
        return false;
      }
      counters.submitted++;
      if (reduce) {
        counters.compact++;
        // The smaller frame itself raises TAF's byte-based FPS estimate.
        // Require sustained headroom and actual writes before upgrading.
        if (maxFPS >= 20 && linkQuality === 'normal') {
          if (!clean) stableSince = time;
          if (++clean >= 8 && time - stableSince >= 2000) compact = false;
        }
      }
      last = surface.mode;
      if (previous?.length !== bytes.length) previous = Buffer.allocUnsafe(bytes.length);
      bytes.copy(previous);
      return true;
    },
  });
  // Ordinary flushes, including menus, retire an exclusive bitmap in TAF.
  // Invalidate our copy too, even if the next frame is byte-for-byte identical.
  function invalidate() { stream?.clear(); previous = undefined; }
  transport.on('resize', invalidate);
  return {
    display,
    report: () => ({ ...counters, lastProtocol: last ?? 'text' }),
    close() {
      stream?.clear();
      closed = true;
      transport.off('resize', invalidate);
      release();
      if (last && !session.closed) session.control(Buffer.from('\x1b[?25h'));
    },
  };
}
