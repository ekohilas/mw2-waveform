// Record the committed player as the fastest version of the cases it speeds up.
//
//   npm run test:speed:fastest                  # measure, record what is over 1 % faster
//   npm run test:speed:fastest -- "frame 4K"    # record these cases as they are, e.g. to accept a slowdown
import fs from 'node:fs';
import { CASES, baseCommit, compare, git } from './compare.mjs';
import { FASTEST, baseFastest, readFastest } from './ratchet.mjs';

if (git('status', '--porcelain', '--', 'web')) throw new Error('commit web/ first: fastest.json names a commit');
const names = process.argv.slice(2);
for (const n of names) if (!CASES.some((c) => c.name === n)) throw new Error(`no case "${n}", use: ${CASES.map((c) => c.name).join(', ')}`);

const commit = git('rev-parse', 'HEAD'), fastest = readFastest();
if (!names.length) {
  const ratios = await compare(baseFastest(baseCommit()), { log: console.log });
  names.push(...Object.keys(ratios).filter((n) => ratios[n] < 0.99));
}
for (const n of names) fastest[n] = commit;
fs.writeFileSync(FASTEST, JSON.stringify(fastest, null, 2) + '\n');
console.log(names.length ? `recorded ${commit.slice(0, 7)} for ${names.join(', ')}` : 'not over 1 % faster in any case, nothing recorded');
