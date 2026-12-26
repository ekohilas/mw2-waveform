// Speed of the published pages on a real iPhone. See docs/phone-tests.md.
//   node tests/phone/measure.mjs --check       # only show the phone; uses no testing time
//   node tests/phone/measure.mjs story=URL     # scroll through a story page
//   node tests/phone/measure.mjs still=URL     # watch it from the top
//   node tests/phone/measure.mjs look=URL --at 0.5,0.7   # photograph it, scrolled half way and 70 %
// For story: --rest 20 stays at the top first, --passes 1 scrolls once.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { plan, iphones, withPhone } from './browserstack.mjs';
import { thumb } from './thumb.mjs';
import { lookAt, measureStill, measureStory } from './story.mjs';

// The phone to be fast on, then its closest match: the same chip, and a
// slightly larger screen. The first one on offer is used.
const PHONES = ['iPhone 12 mini', 'iPhone 12'];

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    check: { type: 'boolean' }, network: { type: 'string' },
    rest: { type: 'string', default: '0' }, passes: { type: 'string', default: '2' }, at: { type: 'string', default: '0' },
  },
});
const pages = positionals.map((arg) => {
  const [, kind, url] = arg.match(/^(story|still|look)=(https:\/\/.+)$/) || [];
  if (!kind) throw new Error(`Expected story=, still= or look= and an https:// address, not ${arg}`);
  return { kind, url };
});
const say = (s) => {
  console.log(s);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + '\n');
};
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

const p = await plan();
say(`Plan: ${p.name}, ${p.parallel} phones at once, ${p.running} running now.\n`);
const offer = await iphones();
const phone = PHONES.map((name) => offer.filter((d) => d.device === name)
  .sort((a, b) => b.os_version - a.os_version)[0]).find(Boolean);
if (!phone) throw new Error(`BrowserStack offers neither ${PHONES.join(' nor ')}`);
say(`## ${phone.device}, iOS ${phone.os_version}${values.network ? `, ${values.network}` : ''}\n`);

if (!values.check && !pages.length) throw new Error('No page to measure');
if (!values.check) await withPhone({ ...phone, network: values.network }, 'speed', async (session) => {
  for (const { kind, url } of pages) {
    say(`### ${url}\n`);
    try {
      if (kind === 'look') {
        for (const [i, { at, png, state }] of (await lookAt(session, url, values.at.split(',').map(Number))).entries()) {
          fs.mkdirSync('tests/phone/results', { recursive: true });
          fs.writeFileSync(`tests/phone/results/${i + 1}-at-${at}.png`, png);
          say(`- ${i + 1}, ${Math.round(at * 100)} % down: ${state}`);
          // For whoever can read the log but not fetch the artifact.
          console.log(`  small: data:image/png;base64,${thumb(png, 195).toString('base64')}`);
        }
        continue;
      }
      const { passes, changes, lost, open } = kind === 'still' ? await measureStill(session, url)
        : await measureStory(session, url, { rest: +values.rest, passes: +values.passes });
      say(table(['Pass', 'Part of page', 'pictures/s', 'fps', 'worst ms', 'script ms', 'canvas', 'download done'],
        passes.flatMap((rows, n) => rows.map((r, i) => [n + 1, `${i + 1} of ${rows.length}`, r.pictures.toFixed(1),
          r.fps.toFixed(1), r.worst.toFixed(0), r.script.toFixed(1), r.size, r.loaded ? 'yes' : 'no']))) + '\n');
      const at = (s) => (s === null ? 'unknown' : `${s.toFixed(1)} s`);
      say(`After opening the page: text at ${at(open.text)}, first picture at ${at(open.picture)}, playing at ${at(open.playing)}, download done at ${at(open.loaded)}\n`);
      say(`Graphics cut off ${lost} times. Canvas sizes: ${changes.map((c) =>
        `${c.size} at ${c.s.toFixed(1)} s (${Math.round(c.at * 100)} % down)`).join(', ')}\n`);
    } catch (e) {
      // Keep what the other pages gave: phone time is scarce.
      say(`Failed: ${e.message}\n`);
      process.exitCode = 1;
    }
  }
});
