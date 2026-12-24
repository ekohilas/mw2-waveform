// What the look suite photographs, and how it stores and compares pictures.
// A picture is { width, height, data }, with 8-bit RGB data, top row first.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { openPlayer } from '../lib/player.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REFERENCE = path.join(HERE, 'reference');
export const RESULTS = path.join(HERE, 'results');       // written when a test fails, gitignored

// Output frames compared pixel by pixel at 960x540, chosen for what they show.
export const KEY_FRAMES = [
  { frame: 0, shows: 'the opening line' },
  { frame: 101, shows: 'tall waves' },
  { frame: 251, shows: 'bright core' },
  { frame: 345, shows: 'needle pair' },
  { frame: 421, shows: 'peak with haze' },
  { frame: 463, shows: 'ghost figure' },
  { frame: 539, shows: 'the last frame' },
];
// The larger sizes bin their blurs differently, so each has its own pictures.
// crop is [x, y, width, height]; a whole 4K picture would be several MB.
export const LARGE_FRAMES = [
  { frame: 251, scale: 2 },
  { frame: 421, scale: 2 },
  { frame: 251, scale: 4, crop: [1280, 540, 1280, 1080] },
  { frame: 421, scale: 4, crop: [1280, 540, 1280, 1080] },
];

// Every drawing, shrunk by THUMB, in one sheet with SHEET_COLS per row.
export const DRAWINGS = 270;                              // each is held for two output frames
export const THUMB = 10;
export const SHEET_COLS = 15;
export const outputFrame = (drawing) => 2 * drawing + 1;

/** Draw an output frame and read it back. */
export async function capture(page, frame, crop) {
  const b64 = await page.evaluate((i) => {
    window.player.renderOutputFrame(i);
    return window.player.pixelsBase64();
  }, frame);
  const { width, height } = await page.evaluate(() => {
    const c = window.player.renderer.canvas;
    return { width: c.width, height: c.height };
  });
  return toRgb(Buffer.from(b64, 'base64'), width, height, crop);
}

export function toRgb(rgba, width, height, [x0, y0, w, h] = [0, 0, width, height]) {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0; x < w; x++, o += 3) rgba.copy(data, o, ((y0 + y) * width + x0 + x) * 4, ((y0 + y) * width + x0 + x) * 4 + 3);
  }
  return { width: w, height: h, data };
}

/** Average n x n blocks. */
export function shrink({ width, height, data }, n) {
  const w = width / n, h = height / n, sum = new Float64Array(w * h * 3);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (Math.floor(y / n) * w + Math.floor(x / n)) * 3;
      for (let k = 0; k < 3; k++) sum[o + k] += data[i++];
    }
  }
  return { width: w, height: h, data: Buffer.from(sum.map((v) => Math.round(v / (n * n)))) };
}

/** Every reference picture: { name, take(open) }, where open(scale) gives a player page. */
export const PICTURES = [
  ...KEY_FRAMES.map(({ frame, shows }) => ({
    name: `frame-${pad(frame)}-540p`, shows, take: async (open) => capture(await open(1), frame),
  })),
  ...LARGE_FRAMES.map(({ frame, scale, crop }) => ({
    name: `frame-${pad(frame)}-${scale === 4 ? '4k-centre' : '1080p'}`,
    shows: `frame ${frame} at ${scale === 4 ? '4K, centre' : '1080p'}`,
    take: async (open) => capture(await open(scale), frame, crop),
  })),
];
function pad(n) { return String(n).padStart(3, '0'); }

/** Opens one player page and switches its size on demand. */
export function opener(browser, url) {
  let page;
  return async (scale) => {
    page ??= openPlayer(browser, url, { scale });
    await (await page).evaluate((s) => window.player.setScale(s), scale);
    return page;
  };
}

/** All drawings, shrunk, in one picture. each(drawing) also gets every one at full size. */
export async function captureSheet(page, each = () => {}) {
  const w = 960 / THUMB, h = 540 / THUMB;
  const sheet = { width: w * SHEET_COLS, height: h * Math.ceil(DRAWINGS / SHEET_COLS) };
  sheet.data = Buffer.alloc(sheet.width * sheet.height * 3);
  for (let d = 0; d < DRAWINGS; d++) {
    const drawing = await capture(page, outputFrame(d));
    paste(sheet, shrink(drawing, THUMB), ...cell(d));
    await each(drawing);
  }
  return sheet;
}
const cell = (d) => [(d % SHEET_COLS) * 960 / THUMB, Math.floor(d / SHEET_COLS) * 540 / THUMB];
export const thumb = (sheet, d) => cut(sheet, ...cell(d), 960 / THUMB, 540 / THUMB);

function paste(to, from, x, y) {
  for (let r = 0; r < from.height; r++) {
    from.data.copy(to.data, ((y + r) * to.width + x) * 3, r * from.width * 3, (r + 1) * from.width * 3);
  }
}
function cut(from, x, y, width, height) {
  const data = Buffer.alloc(width * height * 3);
  for (let r = 0; r < height; r++) {
    const o = ((y + r) * from.width + x) * 3;
    from.data.copy(data, r * width * 3, o, o + width * 3);
  }
  return { width, height, data };
}

export function readPng(file) {
  const { width, height, data } = PNG.sync.read(fs.readFileSync(file));
  return toRgb(data, width, height);
}
export function writePng(file, { width, height, data }) {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    data.copy(png.data, i * 4, i * 3, i * 3 + 3);
    png.data[i * 4 + 3] = 255;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, PNG.sync.write(png, { colorType: 2 }));
}
