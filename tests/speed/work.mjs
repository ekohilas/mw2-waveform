// Counts the work the player asks of the GPU, without doing it.
//
// countGl() runs in the page before the player's scripts. It wraps the WebGL2
// context: draws are counted and then dropped, so all 270 content frames take
// seconds even at 4K on software rendering, and the counts do not depend on
// the machine.
export function countGl() {
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const gl = getContext.call(this, type, ...rest);
    if (type === 'webgl2' && gl && !window.work) wrap(gl);
    return gl;
  };

  function wrap(gl) {
    const work = window.work = { reset, now: null, textureBytes: 0 };
    function reset() {
      work.now = { draws: 0, points: 0, pixels: 0, blurReads: 0, uploadBytes: 0, created: 0 };
    }
    reset();
    const hook = (name, before) => {
      const f = gl[name];
      gl[name] = function (...a) { before(...a); return f.apply(gl, a); };
    };

    // ---- memory, and objects made while playing
    const BYTES = new Map([[gl.R16F, 2], [gl.RG16F, 4], [gl.RGBA16F, 8], [gl.R32F, 4], [gl.RG32F, 8],
      [gl.RGBA32F, 16], [gl.R32I, 4], [gl.RG32I, 8], [gl.RGBA8, 4], [gl.RG8_SNORM, 2], [gl.R8, 1]]);
    const size = new Map();
    let bound = null;
    hook('bindTexture', (_, t) => { bound = t; });
    hook('texStorage2D', (_, levels, fmt, w, h) => {
      if (!BYTES.has(fmt)) throw new Error(`tests/speed/work.mjs: add texture format ${fmt} to BYTES`);
      size.set(bound, w * h * BYTES.get(fmt));
      work.textureBytes += size.get(bound);
      work.now.created++;
    });
    hook('deleteTexture', (t) => { work.textureBytes -= size.get(t) || 0; size.delete(t); });
    hook('linkProgram', () => { work.now.created++; });
    hook('createFramebuffer', () => { work.now.created++; });
    hook('createBuffer', () => { work.now.created++; });
    // Storage this file does not measure: fail loudly rather than miss it.
    for (const f of ['texImage2D', 'texStorage3D', 'texImage3D', 'renderbufferStorage', 'drawElements', 'drawElementsInstanced']) {
      gl[f] = () => { throw new Error(`tests/speed/work.mjs does not count ${f} yet`); };
    }

    // ---- uploads. The last buffer holds the rectangles of the next instanced draw.
    let rects = null;
    hook('texSubImage2D', (...a) => { work.now.uploadBytes += a[8].byteLength; });
    hook('bufferData', (_, data) => { rects = data; work.now.uploadBytes += data.byteLength; });

    // ---- draws
    let program = null, view = [0, 0];
    hook('useProgram', (p) => { program = p; });
    hook('viewport', (x, y, w, h) => { view = [w, h]; });
    const locations = new Map();
    const uniform = (name) => {
      if (!locations.has(program)) locations.set(program, {});
      const l = locations.get(program);
      if (!(name in l)) l[name] = gl.getUniformLocation(program, name);
      return l[name] && gl.getUniform(program, l[name]);
    };
    const count = (pixels) => {
      work.now.pixels += pixels;
      const R = uniform('uR');                       // blur radius: 2 R + 1 reads for each pixel
      if (R != null) work.now.blurReads += pixels * (2 * R + 1);
    };
    gl.drawArrays = (mode, first, n) => {
      work.now.draws++;
      if (mode === gl.POINTS) work.now.points += n;
      else count(view[0] * view[1]);                 // full-target triangle
    };
    gl.drawArraysInstanced = () => {
      work.now.draws++;
      const d = uniform('uTarget')[2];               // rectangles are in pixels times d
      let area = 0;
      for (let i = 0; i < rects.length; i += 4) {
        const w = Math.min(view[0], rects[i + 2] / d) - rects[i] / d;
        const h = Math.min(view[1], rects[i + 3] / d) - rects[i + 1] / d;
        area += w * h;
      }
      count(area);
    };
  }
}

/** Play the whole clip twice; return the average and the worst frame's work. */
export function measureClip(page) {
  return page.evaluate(() => {
    const perFrame = [];
    let createdOnReplay = 0;
    for (const replay of [false, true]) {
      for (let i = 1; i < 540; i += 2) {      // content frames 1, 3, ... 539
        window.work.reset();
        window.player.renderOutputFrame(i);
        if (replay) createdOnReplay += window.work.now.created;
        else perFrame.push(window.work.now);
      }
    }
    const mean = {}, worst = {};
    for (const k of ['draws', 'points', 'pixels', 'blurReads', 'uploadBytes']) {
      const v = perFrame.map((f) => f[k]);
      mean[k] = Math.round(v.reduce((a, b) => a + b, 0) / v.length);
      worst[k] = Math.max(...v);
    }
    return { budget: { mean, worst, textureBytes: window.work.textureBytes }, createdOnReplay };
  });
}
