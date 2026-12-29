// Downloads that survive a dropped connection.

/** Wait before trying again, but not after the phone says that it is back online. */
const pause = (ms) => new Promise((resolve) => {
  const done = () => { clearTimeout(timer); removeEventListener('online', done); resolve(); };
  const timer = setTimeout(done, ms);
  addEventListener('online', done);
});

/**
 * The bytes of a file, in chunks. When the connection drops, as phones' connections do, it
 * carries on from there, for as long as it takes. Throws when the server doesn't have the file,
 * or has another version by then. `response` is what fetch(url, options) returned.
 */
export async function* download(url, response, options = {}) {
  let got = 0, tries = 0, version = null;
  for (;;) {
    const res = await response.catch(() => null);
    if (res?.status === 416 && got) return;      // there is no more: it dropped at the very end
    if (res && !res.ok && (res.status < 500 || !got)) throw new Error(`fetch ${res.url}: ${res.status}`);
    if (res?.ok) {
      const modified = res.headers.get('last-modified');
      version ??= modified;
      if (modified !== version) throw new Error(`${res.url} changed during the download`);
      // Part of a compressed file can't be unpacked, so then ask for all of it.
      const usable = res.status !== 206 || (!res.headers.get('content-encoding') && res.headers.get('content-range')?.startsWith(`bytes ${got}-`));
      if (!usable) {
        res.body.cancel().catch(() => {});
        response = fetch(url, options);
        continue;
      }
      let skip = res.status === 206 ? 0 : got;   // what a server that sends the whole file repeats
      const reader = res.body.getReader();
      for (;;) {
        const part = await reader.read().catch(() => null);
        if (!part) break;
        if (part.done) return;
        // Not always through subarray(): that made the JavaScript for each picture in Chrome 5 % slower afterwards.
        const fresh = skip ? part.value.subarray(Math.min(skip, part.value.length)) : part.value;
        skip -= part.value.length - fresh.length;
        if (!fresh.length) continue;
        got += fresh.length;
        tries = 0;
        yield fresh;
      }
    }
    await pause(Math.min(8000, 500 * 2 ** tries++));
    // Now and then for all of it: a browser may refuse a part that arrives compressed.
    response = fetch(url, got && tries % 3 ? { ...options, headers: { range: `bytes=${got}-` } } : options);
  }
}
