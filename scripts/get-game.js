// Fetch Freedoom 0.13.0, a complete free game for the Doom engine (BSD license), into games/.
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const URL_ = 'https://github.com/freedoom/freedoom/releases/download/v0.13.0/freedoom-0.13.0.zip', SHA256 = '3f9b264f3e3ce503b4fb7f6bdcb1f419d93c7b546f4df3e874dd878db9688f59';
const out = fileURLToPath(new URL('../games/', import.meta.url));
console.log('Downloading Freedoom 0.13.0 (24 MB)...');
const response = await fetch(URL_);
if (!response.ok) { console.error(`Download failed: ${response.status}`); process.exit(1); }
const zip = Buffer.from(await response.arrayBuffer());
if (createHash('sha256').update(zip).digest('hex') !== SHA256) { console.error('The download does not match the expected file. Nothing was saved.'); process.exit(1); }
mkdirSync(out, { recursive: true });
let at = zip.readUInt32LE(zip.lastIndexOf('PK\x05\x06', undefined, 'latin1') + 16);
while (zip.readUInt32LE(at) === 0x02014b50) {
  const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), name = zip.toString('utf8', at + 46, at + 46 + zip.readUInt16LE(at + 28)), local = zip.readUInt32LE(at + 42);
  const file = name.split('/').pop();
  if (/^(freedoom[12]\.wad|COPYING\.txt|CREDITS.*\.txt)$/.test(file)) {
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), data = zip.subarray(start, start + size);
    writeFileSync(out + (/wad$/.test(file) ? file : `freedoom-${file}`), method ? inflateRawSync(data) : data);
    console.log(`  games/${/wad$/.test(file) ? file : `freedoom-${file}`}`);
  }
  at += 46 + zip.readUInt16LE(at + 28) + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
}
