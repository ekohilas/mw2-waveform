import zlib from 'node:zlib';

/** A PNG photo (8-bit RGB or RGBA) as a small grey one: `width` px wide, 4 bits a pixel. */
export function thumb(png, width) {
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20), n = png[25] === 6 ? 4 : 3, row = w * n;
  const parts = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)), px = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const a = i < n ? 0 : px[y * row + i - n], b = y ? px[(y - 1) * row + i] : 0, c = i < n || !y ? 0 : px[(y - 1) * row + i - n];
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      px[y * row + i] = raw[y * (row + 1) + 1 + i] + guess;
    }
  }
  const height = Math.round(h * width / w), sum = new Float64Array(width * height), count = new Float64Array(width * height);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = Math.min(height - 1, Math.floor(y * height / h)) * width + Math.floor(x * width / w), o = y * row + x * n;
    sum[i] += (px[o] * 2 + px[o + 1] * 5 + px[o + 2]) / 8;
    count[i]++;
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const line = Math.ceil(width / 2), grey = Buffer.alloc((line + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    grey[y * (line + 1) + 1 + (x >> 1)] |= Math.round(sum[y * width + x] / count[y * width + x] / 17) << (x % 2 ? 0 : 4);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head[8] = 4;
  return Buffer.concat([png.subarray(0, 8), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(grey, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
