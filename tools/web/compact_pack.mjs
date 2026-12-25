// Rewrite a quantised trace pack so that gzip shrinks it further, by about a fifth.
//
//   node tools/web/compact_pack.mjs web/data/traces.bin build/data/traces.bin
//
// Lossless, and the same size before compression. The deploy build runs this,
// so the committed pack stays as it is. Within each frame:
//   x, y   difference to the previous vertex (mod 2^16), low bytes then high bytes
//   haze   low bytes then high bytes
// `"delta": true` in the index tells web/webgl2/pack.js to undo it. Every
// frame is decoded from both packs and compared before the file is written.
import fs from 'node:fs';
import path from 'node:path';
import { parsePack, decodeFrame } from '../../web/webgl2/pack.js';

const [src, dst] = process.argv.slice(2);
if (!dst) throw new Error('usage: compact_pack.mjs IN OUT');
const file = fs.readFileSync(src);
const pack = parsePack(file.buffer.slice(file.byteOffset, file.byteOffset + file.length));
const { meta, base } = pack;
if (meta.dtype !== 'q16' || meta.delta) throw new Error(`${src} is not a plain quantised pack`);

const body = new Uint8Array(pack.buf.slice(base));
function splitBytes(off, n, delta) {
  const v = new Uint16Array(pack.buf, base + off, n);
  for (let i = 0, prev = 0; i < n; i++) {
    const d = (v[i] - prev) & 0xffff;
    if (delta) prev = v[i];
    body[off + i] = d & 0xff;
    body[off + n + i] = d >> 8;
  }
}
for (const fr of meta.frames) {
  splitBytes(fr.off.x, fr.n_verts, true);
  splitBytes(fr.off.y, fr.n_verts, true);
  splitBytes(fr.off.haze, 3 * fr.haze_shape[0] * fr.haze_shape[1], false);
}

const { frames, ...head } = meta;
let json = JSON.stringify({ ...head, delta: true, frames });
json += ' '.repeat((4 - (12 + Buffer.byteLength(json)) % 4) % 4);
const start = Buffer.alloc(12);
start.write('MW2T', 'latin1');
start.writeUInt32LE(meta.version, 4);
start.writeUInt32LE(Buffer.byteLength(json), 8);
const out = Buffer.concat([start, Buffer.from(json), body]);

const packed = parsePack(out.buffer.slice(out.byteOffset, out.byteOffset + out.length));
for (const { c } of meta.frames) {
  const a = decodeFrame(pack, c), b = decodeFrame(packed, c);
  for (const k of ['lens', 'x', 'y', 'b', 'u', 'haze', 'tint']) {
    if (Buffer.compare(Buffer.from(a[k].buffer, a[k].byteOffset, a[k].byteLength),
                       Buffer.from(b[k].buffer, b[k].byteOffset, b[k].byteLength))) throw new Error(`frame ${c}: ${k} differs`);
  }
}
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.writeFileSync(dst, out);
console.log(`${dst}: ${meta.frames.length} frames verified, ${(out.length / 1e6).toFixed(1)} MB`);
