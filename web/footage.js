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

/**
 * Returns a function that puts a picture on the canvas. With WebGL, because an
 * iPhone 12 now and then stands still for 0.15 s when a 2D canvas is drawn on.
 */
export function painter(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
  if (!gl) throw new Error('no WebGL2 for the clip');
  const setUp = () => {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, `#version 300 es
        out vec2 at;
        void main() {                            // one triangle that covers the canvas
          at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
          gl_Position = vec4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
        }`],
      [gl.FRAGMENT_SHADER, `#version 300 es
        precision mediump float;
        uniform sampler2D picture;
        in highp vec2 at;
        out vec4 colour;
        void main() { colour = texture(picture, at); }`],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [name, value] of [['MIN_FILTER', gl.LINEAR], ['MAG_FILTER', gl.LINEAR], ['WRAP_S', gl.CLAMP_TO_EDGE], ['WRAP_T', gl.CLAMP_TO_EDGE]]) {
      gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${name}`], value);
    }
  };
  setUp();
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', setUp);
  return (frame) => {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

/** Load the clip. `canvas` can also be a function that puts a picture on screen,
 *  and onPicture gets every picture shown. onProgress gets the bytes so far, onFirst runs once, when a
 *  first picture is on the canvas, and onFail when it turns out that there
 *  won't be one. */
export async function loadFootage(url, canvas, { onProgress, onFirst, onFail, onPicture = () => {} }) {
  const res = await fetch(url, { priority: 'low' });
  if (!res.ok) throw new Error(`fetch ${res.url}: ${res.status}`);
  const parts = [], reader = res.body.getReader();
  for (let loaded = 0, part; !(part = await reader.read()).done;) {
    parts.push(part.value);
    onProgress(loaded += part.value.length);
  }
  const { samples, config } = readMp4(await new Blob(parts).arrayBuffer());
  if (!(await VideoDecoder.isConfigSupported(config)).supported) throw new Error(`can't decode ${config.codec}`);

  const n = samples.length, paint = typeof canvas === 'function' ? canvas : painter(canvas);
  const ahead = Math.min(AHEAD, n >> 1);         // or a very short clip would wait for itself
  const held = new Map(), pending = new Set();   // pictures decoded, and on their way
  let decoder = null, next = 0, wanted = -1, shown = -1, failures = 0;

  const draw = (d, frame) => {
    paint(frame);
    onPicture(frame);
    shown = d;
    onFirst();
    onFirst = () => {};
  };
  const forget = () => {
    for (const frame of held.values()) frame.close();
    held.clear();
    pending.clear();
  };
  /** A decoder ready for a key frame. */
  const start = () => {
    forget();
    if (decoder) {                               // starting another would make a phone stutter
      decoder.reset();
      decoder.configure(config);
      return;
    }
    const mine = decoder = new VideoDecoder({
      output(frame) {
        const d = Math.round(frame.timestamp / TICK);
        if (mine !== decoder || !pending.delete(d)) { frame.close(); return; }
        const late = (wanted - d + n) % n;
        if (late <= LATE || shown < 0) draw(d, frame);   // any picture is better than none
        if (late && late < n - ahead) frame.close();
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
    while (decoder && pending.size + held.size < ahead) {
      const { data, key } = samples[next];
      decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: Math.round(next * TICK), data }));
      pending.add(next);
      next = (next + 1) % n;
    }
  }

  return {
    pictures: n,
    /** Give back the decoder and its pictures, which are large. The next show() starts another. */
    rest() {
      const mine = decoder;
      decoder = null;
      forget();
      mine?.close();
    },
    /** Show picture d, at once if it is decoded and otherwise when it is. */
    show(d) {
      if (d === wanted && decoder) return;
      wanted = d;
      for (const [i, frame] of held) if ((i - d + n) % n > ahead) { frame.close(); held.delete(i); }
      if (held.has(d)) draw(d, held.get(d));
      else if (!decoder || !pending.has(d)) {
        // A jump: decode from the last picture before it that stands alone.
        if (failures > 3) return;
        let key = d;
        while (!samples[key].key) key--;
        if (!decoder || next <= key || next > d) {
          start();
          next = key;
        }
      }
      fill();
    },
  };
}
