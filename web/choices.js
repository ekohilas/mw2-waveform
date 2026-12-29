// "Every choice, before and after": one moment of the waveform stays on screen, and
// scrolling takes it through the project's real versions.
//
// The versions are stills of that moment, each drawn by the player of its own commit
// (web/choices/, see docs/choices.md). One WebGL canvas shows them, so that a phone only
// moves textures while scrolling. A ring in pencil marks what a person noticed. The next
// version appears inside the ring first, and then spreads from there.

/** The output frame of the moment: drawing 202 of the clip's 270. */
export const MOMENT = 405;

// Where each picture lies, in px of the 960x540 picture: x, y, width, height.
const WHOLE = [0, 0, 960, 540], BODY = [370, 70, 240, 220], SPIKE = [0, 170, 180, 200], ARCH = [220, 150, 180, 190], CHIP = [282, 225, 48, 36];
const PICTURES = {
  'whole-original': WHOLE, 'whole-jagged': WHOLE, 'whole-now': WHOLE, 'whole-blurred': WHOLE,
  'body-jagged': BODY, 'body-smooth': BODY, 'body-sharp': BODY, 'body-now': BODY,
  'spike-now': SPIKE, 'spike-formula': SPIKE,
  'arch-now': ARCH, 'arch-greener': ARCH, 'arch-green': CHIP, 'arch-squashed': CHIP,
};
const url = (name) => `choices/${name}.webp`;

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
/** 0 before a, 1 after b, eased in between. */
const ramp = (p, a, b) => smooth(clamp01((p - a) / (b - a)));
/** Up from a to b, and down again from c to d. */
const bump = (p, a, b, c, d) => ramp(p, a, b) * (1 - ramp(p, c, d));

// ---- Poses: screen px = picture px * s + (x, y) ----

