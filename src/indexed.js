// Experimental TAF Indexed profile 1. One stream per terminal session.
import { Encoder, advertised } from '../vendor/taf-indexed/index.mjs';

export async function detectIndexed(transport, detect) {
  let tail = '', found = false;
  function inspect(chunk) {
    const data = tail + Buffer.from(chunk).toString('latin1');
    for (const [reply] of data.matchAll(/\x1bP>\|[ -~]{1,192}\x1b\\/g))
      if (advertised(reply)) found = true;
    tail = data.slice(-200);
  }
  const pending = detect(); // TAF must acquire exclusive input before observation.
  transport.on('data', inspect);
  try { await pending; return found; }
  finally { transport.off('data', inspect); }
}

export function indexedStream(session) {
  let encoder, cols, rows;
  function clear() {
    if (!encoder) return;
    encoder = undefined;
    if (!session.closed) session.control(Buffer.from('\x1b_Ga=d,d=I,i=71,q=2;\x1b\\'));
  }
  function send({ pixels, palette }, gamma) {
    if (!session.bitmapReady || !(pixels instanceof Uint8Array) || pixels.length !== 64000 ||
        palette?.raw?.length !== 1024 || !(gamma > 0)) return false;
    if (cols !== session.cols || rows !== session.rows) clear();
    const rgb = Buffer.alloc(768);
    for (let i = 0; i < 256; i++)
      for (let k = 0; k < 3; k++)
        rgb[i*3+k] = Math.round(255 * (palette.raw[i*4+2-k]/255) ** (1/gamma));
    cols = session.cols;
    rows = session.rows;
    const next = encoder ?? new Encoder({ id: 71, cols, rows });
    const candidate = next.prepare(rgb, pixels);
    const prefix = encoder ? '\x1b[H' : '\x1b[?25l\x1b[2J\x1b[H';
    if (!session.tryBitmap(Buffer.from(prefix + candidate.wire))) return false;
    candidate.commit();
    encoder = next;
    return true;
  }
  return { send, clear };
}
