// How far apart two pictures may be before the look counts as changed.
import fs from 'node:fs';
import path from 'node:path';
import { RESULTS, writePng } from './capture.mjs';

// Software rendering can round differently on another CPU or Chromium, so the
// limits leave room for that. They are far below what an eye can see.
const LIT = 8;                  // a pixel is part of the drawing above this level, of 255
const FAR = 3;                  // a channel this many levels off is a visible change
export const LIMITS = {
  mean: 0.1,                    // average difference over the lit channels, in levels
  far: 0,                       // pixels with a channel more than FAR levels off
};

export function compare(actual, expected) {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(`the picture is ${actual.width}x${actual.height}, the reference ${expected.width}x${expected.height}`);
  }
  const a = actual.data, b = expected.data;
  let sum = 0, lit = 0, far = 0, max = 0;
  for (let i = 0; i < a.length; i += 3) {
    let worst = 0;
    for (let k = i; k < i + 3; k++) {
      const d = Math.abs(a[k] - b[k]);
      if (a[k] > LIT || b[k] > LIT) { sum += d; lit++; }
      if (d > worst) worst = d;
    }
    if (worst > FAR) far++;
    if (worst > max) max = worst;
  }
  return { mean: lit ? sum / lit : 0, far, max };
}

export const same = (r) => r.mean <= LIMITS.mean && r.far <= LIMITS.far;
export const describe = (r) => `mean ${r.mean.toFixed(3)} (limit ${LIMITS.mean}), ${r.far} pixels more than ${FAR} levels off (limit ${LIMITS.far}), largest ${r.max}`;

/** Throws when the pictures differ, and leaves reference | actual | difference x 16 in RESULTS. */
export function assertSame(name, actual, expected) {
  const r = compare(actual, expected);
  const file = path.join(RESULTS, `${name}.png`);
  if (same(r)) { fs.rmSync(file, { force: true }); return r; }
  writePng(file, sideBySide(actual, expected));
  throw new Error(`${name} looks different: ${describe(r)}.\nReference, actual and difference x 16, side by side: ${path.relative(process.cwd(), file)}`);
}

/** expected | actual | difference x gain */
export function sideBySide(actual, expected, gain = 16) {
  const { width, height } = expected, row = width * 3;
  const data = Buffer.alloc(row * 3 * height);
  for (let y = 0; y < height; y++) {
    const o = y * row * 3;
    expected.data.copy(data, o, y * row, (y + 1) * row);
    actual.data.copy(data, o + row, y * row, (y + 1) * row);
    for (let i = 0; i < row; i++) {
      data[o + 2 * row + i] = Math.min(255, gain * Math.abs(actual.data[y * row + i] - expected.data[y * row + i]));
    }
  }
  return { width: width * 3, height, data };
}
