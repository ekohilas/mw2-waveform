// How alike the drawings are to the original clip, and how much less is too much.
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { DRAWINGS, REFERENCE } from './capture.mjs';
import { clipDrawings } from './clip.mjs';

// The score of each drawing when it was last accepted, in order.
const FILE = path.join(REFERENCE, 'clip-likeness.json');
export const readAccepted = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
export const writeAccepted = (scores) => fs.writeFileSync(FILE, `[\n${scores.map((s) => `  ${s.toFixed(5)}`).join(',\n')}\n]\n`);

// How far a score may drop. Rounding on another CPU or Chromium moves it far less.
export const LIMITS = {
  drawing: 0.002,               // any one drawing
  mean: 0.0005,                 // the average over the clip
};

export const mean = (scores) => scores.reduce((a, b) => a + b) / scores.length;

/** What got less like the clip: { mean: how far the average rose, lost: [drawings], worst: drawing, ok }. */
export function judge(scores, accepted) {
  const change = scores.map((s, d) => s - accepted[d]);
  const lost = change.flatMap((c, d) => (c < -LIMITS.drawing ? [d] : []));
  const rise = mean(change);
  return { mean: rise, lost, worst: change.indexOf(Math.min(...change)), ok: !lost.length && rise >= -LIMITS.mean };
}

/**
 * Scores the drawings while the next ones are painted, because scoring takes
 * about as long as painting. add() every drawing in order, then finish().
 */
export function clipScorer() {
  const clip = clipDrawings(), scores = [];
  const lanes = Array.from({ length: 2 }, () => ({
    worker: new Worker(new URL('./likeness-worker.mjs', import.meta.url)), idle: Promise.resolve(),
  }));
  let count = 0;
  return {
    async add(drawing) {
      const d = count++, lane = lanes[d % lanes.length];
      const { value: original } = await clip.next();
      await lane.idle;                                    // so that no more than two wait in memory
      lane.idle = new Promise((resolve, reject) => {
        lane.worker.once('error', reject);
        lane.worker.once('message', (r) => { lane.worker.off('error', reject); scores[d] = r.score; resolve(); });
      });
      lane.idle.catch(() => {});                          // thrown where it is awaited
      lane.worker.postMessage([original, drawing]);
    },
    async finish() {
      await Promise.all(lanes.map((l) => l.idle));
      const { done } = await clip.next();                 // throws if the clip ended early
      if (!done || count !== DRAWINGS) throw new Error(`scored ${count} drawings; both the player and the clip should have ${DRAWINGS}`);
      return scores;
    },
    async close() {
      await clip.return();
      await Promise.all(lanes.map((l) => l.worker.terminate()));
    },
  };
}
