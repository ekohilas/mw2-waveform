// Times two versions of the player against each other on this machine.
//
//   node tests/speed/compare.mjs [BASE]     # default: where this branch left origin/main
//
// Absolute times mean nothing on software rendering or on a shared CI runner,
// so only the ratio is used. Both versions run in one browser and take turns,
// so a busy moment on the machine hits both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, serve, launch, openPlayer } from '../lib/player.mjs';

// Sparse, typical and dense frames (0.13, 0.27 and 0.64 M samples at 960x540).
const FRAMES = [21, 251, 345];
// More frames than the player caches, so each one is decoded again, as in playback.
const CPU_FRAMES = [21, 61, 101, 141, 181, 221, 251, 301, 345, 381, 421, 461];
// The limits are above the noise measured on GitHub's runners: docs/speed-tests.md.
export const CASES = [
  { name: 'frame 960x540', scale: 1, limit: 1.02, rounds: 10 },
  { name: 'frame 1080p', scale: 2, limit: 1.02, rounds: 8 },
  { name: 'frame 4K', scale: 4, limit: 1.02, rounds: 8 },
  // JavaScript and uploads only. A few ms, so it would vanish in the times above.
  { name: 'cpu 1080p', scale: 2, limit: 1.02, rounds: 60, cpu: true },
];

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The commit to compare with: SPEED_BASE, or where HEAD left origin/main. */
export function baseCommit(ref = process.env.SPEED_BASE) {
  return ref ? git('rev-parse', '--verify', `${ref}^{commit}`) : git('merge-base', 'HEAD', 'origin/main');
}

/** Copy web/ of a commit to a temporary folder. */
function exportWeb(commit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-base-'));
  const tar = path.join(dir, 'web.tar');
  git('archive', '-o', tar, commit, 'web');
  execFileSync('tar', ['-xf', tar, '-C', dir]);
  fs.rmSync(tar);
  return dir;
}

const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** One timing for each entry: ms for a frame, or for all CPU_FRAMES together. */
function sample(page, cpu) {
  return page.evaluate(({ frames, cpu }) => {
    const { player } = window, gl = player.renderer.gl;
    const px = new Uint8Array(4);
    // gl.finish() does not wait in Chrome; a 1-px readback does
    const finish = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    const time = (list) => {
      finish();
      const t = performance.now();
      for (const i of list) player.renderOutputFrame(i);
      finish();
      return performance.now() - t;
    };
    if (!cpu) return frames.map((i) => time([i]));
    gl.drawArrays = gl.drawArraysInstanced = gl.clear = () => {};
    return [time(frames)];
  }, { frames: cpu ? CPU_FRAMES : FRAMES, cpu });
}

/**
 * Compare this checkout with the base commit. Each case gives the median over
 * the rounds of new time / base time, averaged over its frames. A case just
 * over its limit is measured again with three times the rounds before it counts.
 */
export async function compare(commit, { log = () => {} } = {}) {
  const dir = exportWeb(commit), cleanup = [() => fs.rmSync(dir, { recursive: true })];
  try {
    const now = await serve(ROOT); cleanup.unshift(now.close);
    const base = await serve(dir); cleanup.unshift(base.close);
    const browser = await launch(); cleanup.unshift(() => browser.close());
    const results = [];
    for (const { name, scale, limit, rounds, cpu = false } of CASES) {
      const pages = [await openPlayer(browser, base.url, { scale }), await openPlayer(browser, now.url, { scale })];
      const ratios = [], times = [[], []];
      const run = async (n) => {
        for (let r = 0; r < n; r++) {
          const t = [];
          for (const side of r % 2 ? [1, 0] : [0, 1]) t[side] = await sample(pages[side], cpu);
          t[0].forEach((b, k) => { (ratios[k] ||= []).push(t[1][k] / b); });
          for (const side of [0, 1]) times[side].push(t[side].reduce((a, b) => a + b, 0) / (cpu ? CPU_FRAMES.length : FRAMES.length));
        }
      };
      const ratio = () => Math.exp(ratios.reduce((a, v) => a + Math.log(median(v)), 0) / ratios.length);
      for (const p of pages) for (let i = 0; i < (cpu ? 5 : 1); i++) await sample(p, cpu);   // warm up
      await run(rounds);
      const first = ratio();
      const close = first > limit && first < limit + 0.03;      // could still be noise
      if (close) { ratios.length = 0; times[0].length = times[1].length = 0; await run(3 * rounds); }
      const res = { name, limit, ratio: ratio(), base: median(times[0]), now: median(times[1]), remeasured: close };
      results.push(res);
      log(`${name.padEnd(14)} ${res.base.toFixed(1).padStart(7)} -> ${res.now.toFixed(1).padStart(7)} ms   x${res.ratio.toFixed(3)}  (limit x${limit.toFixed(2)})${res.remeasured ? `  measured again, first x${first.toFixed(3)}` : ''}`);
      for (const p of pages) await p.close();
    }
    return results;
  } finally {
    for (const f of cleanup) await f();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commit = baseCommit(process.argv[2]);
  console.log(`base ${commit.slice(0, 7)} -> this checkout, median times on this machine`);
  const slow = (await compare(commit, { log: console.log })).filter((r) => r.ratio > r.limit);
  process.exitCode = slow.length ? 1 : 0;
}
