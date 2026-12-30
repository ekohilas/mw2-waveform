// Keeps the site on the device, so that it opens without a connection. See docs/offline.md.
//
// The browser runs this file apart from the page. It keeps each version of the site whole: a new
// version downloads next to the old one, and takes over once no page is using the old one.

const FILES = null;                              // { name: SHA-256 } of the whole site: tools/web/make_offline.mjs fills it in
if (!FILES) throw new Error('not a built site, so nothing is kept for offline');

const SCOPE = self.registration.scope;
const OURS = `offline ${SCOPE} `;                // other sites on this host share the storage
const CACHE = OURS + version();
const FONTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

function version() {                             // the same files have the same name
  let h = 0;
  for (const c of JSON.stringify(FILES)) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(16);
}

const hashOf = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
const ourCaches = async () => (await caches.keys()).filter((name) => name.startsWith(OURS));

/** A plain copy of a response, without what would keep it from being found or used again, such as Vary or a redirect. */
function plain(res, bytes, hash = '') {
  const headers = { 'x-sha256': hash };
  for (const name of ['content-type', 'last-modified']) if (res.headers.has(name)) headers[name] = res.headers.get(name);
  return new Response(bytes, { headers });
}

/** A file as it was saved before, by any version. */
async function savedBefore(url, hash) {
  for (const name of await ourCaches()) {
    const res = await (await caches.open(name)).match(url);
    if (res && (!hash || res.headers.get('x-sha256') === hash)) return res;
  }
}

async function download(url, hash) {
  // The page has usually just fetched it. What the browser kept may be of another version, though.
  for (const cache of ['default', 'reload']) {
    const res = await fetch(url, { cache, priority: 'low' });
    if (!res.ok) throw new Error(`fetch ${url}: ${res.status}`);
    const bytes = await res.arrayBuffer();
    if (!hash || await hashOf(bytes) === hash) return plain(res, bytes, hash);
  }
  throw new Error(`${url} is of another version`);
}

/** One file at a time, to leave the page the processor and the connection. After an interruption, it goes on where it was. */
async function save() {
  const cache = await caches.open(CACHE);
  const keep = async (url, hash) => cache.put(url, await savedBefore(url, hash) || await download(url, hash));
  for (const [name, hash] of Object.entries(FILES)) await keep(new URL(name, SCOPE).href, hash);
  try {
    const page = await (await cache.match(new URL('index.html', SCOPE).href)).text();
    for (const [, link] of page.matchAll(/href="(https:\/\/fonts\.googleapis\.com\/[^"]+)"/g)) {
      const url = new URL(link.replaceAll('&amp;', '&')).href;
      await keep(url);
      for (const [, font] of (await (await cache.match(url)).text()).matchAll(/url\((https:[^)]+)\)/g)) await keep(font);
    }
  } catch (e) { console.warn('fonts for offline:', e); }     // kept when a page asks for them
}

// No skipWaiting() here: an update waits until every page of the old version is closed.
self.addEventListener('install', (e) => e.waitUntil(save()));
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await ourCaches()) if (name !== CACHE) await caches.delete(name);
})()));
self.addEventListener('message', (e) => { if (e.data === 'use this version') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (FONTS.includes(url.hostname)) e.respondWith(font(url.href));
  else if (url.href.startsWith(SCOPE)) {
    let name = decodeURIComponent(url.pathname.slice(new URL(SCOPE).pathname.length));
    if (!name || name.endsWith('/')) name += 'index.html';
    if (Object.hasOwn(FILES, name)) e.respondWith(file(name, e.request));
  }
});

async function file(name, request) {
  const cache = await caches.open(CACHE);
  return await cache.match(new URL(name, SCOPE).href) || fetch(request);
}

async function font(url) {
  const cache = await caches.open(CACHE), kept = await cache.match(url);
  if (kept) return kept;
  const res = await download(url);
  await cache.put(url, res.clone());
  return res;
}
