// The built site without a connection, and while a new version arrives. See docs/offline.md.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ROOT, launch } from '../lib/player.mjs';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const BASE = '/waveform/';                       // below the root, as on GitHub Pages

let browser;
before(async () => { browser = await launch(); });
after(() => browser?.close());

/** A built copy of the site on a server that can be cut off and changed. */
async function published(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-')), web = path.join(ROOT, 'web');
  const site = { dir, asked: [], broken: null, drops: new Set(), ranges: [], maxAge: 0 };   // drops: files whose connection drops halfway, once
  /** Publish the site with `changes`, { name: (text) => new text }. */
  site.publish = (changes = {}) => {
    fs.cpSync(web, dir, { recursive: true });
    for (const [name, change] of Object.entries(changes)) fs.writeFileSync(path.join(dir, name), change(fs.readFileSync(path.join(web, name), 'utf8')));
    execFileSync('node', [path.join(ROOT, 'tools/web/make_offline.mjs'), dir]);
  };
  site.publish();
  const server = http.createServer((req, res) => {
    let name = new URL(req.url, 'http://x').pathname.slice(BASE.length);
    if (!name || name.endsWith('/')) name += 'index.html';
    site.asked.push(name);
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    const body = fs.readFileSync(file);
    const type = { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream', 'cache-control': `max-age=${site.maxAge}` };
    const from = +/^bytes=(\d+)-$/.exec(req.headers.range)?.[1];
    if (from) {
      site.ranges.push(name);
      res.writeHead(206, { ...type, 'content-length': body.length - from, 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` });
      return res.end(body.subarray(from));
    }
    res.writeHead(200, { ...type, 'content-length': body.length });
    if (site.drops.delete(name)) return res.write(body.subarray(0, body.length >> 1), () => setTimeout(() => res.destroy(), 3000));
    if (name === site.broken) return res.write(body.subarray(0, body.length >> 1), () => res.destroy());
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  site.url = `http://127.0.0.1:${server.address().port}${BASE}`;
  site.cutOff = () => new Promise((r) => { server.close(r); server.closeAllConnections(); });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });   // the animation waits, because drawing in software is slow
  site.fonts = true;
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => {
    const headers = { 'access-control-allow-origin': '*', vary: 'Sec-Fetch-Dest, Sec-Fetch-Mode' };
    if (!site.fonts) route.abort();
    else if (/googleapis/.test(route.request().url())) route.fulfill({ headers, contentType: 'text/css', body: '@font-face { font-family: "Kept"; src: url(https://fonts.gstatic.com/kept.woff2); }' });
    else route.fulfill({ headers, contentType: 'font/woff2', body: 'font' });
  });
  site.open = async (where = '') => {
    const page = await context.newPage();
    await page.goto(site.url + where);
    return page;
  };
  t.after(async () => {
    await context.close();
    if (server.listening) await site.cutOff();
    fs.rmSync(dir, { recursive: true });
  });
  return site;
}
const says = (page, text) => page.waitForFunction((text) => document.getElementById('offline').textContent.startsWith(text), text, { timeout: 60_000 });
const title = (text) => ({ 'index.html': (html) => html.replace(/<title>.*<\/title>/, `<title>${text}</title>`) });
/** A page that the saved copy serves. The page of the first visit comes from the network. */
async function secondVisit(site) {
  const first = await site.open();
  await says(first, 'Saved');
  await first.close();
  const page = await site.open();
  await says(page, 'Saved');
  return page;
}
/** Look for a new version, as the page does by itself now and then. */
const check = (page) => page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update().catch(() => {}); });

test('after one visit, the whole site opens without a connection', async (t) => {
  const site = await published(t);
  const first = await site.open();
  await says(first, 'Saved');
  await first.close();
  await site.cutOff();
  site.fonts = false;

  const page = await site.open();
  await page.waitForSelector('.drawn');
  await page.waitForSelector('#loading', { state: 'hidden' });
  await page.waitForSelector('body[data-ready]');
  assert.deepEqual(await page.evaluate(async () => (await import('./loading.js')).items.map(({ name, state }) => `${name}: ${state}`)),
    ['Waveform lines: done', 'Earlier versions: done', 'Original clip: done']);     // it takes away what it can't load
  await page.evaluate(() => scrollTo(0, document.querySelectorAll('section')[2].offsetTop));
  await page.waitForSelector('body.diving');
  assert.ok(await page.evaluate(async () => {
    const image = new Image();
    image.src = 'mesh.webp';
    await image.decode();
    return image.width > 0;
  }));
  assert.equal(await page.evaluate(async () => (await fetch('https://fonts.gstatic.com/kept.woff2')).text()), 'font');
  await page.close();

  const player = await site.open('webgl2/?scale=1&autoplay=1');
  await player.waitForFunction(() => window.player);
  assert.equal(await player.evaluate(() => window.player.ready), 'coded');
});

test('a connection that drops on the first visit holds up neither the page nor the saving', async (t) => {
  const site = await published(t);
  site.drops = new Set(['data/traces.bin', 'original.mp4']);
  const first = await site.open();
  await says(first, 'Saved');
  assert.deepEqual(site.ranges, ['data/traces.bin', 'original.mp4'], 'the page asks for the rest only');
  assert.equal(await first.textContent('#loading'), 'Loading 100%');
  await first.close();
  await site.cutOff();
  const page = await site.open();
  await page.waitForSelector('body[data-ready]');
  assert.equal(await page.textContent('#loading'), 'Loading 100%');
});

test('downloads that go through sw.js also carry on when the connection drops', async (t) => {
  const site = await published(t);
  await (await secondVisit(site)).close();
  const helper = await site.open('webgl2/?scale=1');
  assert.ok(await helper.evaluate(async () => {   // as if they had never been saved
    const cache = await caches.open((await caches.keys())[0]);
    return await cache.delete(new URL('../data/traces.bin', location)) && cache.delete(new URL('../original.mp4', location));
  }));
  await helper.close();
  site.drops = new Set(['data/traces.bin', 'original.mp4']);
  site.ranges.length = 0;
  const page = await site.open();
  assert.ok(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)));
  await page.waitForFunction(() => document.getElementById('loading').textContent === 'Loading 100%');
  await page.waitForSelector('body[data-ready]');
  assert.deepEqual(site.ranges, ['data/traces.bin', 'original.mp4']);
  assert.equal(await page.locator('#items li').count(), 3, 'a download was given up');
});