let w = 0, h = 0;                                // of the screen, in CSS px
const cover = () => Math.max(w / 960, h / 540);
const around = (s, cx, cy, ax, ay) => ({ s, x: ax - cx * s, y: ay - cy * s });
/** The whole picture, as the live player shows it at this zoom. */
const whole = (zoom) => around(cover() * zoom, 480, 270, w / 2, h / 2);
/** A ring's radius and place on screen. The caption is below it on a phone, and beside it on a computer. */
const ringOnScreen = () => (w < h ? { r: Math.min(0.41 * w, 0.22 * h), x: 0.5 * w, y: 0.37 * h } : { r: Math.max(0.3 * h, 0.17 * w), x: 0.63 * w, y: 0.47 * h });
const closeTo = ([cx, cy, r]) => { const on = ringOnScreen(); return around(on.r / r, cx, cy, on.x, on.y); };
/** From one pose to another, zooming about a fixed point. */
function travel(a, b, t) {
  const s = a.s * (b.s / a.s) ** t, share = Math.abs(b.s / a.s - 1) < 0.02 ? t : (s - a.s) / (b.s - a.s);
  return { s, x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
}
/** The same, by way of a third one. */
const travelVia = (a, m, b, t) => (t < 0.5 ? travel(a, m, smooth(2 * t)) : travel(m, b, smooth(2 * t - 1)));

// ---- What each step shows at p, from 0 at its start to 1 at its end ----

// The rings: x, y and radius in the picture.
const LUMP = [478, 178, 36], FLANK = [492, 176, 46], KICK = [55, 266, 25], REDDISH = [306, 243, 17];
const all = (name, alpha = 1, gain = 1) => ({ name, alpha, gain });
const inRing = (name, [x, y], r, alpha = 1) => ({ name, alpha, gain: 1, ring: [x, y, r] });

/** One version makes way for the next: ring, look inside, spread. */
function change(p, ring, before, after, pose, kind) {
  const [, , r] = ring, open = r * ramp(p, 0.36, 0.5), spread = 620 * ramp(p, 0.68, 0.9) ** 2;
  return {
    pose,
    layers: [...before, ...after.map((name) => inRing(name, ring, open + spread))],
    marks: [{ kind: 'ring', at: ring, drawn: ramp(p, 0.16, 0.34), alpha: 1 - ramp(p, 0.78, 0.9) },
      ...(kind ? [{ kind, at: ring, drawn: ramp(p, 0.56, 0.66), alpha: 1 - ramp(p, 0.84, 0.95) }] : [])],
    then: p > 0.46,
  };
}

const STEPS = {
  soft(p) {
    return {
      pose: travel(whole(fitZoom()), closeTo(LUMP), ramp(p, 0.22, 0.62)),
      layers: [all('whole-original', ramp(p, 0, 0.12))],
      note: p > 0.6 && 'The video, enlarged', then: p > 0.5, live: { zoom: fitZoom() },
    };
  },
  tangle(p) {
    return {
      pose: travel(closeTo(LUMP), whole(1), ramp(p, 0, 0.2)),
      layers: [all('whole-original', 1 - ramp(p, 0.14, 0.26))],
      live: { glow: 0, lines: 0.01 + 0.99 * clamp01((p - 0.2) / 0.6) ** 1.6 }, then: true,
    };
  },
  light: (p) => ({ live: { glow: ramp(p, 0.12, 0.7) }, layers: [], then: true }),
  smooth(p) {
    const at = p < 0.18 ? travel(whole(1), closeTo(LUMP), ramp(p, 0.02, 0.18)) : closeTo(LUMP);
    return {
      ...change(p, LUMP, [all('whole-jagged', ramp(p, 0, 0.03)), all('body-jagged', ramp(p, 0.08, 0.14))], ['body-smooth'], at),
      note: p < 0.16 ? '' : p < 0.42 ? 'First version' : 'Smoother version', score: p < 0.42 ? 98.2 : 98.2 - 2 * ramp(p, 0.42, 0.56), was: p > 0.42 && 98.2,
    };
  },
  sharper: (p) => ({
    ...change(p, LUMP, [all('body-smooth')], ['body-sharp'], closeTo(LUMP)),
    note: p < 0.42 ? 'Smoother version' : 'Sharper version',
  }),
  missing(p) {
    // The change, and then the video once more in the same ring.
    const q = Math.min(1, p / 0.7), back = bump(p, 0.78, 0.85, 0.96, 1), look = change(q, FLANK, [all('body-sharp')], ['whole-now', 'body-now'], travel(closeTo(LUMP), closeTo(FLANK), ramp(q, 0, 0.16)), 'tick');
    look.layers.push(inRing('whole-original', FLANK, FLANK[2] * back));
    look.marks.push({ kind: 'ring', at: FLANK, drawn: ramp(p, 0.71, 0.79), alpha: 1 - ramp(p, 0.96, 1) });
    return { ...look, note: q < 0.42 ? 'Sharper version' : p < 0.8 ? 'Today' : 'The video, for comparison', score: q > 0.46 && 98.3, was: 98.2 };
  },
  formula(p) {
    const [, , r] = KICK, open = r * bump(p, 0.36, 0.48, 0.78, 0.9);
    return {
      pose: travelVia(closeTo(FLANK), whole(1), closeTo(KICK), clamp01(p / 0.26)),
      layers: [all('whole-now'), all('body-now', 1 - ramp(p, 0.1, 0.2)), all('spike-now', ramp(p, 0.16, 0.24)), inRing('spike-formula', KICK, open)],
      marks: [{ kind: 'ring', at: KICK, drawn: ramp(p, 0.26, 0.38), alpha: 1 - ramp(p, 0.86, 0.96) }, { kind: 'cross', at: KICK, drawn: ramp(p, 0.62, 0.74), alpha: 1 - ramp(p, 0.8, 0.9) }],
      note: p > 0.24 && p < 0.97 && (p < 0.42 || p > 0.86) ? 'Traced from the video' : p >= 0.42 && p <= 0.86 && 'Drawn by a formula', then: p > 0.56,
    };
  },
  red(p) {
    const [, , r] = REDDISH;
    const shown = p < 0.38 ? 0 : p < 0.5 ? 1 : p < 0.68 ? 2 : 3;
    return {
      pose: travelVia(closeTo(KICK), whole(1), closeTo(REDDISH), clamp01(p / 0.24)),
      layers: [all('whole-now'), all('spike-now', 1 - ramp(p, 0.08, 0.16)), all('arch-now', ramp(p, 0.14, 0.22)),
        inRing('whole-original', REDDISH, r * 1.02, ramp(p, 0.26, 0.32)), inRing('arch-green', REDDISH, r * ramp(p, 0.38, 0.45)),
        inRing('arch-squashed', REDDISH, r * ramp(p, 0.5, 0.57)), inRing('arch-greener', REDDISH, r * 1.02 * ramp(p, 0.68, 0.75))],
      marks: [{ kind: 'ring', at: REDDISH, drawn: ramp(p, 0.22, 0.33) }, { kind: 'query', at: REDDISH, drawn: ramp(p, 0.78, 0.86) }].map((m) => ({ ...m, alpha: 1 - ramp(p, 0.95, 1) })),
      note: ['The original video', 'The same shape, in pure green', 'That green copy, squashed as video', 'A greener version'][p > 0.26 && p < 0.97 ? shown : -1],
      then: p > 0.5, last: p > 0.7,
    };
  },
  dim(p) {
    const middle = { x: 0.5 * w, y: 0.5 * h, r: Math.min(0.36 * w, 0.24 * h) };
    return {
      pose: travel(closeTo(REDDISH), whole(1), ramp(p, 0, 0.18)),
      layers: [all('whole-now', 1, 1 - 0.72 * ramp(p, 0.72, 0.84)), all('arch-now', 1 - ramp(p, 0, 0.1)), all('whole-blurred', bump(p, 0.28, 0.4, 0.62, 0.72))],
      marks: [{ kind: 'cross', on: middle, drawn: ramp(p, 0.46, 0.58), alpha: 1 - ramp(p, 0.62, 0.7) }],
      then: p > 0.74,
    };
  },
  'letters-step': (p) => ({
    pose: whole(1), layers: [all('whole-now', 1, 0.28 - 0.14 * bump(p, 0, 0.1, 0.9, 1))], letters: ramp(p, 0.36, 0.6), then: p > 0.5,
    marks: [{ kind: 'line', on: { x: 0.5 * w, y: 0.47 * h, r: Math.min(0.4 * w, 300) }, drawn: ramp(p, 0.14, 0.28), alpha: 1 - ramp(p, 0.4, 0.5) }],
  }),
  window(p) {
    const zoom = 1 + 1.2 * ramp(p, 0, 0.07), round = p < 0.26 ? 0 : p < 0.46 ? 1 : p < 0.66 ? 2 : 3;
    return {
      pose: whole(zoom), layers: [all('whole-now', 1 - ramp(p, 0, 0.03), 0.28 + 0.72 * ramp(p, 0, 0.03))], live: { zoom },
      playing: round > 1, round, share: [(p - 0.05) / 0.21, (p - 0.26) / 0.2, (p - 0.46) / 0.2, (p - 0.66) / 0.33][round], then: true,
    };
  },
  map: (p) => ({ live: { zoom: 2.2 - 1.2 * ramp(p, 0, 0.2), dim: 1 - 0.8 * ramp(p, 0, 0.2) }, playing: true, layers: [], then: true }),
};
/** The opening screen shows the whole width on a phone held upright. */
const fitZoom = () => (w < h ? w / 960 / cover() : 1);

// ---- The canvas ----

function createPainter(canvas, onReady) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
  if (!gl) return null;
  const textures = new Map();
  let u = null;
  const setUp = () => {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, `#version 300 es
        uniform vec4 rect;                       // x, y, width, height in the picture
        uniform vec3 pose;
        uniform vec2 size;
        out vec2 at, place;
        void main() {
          at = vec2(gl_VertexID & 1, gl_VertexID >> 1);
          place = rect.xy + at * rect.zw;
          vec2 on = (place * pose.x + pose.yz) / size * 2.0 - 1.0;
          gl_Position = vec4(on.x, -on.y, 0.0, 1.0);
        }`],
      [gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        uniform sampler2D picture;
        uniform vec3 ring, pose;                 // ring: radius below 0 for none
        uniform vec2 light;                      // alpha, gain
        in vec2 at, place;
        out vec4 colour;
        void main() {
          float a = light.x;
          if (ring.z >= 0.0) a *= clamp((ring.z - distance(place, ring.xy)) * pose.x + 0.5, 0.0, 1.0);
          colour = vec4(texture(picture, at).rgb * light.y * a, a);
        }`],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    u = Object.fromEntries(['rect', 'pose', 'size', 'ring', 'light'].map((n) => [n, gl.getUniformLocation(program, n)]));
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  };
  setUp();
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); textures.clear(); });
  canvas.addEventListener('webglcontextrestored', () => { setUp(); onReady(); });

  async function load(name) {
    const entry = { texture: null };
    textures.set(name, entry);
    try {
      const picture = await createImageBitmap(await (await fetch(url(name))).blob());
      if (textures.get(name) !== entry) return;   // no longer needed
      entry.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
      picture.close();
      gl.generateMipmap(gl.TEXTURE_2D);
      for (const [key, value] of [['MIN_FILTER', gl.LINEAR_MIPMAP_LINEAR], ['MAG_FILTER', gl.LINEAR], ['WRAP_S', gl.CLAMP_TO_EDGE], ['WRAP_T', gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, gl[`TEXTURE_${key}`], value);
      onReady();
    } catch (e) {
      console.warn(`${name}:`, e);
      if (textures.get(name) === entry) textures.delete(name);
    }
  }
  return {
    /** Keep only these in memory. */
    keep(names) {
      for (const [name, { texture }] of textures) if (!names.has(name)) { gl.deleteTexture(texture); textures.delete(name); }
      for (const name of names) if (!textures.has(name)) load(name);
    },
    /** Returns whether a picture covers what is behind the canvas. */
    draw(pose, layers) {
      const ratio = Math.min(devicePixelRatio, 3), W = Math.round(w * ratio), H = Math.round(h * ratio);
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      let covered = false;
      for (const { name, alpha, gain, ring } of layers) {
        const texture = textures.get(name)?.texture;
        if (!texture || alpha <= 0 || (ring && ring[2] <= 0)) continue;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.uniform4f(u.rect, ...PICTURES[name]);
        gl.uniform3f(u.pose, pose.s, pose.x, pose.y);
        gl.uniform2f(u.size, w, h);
        gl.uniform3f(u.ring, ...(ring || [0, 0, -1]));
        gl.uniform2f(u.light, alpha, gain);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        covered ||= alpha >= 1 && !ring;
      }
      return covered;
    },
  };
}

// ---- The pencil ----

const stroke = (points) => 'M' + points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L');
/** The strokes of a mark around (x, y), a little uneven, as if by hand. */
const HAND = {
  ring(x, y, r) {
    const points = [];
    for (let i = 0; i <= 90; i++) {
      const a = -2.2 + i / 90 * 6.95, out = r * (1.035 + 0.022 * Math.sin(2 * a + 0.6) + 0.014 * Math.sin(5 * a) + 0.05 * (i / 90) ** 3);
      points.push([x + out * Math.cos(a), y + out * 0.985 * Math.sin(a)]);
    }
    return [points];
  },
  cross: (x, y, r) => [[-1, 1], [1, -1]].map(([from, to], k) => Array.from({ length: 13 }, (_, i) => {
    const t = i / 12, bend = 0.05 * Math.sin(Math.PI * t);
    return [x + r * 0.78 * (from + (to - from) * t) + r * bend, y + r * 0.78 * (-1 + 2 * t) * (k ? 0.96 : 1) - r * bend];
  })),
  tick: (x, y, r) => [[[x + 0.5 * r, y + 0.74 * r], [x + 0.68 * r, y + 0.98 * r], [x + 0.74 * r, y + 1.02 * r], [x + 0.9 * r, y + 0.66 * r], [x + 1.14 * r, y + 0.3 * r]]],
  query(x, y, r) {
    const hook = Array.from({ length: 16 }, (_, i) => { const a = -3 + i / 15 * 4.1; return [x + 0.86 * r + 0.17 * r * Math.cos(a), y - 0.94 * r + 0.17 * r * Math.sin(a)]; });
    return [[...hook, [x + 0.87 * r, y - 0.7 * r], [x + 0.865 * r, y - 0.6 * r]], [[x + 0.86 * r, y - 0.49 * r], [x + 0.875 * r, y - 0.47 * r]]];
  },
  line: (x, y, r) => [Array.from({ length: 20 }, (_, i) => [x - r + 2 * r * i / 19, y + 4 * Math.sin(i * 0.9) - 5 * i / 19])],
};
/** The mark as SVG paths, of which the first part is drawn. */
function pencil({ kind, drawn, alpha = 1 }, x, y, r, width = 4) {
  const strokes = HAND[kind](x, y, r);
  return strokes.map((points, i) => {
    const part = clamp01(drawn * strokes.length - i);
    return part > 0 ? `<path d="${stroke(points)}" pathLength="1" stroke-width="${width}" stroke-dasharray="${part} 2" opacity="${alpha}"/>` : '';
  }).join('');
}

// ---- The story ----

/** The rounds of the window onto the original, as they were: how large it is, and which way it goes. */
const ROUNDS = [
  { width: 1, height: 0.7, up: true }, { width: 0.4, height: 1.7, up: true },
  { width: 0.46, height: 1 }, { width: 0.5, height: 1 },
];

export function createStory({ onReady }) {
  const $ = (id) => document.getElementById(id);
  const steps = [...document.querySelectorAll('.step')].map((el) => ({ el, cap: el.querySelector('.cap'), look: STEPS[el.id] }));
  const canvas = $('stills'), marks = $('marks'), note = $('note'), score = $('score'), letters = $('letters');
  const pane = $('pane'), screen = pane.querySelector('.screen'), rounds = [...document.querySelectorAll('#rounds li')];
  const painter = createPainter(canvas, onReady);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let kept = '';

  /** The pictures that a step uses anywhere. */
  const namesOf = (step) => (step ? (step.names ??= [0, 0.4, 0.6, 0.9, 1].flatMap((p) => step.look(p).layers.map((l) => l.name))) : []);

  /** The strip of rings near the end: left half before, right half after. */
  function fillMap() {
    for (const chip of document.querySelectorAll('#choices a')) {
      const { ring, before, after, kind } = chip.dataset, view = chip.querySelector('.view');
      if (before) {
        const [cx, cy, r] = ring.split(',').map(Number), d = view.clientWidth, s = d / (2 * r);
        for (const [i, name] of [before, after].entries()) {
          const [x, y, width, height] = PICTURES[name], half = view.children[i];
          half.style.background = `url(${url(name)}) ${(x - cx) * s + d / 2}px ${(y - cy) * s + d / 2}px / ${width * s}px ${height * s}px no-repeat #000`;
        }
      }
      const d = view.clientWidth;
      chip.querySelector('svg').innerHTML = pencil({ kind: 'ring', drawn: 1 }, d / 2, d / 2, d / 2 - 2, 2.5) + (kind ? pencil({ kind, drawn: 1 }, d / 2, d / 2, d / 2 - 2, 2.5) : '');
    }
  }
  for (const chip of document.querySelectorAll('#choices a')) {
    chip.addEventListener('click', (e) => {
      e.preventDefault();
      const el = $(chip.hash.slice(1));
      scrollTo({ top: el.offsetTop + 0.62 * el.offsetHeight, behavior: 'instant' });
    });
  }
  let filled = 0, clipReady = false;

  function showWindow(at) {
    const round = at && ROUNDS[at.round];
    pane.style.visibility = round && clipReady ? 'visible' : 'hidden';   // never an empty window
    rounds.forEach((li, i) => { li.className = !at ? '' : i === at.round ? 'on' : i < at.round ? 'past' : ''; });
    if (!round) return;
    const W = round.width * w, H = round.height * h, t = clamp01(at.share);
    const x = Math.round(round.up ? (w - W) / 2 : -W - 6 + (w + W + 12) * t), y = Math.round(round.up ? h + 6 - (h + H + 12) * t : 0);
    pane.style.width = `${W}px`;
    pane.style.height = `${H}px`;
    pane.style.transform = `translate(${x}px, ${y}px)`;
    pane.style.setProperty('--tag', `${Math.min(Math.max(0, -y), H - 60) + 0.12 * h}px`);
    screen.style.width = `${w}px`;
    screen.style.height = `${h}px`;
    screen.style.transform = `translate(${-x}px, ${-y}px)`;
  }

  return {
    /** There is a picture of the clip to show. */
    clipReady() { clipReady = true; },
    /** The picture has no clip to compare with. */
    leaveOut(id) {
      const i = steps.findIndex(({ el }) => el.id === id);
      if (i >= 0) steps.splice(i, 1)[0].el.remove();
      document.querySelector(`#choices a[href="#${id}"]`)?.closest('li').remove();
      showWindow(null);
    },
    /**
     * Show what belongs to the current scroll position. Returns what the live
     * waveform should do: how it looks, whether it plays, and whether it is hidden.
     */
    update(width, height) {
      w = width;
      h = height;
      const i = steps.findIndex(({ el }) => { const { top, bottom } = el.getBoundingClientRect(); return top <= 0 && bottom > 0; });
      const step = steps[i], first = steps[0].el.getBoundingClientRect().top > 0;
      const next = step ? i : first ? 0 : steps.length - 1;
      const names = new Set([next - 1, next, next + 1].flatMap((k) => namesOf(steps[k])));
      if (painter && String([...names]) !== kept) { kept = String([...names]); painter.keep(names); }
      let p = 0, look = { layers: [], live: { zoom: first ? fitZoom() : 1 }, playing: true };
      if (step) {
        const { top, height: length } = step.el.getBoundingClientRect();
        p = -top / length;
        look = step.look(p);
        // Without motion: the pose of the middle of the step, at once.
        if (calm && look.pose) look.pose = step.look(step.el.id === 'soft' ? 0.7 : 0.4).pose;
      } else if (!first) look.live.dim = 0.2;
      for (const s of steps) {
        const on = s === step;
        if (s.cap.hidden === on) s.cap.hidden = !on;
        if (!on) continue;
        const last = s === steps.at(-1);
        s.cap.style.opacity = Math.min(1, p / 0.05, last ? 1 : (1 - p) / 0.04);
        s.cap.classList.toggle('then', !!look.then);
        s.cap.classList.toggle('last', !!look.last);
      }
      const pose = look.pose || whole(1);
      const covered = painter ? painter.draw(pose, look.layers) : false;
      canvas.style.visibility = look.layers.length ? 'visible' : 'hidden';
      marks.innerHTML = (look.marks || []).filter((m) => m.drawn > 0 && m.alpha !== 0).map((m) => {
        const on = m.on || { x: m.at[0] * pose.s + pose.x, y: m.at[1] * pose.s + pose.y, r: m.at[2] * pose.s };
        return pencil(m, on.x, on.y, on.r);
      }).join('');
      note.textContent = look.note || '';
      const on = ringOnScreen();
      note.style.transform = `translate(${on.x}px, ${on.y + on.r + (w < h ? 14 : 18)}px) translateX(-50%)`;
      score.hidden = !look.score;
      if (look.score) {
        score.querySelector('b').textContent = `${look.score.toFixed(1)}%`;
        score.style.setProperty('--now', (look.score - 90) / 10);
        score.style.setProperty('--was', look.was ? (look.was - 90) / 10 : -1);
      }
      letters.hidden = look.letters === undefined;
      if (!letters.hidden) letters.style.setProperty('--new', look.letters);
      showWindow(look.round === undefined ? null : look);
      if (step?.el.id === 'tangle') $('count').textContent = Math.max(1, Math.round(+$('count').dataset.total * look.live.lines));
      if (step?.el.id === 'map' && filled !== w) { filled = w; fillMap(); }
      return { zoom: 1, glow: 1, soft: 0, lines: 1, dim: 1, ...look.live, playing: !!look.playing || !step || (step.el.id === 'soft' && p < 0.12), covered };
    },
  };
}
