// Downloads that survive a dropped connection.

const SILENCE = 5000;                            // ms without a byte after which a connection counts as dropped; longer after each try

/** What the promise gives, or null when it fails, takes longer than `ms`, or the phone comes back online: older connections are dead then. */
const orNull = (promise, ms) => new Promise((resolve) => {
  const finish = (value) => { clearTimeout(timer); removeEventListener('online', lost); resolve(value); }, lost = () => finish(null);
  const timer = setTimeout(lost, ms);
  addEventListener('online', lost);
  promise.then(finish, lost);
});

/** Whether two responses are of the same version of a file. Servers of one site may disagree on one of the two headers. */
function sameVersion(a, b) {
  const pairs = ['etag', 'last-modified'].map((name) => [a, b].map((res) => res.headers.get(name)?.replace(/^W\/|-gzip|"/g, ''))).filter(([x, y]) => x && y);
  return !pairs.length || pairs.some(([x, y]) => x === y);
}

/**
 * The bytes of a file, in chunks. When the connection drops, as phones' connections do, it
 * carries on from there, for as long as it takes. A drop isn't always reported: the connection
 * may just go silent, and Safari may say that the file has ended (https://bugs.webkit.org/show_bug.cgi?id=265331).
 * So `size()` tells how many bytes there are to come at least. Throws when the server doesn't
 * have the file, or has another version by then. `response` is what fetch(url, options) returned.
 */
export async function* download(url, response, size, options = {}) {
  let got = 0, tries = 0, refused = 0, original = null, abort = () => {};
  for (let ranged = false; ;) {
    const patience = SILENCE * 2 ** Math.min(tries, 3), res = await orNull(response, patience);
    if (res?.status === 416 && got) return;      // there is no more
    if (res && !res.ok && (res.status < 500 || !got)) throw new Error(`fetch ${res.url}: ${res.status}`);
    // Part of a compressed file can't be unpacked. Browsers may also refuse one, which looks like a failed connection.
    const usable = res?.ok && (res.status !== 206 || (!res.headers.get('content-encoding') && res.headers.get('content-range')?.startsWith(`bytes ${got}-`)));
    if (ranged && !usable && (res?.ok || navigator.onLine)) refused += res ? 2 : 1;
    if (usable) {
      original ??= res;
      if (!sameVersion(original, res)) throw new Error(`${res.url} changed during the download`);
      let skip = res.status === 206 ? 0 : got;   // what a server that sends the whole file repeats
      const reader = res.body.getReader();
      for (;;) {
        const part = await orNull(reader.read(), patience);
        if (part?.done && got >= size()) return;
        if (!part || part.done) break;
        // Not always through subarray(): that made the JavaScript for each picture in Chrome 5 % slower afterwards.
        const fresh = skip ? part.value.subarray(Math.min(skip, part.value.length)) : part.value;
        skip -= part.value.length - fresh.length;
        if (!fresh.length) continue;
        got += fresh.length;
        tries = refused = 0;
        yield fresh;
      }
      reader.cancel().catch(() => {});
    }
    abort();
    await orNull(new Promise(() => {}), Math.min(4000, 500 * 2 ** tries++));
    const controller = new AbortController();
    abort = () => controller.abort();
    ranged = got > 0 && refused < 2;             // otherwise all of it
    if (!ranged) refused = 0;
    response = fetch(url, { ...options, signal: controller.signal, ...(ranged && { headers: { range: `bytes=${got}-` } }) });
    response.catch(() => {});                    // it may fail after it was given up
  }
}
