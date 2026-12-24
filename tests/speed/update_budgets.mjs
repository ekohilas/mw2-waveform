// Write the player's current work to budgets.json: npm run test:speed:update
import fs from 'node:fs';
import { serve, launch, openPlayer } from '../lib/player.mjs';
import { countGl, measureClip } from './work.mjs';

const server = await serve(), browser = await launch();
const budgets = {};
for (const scale of [1, 2, 4]) {
  const page = await openPlayer(browser, server.url, { scale, init: countGl });
  budgets[scale] = (await measureClip(page)).budget;
  await page.close();
}
await browser.close();
await server.close();
fs.writeFileSync(new URL('budgets.json', import.meta.url), JSON.stringify(budgets, null, 2) + '\n');
console.log(JSON.stringify(budgets, null, 2));
