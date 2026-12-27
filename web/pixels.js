// Take an immediate copy. The game reuses its RGB565 scanlines before the
// browser's next animation frame. Expand to canvas RGBA, independent of endian.
export function rgba({ pixels, width, height, pitch = width }, data) {
  for (let y = 0, i = 0; y < height; y++) for (let x = y * pitch, end = x + width; x < end; x++) {
    const value = pixels[x], r = value >> 11, g = value >> 5 & 63, b = value & 31;
    data[i++] = r << 3 | r >> 2;
    data[i++] = g << 2 | g >> 4;
    data[i++] = b << 3 | b >> 2;
    data[i++] = 255;
  }
}
