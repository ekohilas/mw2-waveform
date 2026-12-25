// Temporary: where a picture's time goes on the phone.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runBench() {
  window.benchOut = null;
  (async () => {
    const out = [];
    const { decodeFrame, loadPack } = await import(new URL('pack.js', location.href).href);
    const { cropFrame } = await import(new URL('../stages.js', location.href).href);
    const pl = window.player, r = pl.renderer, gl = r.gl;
    await pl.ready;
    const pack = await loadPack(fetch('../data/traces.bin')); await pack.whole;
    const med = (v) => v.sort((a, b) => a - b)[v.length >> 1];
    let skip = null, n = 0;
    const blur = r._blur.bind(r), down = r._down.bind(r), da = gl.drawArrays.bind(gl);
    let glow = false;
    r._down = (dst, ch, rc, d) => { if (ch === 0) glow = true; const k = ch === 2 ? 'wide' : 'soft'; return skip === k ? 0 : down(dst, ch, rc, d); };
    r._blur = (src, dst, dir, ...rest) => {
      const i = n++, line = glow ? i >= 6 : i >= 4;
      const k = i < 2 ? 'wide' : line ? 'line' : 'soft';
      return skip === k ? 0 : blur(src, dst, dir, ...rest);
    };
    gl.drawArrays = (m, ...a) => { if (m === gl.POINTS && skip === 'splat') return; da(m, ...a); };
    const inst = gl.drawArraysInstanced.bind(gl);
    let composing = false;
    const dr = r._drawRects.bind(r);
    r._drawRects = (u, dst, rc, d, c) => dr(u, dst, dst.fb === null && skip === 'compose' ? rc.subarray(0, 0) : rc, d, c);
    for (const [s, w] of [[4, 400], [3, 400], [2, 960]]) {
      r.setScale(s, w);
      for (const c of [21, 251, 421]) {
        const half = w / 2;
        const fr = w === 960 ? decodeFrame(pack, c) : cropFrame(decodeFrame(pack, c), 480 - half, 480 + half);
        const time = (k, N = 6) => {
          skip = k;
          const once = () => { n = 0; glow = false; return r.render(fr); };
          once(); r.finish();
          const t = performance.now(); let st, js = 0;
          for (let i = 0; i < N; i++) { st = once(); js += st.cpuSample + st.cpuTaps + st.gpuSubmit; }
          r.finish();
          return [(performance.now() - t) / N, js / N, st];
        };
        time(null);
        const full = med([time(null)[0], time(null)[0], time(null)[0]]);
        const [, js, st] = time(null);
        const row = { s, w, c, full, js, samples: st.samples, D: st.D, D1: st.D1 };
        for (const k of ['splat', 'wide', 'soft', 'line', 'compose']) { row[k] = full - med([time(k)[0], time(k)[0], time(k)[0]]); await new Promise((q) => setTimeout(q, 30)); }
        out.push(row);
      }
    }
    window.benchOut = { out, ext: gl.getSupportedExtensions(), ua: navigator.userAgent, dpr: devicePixelRatio, iw: innerWidth, ih: innerHeight };
  })().catch((e) => { window.benchOut = { error: String(e.stack || e) }; });
}

export async function bench({ go, run }, url) {
  await go(url);
  for (let i = 0; i < 60 && !await run(() => !!window.player); i++) await sleep(1000);
  await run(runBench);
  for (let i = 0; i < 90; i++) {
    const v = await run(() => window.benchOut);
    if (v) return '```\n' + (v.out ? v.out.map((r) => JSON.stringify(r, (k, x) => (typeof x === 'number' ? +x.toFixed(1) : x))).join('\n') + '\n' + JSON.stringify({ ...v, out: 0 }) : v.error) + '\n```';
    await sleep(1000);
  }
  throw new Error('bench took too long');
}
