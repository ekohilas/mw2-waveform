// Write every strand vertex as the page unpacks it, for pack_layers.py:
//   node tools/web/dump_vertices.mjs DIR
import fs from 'node:fs';
import { serve, launch, openPlayer } from '../../tests/lib/player.mjs';
const dir = process.argv[2];
fs.mkdirSync(dir, { recursive: true });
const site = await serve(), br = await launch(); const page = await openPlayer(br, site.url);
await page.exposeFunction('save', (c, m, b64) => { fs.writeFileSync(`${dir}/${c}.json`, m); fs.writeFileSync(`${dir}/${c}.bin`, Buffer.from(b64, 'base64')); });
await page.evaluate(async () => {
  const { loadPack, decodeFrame } = await import('/web/webgl2/pack.js');
  const pack = await loadPack(fetch('/web/data/traces.bin')); await pack.whole;
  for (const f of pack.meta.frames) {
    const d = decodeFrame(pack, f.c), n = d.x.length;
    const hz = d.haze, all = new Float32Array(4 * n + hz.length); all.set(d.x); all.set(d.y, n); all.set(d.b, 2 * n); all.set(d.u, 3 * n); all.set(hz, 4 * n);
    const u8 = new Uint8Array(all.buffer); let s = ''; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768));
    await window.save(f.c, JSON.stringify({ n, lens: [...d.lens], fine: f.fine, hw: [d.hazeH, d.hazeW], rows: d.hazeRows, look: d.look }), btoa(s));
  }
});
await br.close(); await site.close();
