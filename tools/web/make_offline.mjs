// Fill in the list of files that sw.js keeps for offline, in a built site. Any changed file
// changes sw.js, which is how browsers notice a new version.
//
//   node tools/web/make_offline.mjs build
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const site = process.argv[2], worker = path.join(site, 'sw.js'), EMPTY = 'const FILES = null;';
const files = {};
for (const entry of fs.readdirSync(site, { recursive: true }).sort()) {
  const file = path.join(site, entry), name = entry.split(path.sep).join('/');
  if (name === 'sw.js' || name.split('/').some((part) => part.startsWith('.')) || !fs.statSync(file).isFile()) continue;
  files[name] = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
const source = fs.readFileSync(worker, 'utf8');
if (!source.includes(EMPTY)) throw new Error(`${worker} has no "${EMPTY}" to fill in`);
fs.writeFileSync(worker, source.replace(EMPTY, () => `const FILES = ${JSON.stringify(files)};`));
console.log(`${Object.keys(files).length} files are kept for offline`);
