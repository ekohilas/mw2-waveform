// The clues of the story page: where the camera looks in each scene, and what is
// drawn on top. Lengths are px of the 1280x720 clip, and d is a drawing (0..269).
//
// A scene's look(p) says what the stage shows when p (0..1) of the scene has been scrolled:
//   d          drawing to stop at, or null to keep playing
//   cx, cy     point of the clip in the middle of the view
//   span       clip px across the screen
//   from, to   part of the screen's width that shows the original clip, 0..1
//   glow, soft see stages.js
//   lines      share of the drawing's lines that are there yet, 0..1
//   dim        brightness
//   still      draw as sharp as possible, because the picture stays
//   inStep     wait for the original clip when it is late
import { loud, busy, sound, outlines } from './case/evidence.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);
/** Goes from a to b while p goes from p0 to p1. */
const ramp = (p, p0, p1, a = 0, b = 1) => a + (b - a) * smooth(clamp01((p - p0) / (p1 - p0)));
const steady = (p, p0, p1, a, b) => a + (b - a) * clamp01((p - p0) / (p1 - p0));
const tall = () => innerWidth < innerHeight;
const by = (phone, wide) => (tall() ? phone : wide);

export const BASE = { d: null, cx: 640, cy: 360, span: 1280, from: 0, to: 0, glow: 1, soft: 0, lines: 1, dim: 1 };

// docs/layers.md (PR 15): the ripple's steps, five for every four drawings.
const ringSteps = (t) => t + Math.floor((t + 1) / 4) - 210.43;
const ringX = (steps) => 640 + 13.675 * steps - 4;                  // its upper tip leans in by 4 px
const RING = [175, 199];
// The same source: the middle of the ghost, read off the clip by hand, and its pulses.
const GHOST = [[178, 819], [185, 784], [190, 740], [195, 691], [200, 641], [206, 583], [210, 520], [214, 485], [218, 415], [222, 350], [226, 250], [231, 145], [236, 75]];
const PULSES = [189, 200, 210, 221, 231];
function ghostX(t) {
  const i = Math.min(GHOST.length - 2, Math.max(0, GHOST.findIndex(([d]) => d >= t) - 1)), [a, x] = GHOST[i], [b, y] = GHOST[i + 1];
  return x + (y - x) * clamp01((t - a) / (b - a));
}
const TRACED = [202, 210, 222];

const SVG = 'http://www.w3.org/2000/svg';
function add(parent, tag, attributes = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const k in attributes) el.setAttribute(k, attributes[k]);
  return parent.appendChild(el);
}
const line = (points) => 'M' + points.map(([x, y]) => `${x} ${y}`).join('L');
/** Draw a path's first `share`. */
const drawn = (path, share) => { path.style.strokeDashoffset = 1 - share; path.style.visibility = share > 0 ? '' : 'hidden'; };
const path = (g, points, cls) => add(g, 'path', { d: line(points), class: cls, pathLength: 1, 'stroke-dasharray': 1 });
const show = (el, opacity) => { el.style.opacity = opacity; el.style.visibility = opacity > 0 ? '' : 'hidden'; };

/** A picture that lies exactly over its place in the clip and is wiped in from the left. */
function patch(g, name, [x, y, width, height], pixels) {
  const id = `wipe-${name}`, wipe = add(add(g, 'clipPath', { id }), 'rect', { x: x - 1, y: y - 1, height: height + 2 });
  const box = add(g, 'g', { 'clip-path': `url(#${id})` });
  add(box, 'image', { href: `case/${name}.webp`, x, y, width, height, preserveAspectRatio: 'none', class: pixels ? 'pixels' : '' });
  const edge = add(g, 'path', { class: 'mark' });
  return (share, end = 0) => {                   // shows from `end` to `share` of its width
    wipe.setAttribute('x', x - 1 + (width + 2) * end);
    wipe.setAttribute('width', Math.max(0, (width + 2) * (share - end)));
    const at = share < 1 ? share : end;
    edge.setAttribute('d', at > 0 && at < 1 ? `M${x + width * at} ${y}v${height}` : '');
  };
}

