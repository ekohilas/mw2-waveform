// Shared harness: serve a checkout and open the WebGL2 player in headless Chromium.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// require() rather than import: it also finds a globally installed Playwright.
const { chromium } = createRequire(import.meta.url)('playwright');

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mp4': 'video/mp4' };

/** Static server for a checkout's root. Returns { url, close }. */
export async function serve(root = ROOT) {
  const server = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    const st = p.startsWith(root + path.sep) && fs.statSync(p, { throwIfNoEntry: false });
    if (!st || !st.isFile()) { res.writeHead(404); return res.end(); }
    const head = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'accept-ranges': 'bytes' };
    // Browsers seek in a video by asking for a part of the file.
    const [, from, to] = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/) || [];
    const start = +(from || 0), end = Math.min(+(to || st.size), st.size - 1);
    if (from) head['content-range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(from ? 206 : 200, { ...head, 'content-length': end - start + 1 });
    fs.createReadStream(p, { start, end }).pipe(res);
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
