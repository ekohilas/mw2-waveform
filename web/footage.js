// The original clip on a canvas, one picture at a time.
//
// The page asks for each picture as it draws its own, so the two can't drift
// apart. A <video> has a clock of its own, and a phone that saves power doesn't
// start one without a tap. web/original.mp4 is made for this by
// tools/web/make_clip.mjs: 270 pictures in order, each second starting afresh.

const AHEAD = 8;                                 // pictures being decoded or waiting to be shown
const LATE = 3;                                  // show a picture that comes at most this much too late
const TICK = 1e6 * 1001 / 30000;                 // microseconds a picture lasts

/** The parts of an MP4 with one video track and all its samples in one run. */
export function readMp4(buf) {
  const dv = new DataView(buf), name = (at) => String.fromCharCode(...new Uint8Array(buf, at, 4));
  const find = (type, [from, to]) => {
    for (let at = from; at < to; at += dv.getUint32(at)) if (name(at + 4) === type) return [at + 8, at + dv.getUint32(at)];
    throw new Error(`no ${type} in the clip`);
  };
  const stbl = ['moov', 'trak', 'mdia', 'minf', 'stbl'].reduce((box, type) => find(type, box), [0, buf.byteLength]);
  const [stsd, stsdEnd] = find('stsd', stbl), [stsz] = find('stsz', stbl), [stss] = find('stss', stbl), [stco] = find('stco', stbl);
  const entry = stsd + 16;                       // its fields start here
  const [from, to] = find('avcC', [entry + 78, stsdEnd]);
  const config = new Uint8Array(buf, from, to - from);
  const samples = [];
  let at = dv.getUint32(stco + 8);
  for (let i = 0; i < dv.getUint32(stsz + 8); i++) {
    const size = dv.getUint32(stsz + 12 + 4 * i);
    samples.push({ data: new Uint8Array(buf, at, size), key: false });
    at += size;
  }
  for (let i = 0; i < dv.getUint32(stss + 4); i++) samples[dv.getUint32(stss + 8 + 4 * i) - 1].key = true;
  const codec = 'avc1.' + [...config.subarray(1, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
  // Safari 17 fails to decode without the size.
  const size = { codedWidth: dv.getUint16(entry + 24), codedHeight: dv.getUint16(entry + 26) };
  return { samples, config: { codec, ...size, description: config, optimizeForLatency: true } };
}

/** Load the clip. onFirst runs once, when a first picture is on the canvas, and
 *  onFail when it turns out that there won't be one. */
export async function loadFootage(url, canvas, onFirst = () => {}, onFail = () => {}) {
  const res = await fetch(url, { priority: 'low' });
  if (!res.ok) throw new Error(`fetch ${res.url}: ${res.status}`);
  const { samples, config } = readMp4(await res.arrayBuffer());
  if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error(`can't decode ${config.codec}`);

  const n = samples.length, ctx = canvas.getContext('2d', { alpha: false });
  const held = new Map(), pending = new Set();   // pictures decoded, and on their way
  let decoder = null, next = 0, wanted = -1, shown = -1, failures = 0;

  const draw = (d, frame) => {
    ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
    shown = d;
    onFirst();
    onFirst = () => {};
  };
  const forget = () => {
    for (const frame of held.values()) frame.close();
    held.clear();
    pending.clear();
  };
  const stop = () => {
    forget();
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = null;
  };
  const start = () => {
    const mine = decoder = new VideoDecoder({
      output(frame) {
        const d = Math.round(frame.timestamp / TICK);
        if (mine !== decoder || !pending.delete(d)) { frame.close(); return; }
        const late = (wanted - d + n) % n;
        if (late <= LATE) draw(d, frame);
        if (late && late < n - AHEAD) frame.close();
        else held.set(d, frame);
        fill();
      },
      // A browser may take the decoder away, as from a page in the background.
      // The next show() starts another.
      error(e) {
        if (mine !== decoder) return;
        console.warn('original clip:', e);
        decoder = null;
        failures++;
        forget();
        if (failures > 3 && shown < 0) onFail();
      },
    });
    decoder.configure(config);
  };
  /** Keep the decoder busy with the pictures that come next. */
  function fill() {
    while (decoder && pending.size + held.size < AHEAD) {
      const { data, key } = samples[next];
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Math.round(next * TICK), data }));
      pending.add(next);
      next = (next + 1) % n;
    }
  }

  return {
    /** Show picture d, at once if it is decoded and otherwise when it is. */
    show(d) {
      if (d === wanted && decoder) return;
      wanted = d;
      for (const [i, frame] of held) if ((i - d + n) % n > AHEAD) { frame.close(); held.delete(i); }
      if (held.has(d)) draw(d, held.get(d));
      else if (!decoder || !pending.has(d)) {
        // A jump: decode from the last picture before it that stands alone.
        if (failures > 3) return;
        let key = d;
        while (!samples[key].key) key--;
        if (!decoder || next <= key || next > d) {
          stop();
          start();
          next = key;
        }
      }
      fill();
    },
    /** Let go of the decoder until the next show(). */
    stop,
    /** The picture on the canvas, or -1. */
    get shown() { return shown; },
  };
}
