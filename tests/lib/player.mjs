// Shared harness: serve a checkout and open the WebGL2 player in headless Chromium.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// require() rather than import: it also finds a globally installed Playwright.
const { chromium } = createRequire(import.meta.url)('playwright');

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript' };

/** Static server for a checkout's root. Returns { url, close }. `special` may answer a request itself, and then returns true. */
export async function serve(root = ROOT, special = () => false) {
  const server = http.createServer((req, res) => {
    if (special(req, res)) return;
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const st = p.startsWith(root + path.sep) && fs.statSync(p, { throwIfNoEntry: false });
    if (!st || !st.isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'content-length': st.size });
    fs.createReadStream(p).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }),
  };
}

/** Chromium with WebGL on SwiftShader (software), so that no GPU is needed. */
export function launch() {
  return chromium.launch({
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
}

/**
 * Open the player and wait until all traces are in. `init` is a function to
 * run in the page before its own scripts. Page errors reject.
 */
export async function openPlayer(browser, url, { scale = 1, frame = 0, init, clock = false } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (clock) await page.clock.install({ time: 0 });
  if (init) await page.addInitScript(init);
  await page.goto(`${url}/web/webgl2/index.html?scale=${scale}&frame=${frame}`);
  try {
    await page.waitForFunction(() => window.player);
    await page.evaluate(() => window.player.ready.then(() => true));
  } catch (e) {
    throw new Error(`the player did not start: ${errors.join('; ') || e.message}`);
  }
  return page;
}
