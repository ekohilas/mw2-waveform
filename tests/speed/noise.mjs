// How far do the timings differ when nothing changed, and how small a slowdown shows?
//
//   node tests/speed/noise.mjs [PERCENT...]     # default: 0 0 3 5
//
// Times the committed player against itself, as compare.mjs does. For PERCENT
// above 0, one side also waits for that share of each frame's time, so the
// true slowdown is known. Prints every timing as a JSON line, for
// noise_report.py. Needed only when the limits in compare.mjs are set.
import os from 'node:os';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { CASES, CPU_FRAMES, FRAMES, exportWeb, median, sample } from './compare.mjs';
import { countGl, measureClip } from './work.mjs';

const percents = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [0, 0, 3, 5];
const print = (o) => console.log('NOISE ' + JSON.stringify(o));
const server = await serve(exportWeb('HEAD'));

for (const percent of percents) {
  const browser = await launch();
  for (const { name, scale, rounds, cpu = false } of CASES) {
    const pages = [await openPlayer(browser, server.url, { scale }), await openPlayer(browser, server.url, { scale })];
    for (const p of pages) for (let i = 0; i < (cpu ? 5 : 1); i++) await sample(p, cpu);   // warm up
    if (percent) {
      const s = [];
      for (let i = 0; i < 5; i++) s.push(await sample(pages[0], cpu));
      const wait = Object.fromEntries((cpu ? CPU_FRAMES : FRAMES).map((f, k) =>
        [f, percent / 100 * (cpu ? median(s.map((v) => v[0])) / CPU_FRAMES.length : median(s.map((v) => v[k])))]));
      await pages[1].evaluate((wait) => {
        const { player } = window, render = player.renderOutputFrame;
        player.renderOutputFrame = (i) => {
          const end = performance.now() + wait[i];
          while (performance.now() < end);
          return render(i);
        };
      }, wait);
    }
    const base = [], now = [];
    for (let r = 0; r < rounds * (percent ? 1 : 2); r++) {
      for (const side of r % 2 ? [1, 0] : [0, 1]) (side ? now : base).push((await sample(pages[side], cpu)).map((v) => +v.toFixed(3)));
    }
    print({ name, percent, rounds, base, now });
    for (const p of pages) await p.close();
  }
  await browser.close();
}

// Are the work counts the same on every machine, to the last digit?
const browser = await launch();
for (const scale of [1, 2, 4]) {
  const page = await openPlayer(browser, server.url, { scale, init: countGl });
  print({ work: scale, cpu: os.cpus()[0].model, ...(await measureClip(page)).budget });
}
await browser.close();
await server.close();
