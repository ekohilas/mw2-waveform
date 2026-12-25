// Speed of the published pages on a real iPhone. See docs/phone-tests.md.
//   node tests/phone/measure.mjs --check              # account and phones only
//   node tests/phone/measure.mjs --device "iPhone 15" --ios 26 story=URL ...
// story=URL scrolls through a story page; still=URL watches it from the top;
// parts=URL runs phonetest.html. For story: --rest 20 stays at the top first,
// --passes 1 scrolls once.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { plan, iphones, withPhone } from './browserstack.mjs';
import { measureStill, measureStory, until } from './story.mjs';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { check: { type: 'boolean' }, device: { type: 'string', default: 'iPhone 15' }, ios: { type: 'string', default: '26' }, network: { type: 'string' },
    rest: { type: 'string', default: '0' }, passes: { type: 'string', default: '2' },
    out: { type: 'string' } },
});
const say = (s) => {
  console.log(s);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, s + '\n');
};
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

const p = await plan();
say(`Plan: ${p.name}, ${p.parallel} phones at once, ${p.running} running now.\n`);
const phones = await iphones();
if (values.check) {
  say(table(['iPhone', 'iOS'], phones.map((d) => [d.device, d.os_version])));
  process.exit();
}
const phone = phones.find((d) => d.device === values.device && d.os_version === values.ios);
if (!phone) throw new Error(`No ${values.device} with iOS ${values.ios}. On offer: ${phones.map((d) => `${d.device} (${d.os_version})`).join(', ')}`);

const results = [];
await withPhone({ ...phone, network: values.network }, 'speed', async (session) => {
  say(`## ${phone.device}, iOS ${phone.os_version}${values.network ? `, ${values.network}` : ''}\n`);
  for (const arg of positionals) {
    const [, kind, url] = arg.match(/^(story|still|parts)=(.+)$/) || [];
    if (!kind) throw new Error(`Expected story=URL, still=URL or parts=URL, not ${arg}`);
    say(`### ${url}\n`);
    try {
      if (kind === 'parts') {
        await session.go(url);
        const r = await until(session.run, () => {
          const status = document.getElementById('status').textContent;
          return /screenshot/.test(status) && {
            status, more: document.getElementById('more').textContent,
            rows: [...document.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent)),
          };
        }, 'The speed test page', 180);
        results.push({ url, ...r });
        say(`${table(r.rows[0], r.rows.slice(1))}\n\n${r.status}\n\n\`\`\`\n${r.more}\n\`\`\`\n`);
      } else {
        const { passes, changes, lost } = await (kind === 'still' ? measureStill : measureStory)(session, url,
          kind === 'still' ? {} : { rest: +values.rest, passes: +values.passes });
        results.push({ url, passes, changes, lost });
        say(table(['Pass', 'Part of page', 'pictures/s', 'fps', 'worst ms', 'script ms', 'canvas', 'download done'],
          passes.flatMap((rows, n) => rows.map((r, i) => [n + 1, `${i + 1} of ${rows.length}`, r.pictures.toFixed(1),
            r.fps.toFixed(1), r.worst.toFixed(0), r.script.toFixed(1), r.size, r.loaded ? 'yes' : 'no']))) + '\n');
        say(`Graphics cut off ${lost} times. Canvas sizes: ${changes.map((c) =>
          `${c.size} at ${c.s.toFixed(1)} s (${Math.round(c.at * 100)} % down)`).join(', ')}\n`);
      }
    } catch (e) {
      // Keep what the other pages gave: phone time is scarce.
      say(`Failed: ${e.message}\n`);
      process.exitCode = 1;
    }
  }
});
if (values.out) fs.writeFileSync(values.out, JSON.stringify({ phone, results }, null, 1));
