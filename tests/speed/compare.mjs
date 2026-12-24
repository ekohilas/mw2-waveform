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
// Above the noise measured on GitHub's runners: docs/speed-tests.md.
export const LIMIT = 1.02;
export const CASES = [
  { name: 'frame 960x540', scale: 1, rounds: 10 },
  { name: 'frame 1080p', scale: 2, rounds: 8 },
  { name: 'frame 4K', scale: 4, rounds: 8 },
  // JavaScript and uploads only. A few ms, so it would vanish in the times above.
  { name: 'cpu 1080p', scale: 2, rounds: 60, cpu: true },
];

export const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** The commit to compare with: SPEED_BASE, or where HEAD left origin/main. */
export function baseCommit(ref = process.env.SPEED_BASE) {
  return ref ? git('rev-parse', '--verify', `${ref}^{commit}`) : git('merge-base', 'HEAD', 'origin/main');
}

/** The id of a commit's web/ folder: the same for commits with the same player. */
export function webTree(commit) {
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
  } catch {                                      // CI has a shallow clone
    const shallow = git('rev-parse', '--is-shallow-repository') === 'true';
    git('fetch', '--no-tags', ...(shallow ? ['--depth=1'] : []), 'origin', commit);
  }
  return git('rev-parse', `${commit}:web`);
}

/** Copy web/ of a commit to a temporary folder. */
function exportWeb(commit) {
  webTree(commit);                               // fetches it if needed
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
 * Compare this checkout with other commits. `commits` maps the names of the
 * cases to time to the commit to time against. Returns a map from the name to
 * the median over the rounds of new time / old time, averaged over the frames.
 * A case just past LIMIT, slower or faster, is measured again with three times
 * the rounds before it counts.
 */
export async function compare(commits, { log = () => {} } = {}) {
  const cleanup = [];
  try {
    const now = await serve(ROOT); cleanup.unshift(now.close);
    const urls = {};
    for (const commit of new Set(Object.values(commits))) {
      const dir = exportWeb(commit); cleanup.unshift(() => fs.rmSync(dir, { recursive: true }));
      const old = await serve(dir); cleanup.unshift(old.close);
      urls[commit] = old.url;
    }
    const browser = await launch(); cleanup.unshift(() => browser.close());
    const results = {};
    for (const { name, scale, rounds, cpu = false } of CASES.filter((c) => commits[c.name])) {
      const pages = [await openPlayer(browser, urls[commits[name]], { scale }), await openPlayer(browser, now.url, { scale })];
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
      const first = ratio(), past = Math.max(first, 1 / first);
      const close = past > LIMIT && past < LIMIT + 0.03;        // could still be noise
      if (close) { ratios.length = 0; times[0].length = times[1].length = 0; await run(3 * rounds); }
      results[name] = ratio();
      log(`${name.padEnd(14)} ${commits[name].slice(0, 7)} ${median(times[0]).toFixed(1).padStart(7)} -> ${median(times[1]).toFixed(1).padStart(7)} ms   x${results[name].toFixed(3)}${close ? `  measured again, first x${first.toFixed(3)}` : ''}`);
      for (const p of pages) await p.close();
    }
    return results;
  } finally {
    for (const f of cleanup) await f();
  }
}

/** The same commit for every case. */
export const allCases = (commit) => Object.fromEntries(CASES.map((c) => [c.name, commit]));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commit = baseCommit(process.argv[2]);
  console.log(`${commit.slice(0, 7)} -> this checkout, median times on this machine`);
  const slow = Object.values(await compare(allCases(commit), { log: console.log })).filter((x) => x > LIMIT);
  process.exitCode = slow.length ? 1 : 0;
}
