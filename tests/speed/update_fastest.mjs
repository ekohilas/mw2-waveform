// Record the committed player as the fastest version of the cases it speeds up,
// and its JavaScript time if that got slower in trade for faster frames.
//
//   npm run test:speed:fastest                  # measure, record what is over 1 % faster
//   npm run test:speed:fastest -- "frame 4K"    # record these cases as they are, e.g. to accept a slowdown
import fs from 'node:fs';
import { CASES, LIMIT, baseCommit, git } from './compare.mjs';
import { FASTEST, measure, readFastest } from './ratchet.mjs';

if (git('status', '--porcelain', '--', 'web')) throw new Error('commit web/ first: fastest.json names a commit');
const names = process.argv.slice(2);
for (const n of names) if (!CASES.some((c) => c.name === n)) throw new Error(`no case "${n}", use: ${CASES.map((c) => c.name).join(', ')}`);

const commit = git('rev-parse', 'HEAD'), fastest = readFastest();
if (!names.length) {
  for (const [n, r] of Object.entries(await measure(baseCommit(), { log: console.log }))) {
    if (r.vsFastest < 0.99 || (r.traded && Math.max(r.vsBase, r.vsFastest ?? 1) > LIMIT)) names.push(n);
  }
}
for (const n of names) fastest[n] = commit;
fs.writeFileSync(FASTEST, JSON.stringify(fastest, null, 2) + '\n');
console.log(names.length ? `recorded ${commit.slice(0, 7)} for ${names.join(', ')}` : 'not over 1 % faster in any case, nothing recorded');