const BROWN = [344, 276, 128, 112];              // the test pictures' place in the clip, in drawing 203
const LINE_COLOURS = ['#8ba566', '#56a532', '#81a560'];
const COPY = [534, 294, 211.05, 118.2];          // the early copies' place, in drawing 125

export const scenes = {
  evidence: {
    look(p) {
      const close = ramp(p, 0.2, 0.36) - ramp(p, 0.48, 0.58), wide = by(1000, 1280), near = by(90, 170);
      // Close up on one drawing, then back out and leaf through the next ones.
      return { ...BASE, to: ramp(p, 0, 0.12), cy: 360 - 20 * close, span: wide * (near / wide) ** close, d: p < 0.18 ? null : Math.round(steady(p, 0.52, 1, 125, 185)) };
    },
  },
  sound: {
    look: (p) => ({ ...BASE, to: 1, d: p < 0.55 ? Math.round(steady(p, 0.12, 0.5, 0, 269)) : 100, span: by(ramp(p, 0.5, 0.6, 1100, 640), ramp(p, 0.5, 0.6, 1280, 900)) }),
    build(world, screen) {
      const graph = add(screen, 'g'), at = add(graph, 'path', { class: 'mark thin' });
      const b = path(graph, [[0, 0], [1, 0]], 'green'), l = path(graph, [[0, 0], [1, 0]], 'mark');
      const labels = [['busy picture', 'lit'], ['loud sound', '']].map(([text, cls]) => { const t = add(graph, 'text', { class: cls }); t.textContent = text; return t; });
      const wave = path(world, sound.map((v, i) => [280 + i * 720 / (sound.length - 1), 360 - 110 * v]), 'mark');
      return (p, { width, height }) => {
        const share = steady(p, 0.12, 0.5, 0, 1), top = height * 0.56, tall = height * 0.12, x = (i) => 20 + i / 269 * (width - 40);
        const curve = (v) => line(v.map((q, i) => [x(i).toFixed(1), (top + tall * (1 - q)).toFixed(1)]));
        b.setAttribute('d', curve(busy));
        l.setAttribute('d', curve(loud));
        drawn(b, share);
        drawn(l, share);
        at.setAttribute('d', `M${x(share * 269)} ${top - 10}v${tall + 20}`);
        labels.forEach((t, i) => { t.setAttribute('x', 20 + i * 130); t.setAttribute('y', top - 18); });
        show(graph, 1 - ramp(p, 0.5, 0.56));
        drawn(wave, ramp(p, 0.62, 0.8));
      };
    },
  },
  ding: {
    look: (p) => ({ ...BASE, to: 1, d: Math.round(steady(p, 0.06, 0.66, RING[0], RING[1])), cx: by(steady(p, 0.06, 0.66, 850, 1040), 960), cy: 320, span: by(420, 720) }),
    build(world) {
      const marks = [];
      for (let t = RING[0]; t <= RING[1]; t++) {
        const s = ringSteps(t);
        if (t > RING[0] && ringSteps(t - 1) < s - 1.5) marks.push({ t, missing: true, x: ringX(s - 1) });
        marks.push({ t, x: ringX(s) });
      }
      for (const m of marks) {
        m.el = add(world, 'path', { d: m.missing ? `M${m.x - 4} 435a4 4 0 1 0 8 0a4 4 0 1 0 -8 0` : `M${m.x} 426v18`, class: m.missing ? 'missing' : 'mark' });
        m.fill = m.missing && add(world, 'path', { d: `M${m.x} 426v18`, class: 'mark' });
      }
      const now = add(world, 'path', { class: 'mark thin' });
      return (p, { d }) => {
        for (const m of marks) {
          show(m.el, m.t <= d ? 1 : 0);
          if (m.fill) { show(m.fill, ramp(p, 0.76, 0.9)); show(m.el, m.t <= d ? 1 - ramp(p, 0.76, 0.9) : 0); }
        }
        now.setAttribute('d', `M${ringX(ringSteps(d))} 426V${360 - 0.85 * 554 * Math.exp(-ringSteps(d) / 14.6)}`);
      };
    },
  },
  ghost: {
    look(p) {
      // Walk past it once, then stop at the three drawings in which a line traces it.
      const d = p < 0.62 ? Math.round(steady(p, 0.02, 0.58, 184, 233)) : TRACED[Math.min(2, Math.floor((p - 0.62) / 0.127))];
      const close = ramp(p, 0.58, 0.64), x = by(ghostX(d), 640 + (ghostX(d) - 640) * (0.4 + 0.6 * close));
      return { ...BASE, to: 1, d, cx: Math.max(by(200, 320), x), cy: 320 - 40 * close, span: by(480 - 130 * close, 1000 - 450 * close) };
    },
    build(world) {
      const shade = add(world, 'radialGradient', { id: 'spot', gradientUnits: 'userSpaceOnUse', r: 330, cy: 280 });
      for (const [offset, opacity] of [[0.3, 0], [0.6, 0.72], [1, 0.72]]) add(shade, 'stop', { offset, 'stop-opacity': opacity });
      const spot = add(world, 'rect', { x: -2000, y: -2000, width: 5280, height: 4720, fill: 'url(#spot)' });
      const pulses = PULSES.map((t) => ({ t, el: add(world, 'path', { d: `M${ghostX(t)} 118l-7 -12h14z`, class: 'flag' }) }));
      const lines = TRACED.map((t) => path(world, outlines[t], 'mark'));
      return (p, { d }) => {
        shade.setAttribute('cx', ghostX(d));
        show(spot, ramp(p, 0.3, 0.36));
        for (const { t, el } of pulses) show(el, p > 0.31 && p < 0.62 && d >= t ? 1 : 0);
        lines.forEach((el, i) => { const start = 0.62 + i * 0.127; drawn(el, p >= start && (i === 2 || p < start + 0.127) ? ramp(p, start + 0.015, start + 0.07) : 0); });
      };
    },
  },
  brown: {
    look: (p) => ({ ...BASE, to: 1, d: 203, cx: ramp(p, 0, 0.2, 420, 400), cy: ramp(p, 0, 0.2, 340, 332), span: by(ramp(p, 0, 0.2, 340, 96), ramp(p, 0, 0.2, 560, 150)) }),
    build(world, screen) {
      // The line's average colour in each picture, all made equally bright.
      const chips = LINE_COLOURS.map((fill) => add(screen, 'rect', { fill, height: 44, y: 78, rx: 2 }));
      const green = patch(world, 'brown-green', BROWN, true), squeezed = patch(world, 'brown-compressed', BROWN, true);
      const ring = add(world, 'circle', { cx: 397, cy: 333, r: 19, class: 'mark', pathLength: 1, 'stroke-dasharray': 1 });
      return (p, { width }) => {
        const w = Math.min(110, width / 3 - 18);
        chips.forEach((el, i) => {
          el.setAttribute('width', w);
          el.setAttribute('x', width / 2 + (i - 1.5) * (w + 8) + 4);
          show(el, ramp(p, [0.14, 0.34, 0.6][i], [0.22, 0.44, 0.7][i]));
        });
        drawn(ring, ramp(p, 0.1, 0.2));
        green(ramp(p, 0.27, 0.42));
        squeezed(ramp(p, 0.54, 0.7));
      };
    },
  },
  rebuild: {
    look: (p) => ({ ...BASE, d: 125, span: by(560, 1000), to: 1, from: ramp(p, 0.02, 0.12), lines: Math.round(400 * steady(p, 0.1, 0.5, 0.05, 1) ** 2) / 400, glow: ramp(p, 0.6, 0.9, 0.15) }),
  },
  copy: {
    look: (p) => ({ ...BASE, d: p > 0.93 ? null : 125, still: p <= 0.93, cy: 353, span: by(ramp(p, 0, 0.12, 200, 128), 205) }),
    build(world) {
      const jagged = patch(world, 'copy-jagged', COPY), soft = patch(world, 'copy-soft', COPY);
      return (p) => {
        jagged(1, ramp(p, 0.3, 0.45));
        soft(ramp(p, 0.3, 0.45), ramp(p, 0.58, 0.76));
      };
    },
  },
  compare: {
    look: (p) => ({ ...BASE, inStep: true, span: by(290, 560), from: steady(p, 0.03, 0.97, -0.5, 1), to: steady(p, 0.03, 0.97, 0, 1.5) }),
  },
};