test('a new version arrives in the background, and shows only once the page is opened again', async (t) => {
  const site = await published(t);
  const page = await secondVisit(site);
  await page.evaluate(() => { window.still = 'here'; });
  site.publish(title('Second'));
  site.asked.length = 0;
  await check(page);
  await says(page, 'A new version is ready');
  assert.deepEqual([...new Set(site.asked)].sort(), ['index.html', 'sw.js'], 'only what changed is downloaded');
  assert.equal(await page.evaluate(() => window.still), 'here', 'the page was reloaded');
  assert.doesNotMatch(await page.evaluate(async () => (await fetch('index.html')).text()), /<title>Second/, 'the open page got a file of the new version');
  await page.close();

  await site.cutOff();
  const next = await site.open();
  assert.equal(await next.title(), 'Second');
  await says(next, 'Saved');
  assert.equal(await next.evaluate(async () => (await caches.keys()).length), 1, 'the old version is still stored');
});

test('"Show it now" shows the new version', async (t) => {
  const site = await published(t), page = await secondVisit(site);
  site.publish(title('Second'));
  await check(page);
  await says(page, 'A new version is ready');
  await page.evaluate(() => document.querySelector('#offline button').click());
  await page.waitForFunction(() => document.title === 'Second');
});

test('an update that breaks off leaves the old version whole, and goes on from there', async (t) => {
  const site = await published(t);
  const first = await site.open();
  await says(first, 'Saved');
  site.publish({ ...title('Second'), 'lens.js': (js) => `${js}\n// changed` });
  site.broken = 'lens.js';                     // comes after index.html
  await check(first);
  await first.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return !r.installing && !r.waiting; });
  await first.close();

  const page = await site.open();
  assert.notEqual(await page.title(), 'Second');
  site.broken = null;
  site.asked.length = 0;
  await page.waitForSelector('#offline:not([hidden])');
  await check(page);
  await says(page, 'A new version is ready');
  assert.ok(!site.asked.includes('data/traces.bin'));
});

test('a file that the browser still has from an older version is not taken for the new one', async (t) => {
  const site = await published(t);
  site.maxAge = 600;
  const page = await secondVisit(site);
  site.publish(title('Second'));
  await check(page);
  await says(page, 'A new version is ready');
  await page.close();
  assert.equal(await (await site.open()).title(), 'Second');
});

test('saving starts only after the page has all its own downloads', async (t) => {
  const site = await published(t);
  const page = await site.open();
  await says(page, 'Saved');
  const first = (name) => site.asked.indexOf(name);
  assert.ok(first('sw.js') > first('original.mp4') && first('original.mp4') > first('data/traces.bin'), site.asked.join(' '));
});

test('the app can be installed', async (t) => {
  const site = await published(t);
  const page = await site.open();
  const errors = await (await page.context().newCDPSession(page)).send('Page.getAppManifest');
  assert.deepEqual(errors.errors, []);
  const { icons, start_url } = JSON.parse(errors.data);
  assert.equal(new URL(start_url, site.url).href, site.url);
  for (const { src, sizes } of icons) {
    const size = await page.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); return `${i.width}x${i.height}`; }, src);
    assert.equal(size, sizes);
  }
});
