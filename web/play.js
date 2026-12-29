// The controls of the story page: what each one does to the drawing, where it goes
// while the page scrolls, and how a hand takes over.

import { stageFrame } from './stages.js';

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const smooth = (t) => t * t * (3 - 2 * t);

/** A decoded frame with the reader's settings: 1 is what the project uses, for each of them. `lines` is a share, brightest first. */
export function playFrame(fr, { glow = 1, thick = 1, colour = 1, haze = 1, lines = 1 }) {
  if (lines < 1) fr = firstLines(fr, lines);
  fr = stageFrame(fr, { glow: Math.min(1, glow) });
  const extra = Math.max(0, glow - 1), light = 1 + 7 * extra, mist = haze * (1 + 3 * extra);
  const ink = 1 + 1.6 * (1 - Math.min(1, glow));      // bare lines alone are too faint to follow on a phone
  if (extra || ink > 1 || thick !== 1) {
    const { look } = fr;
    fr = { ...fr, look: { ...look, A: look.A.map((rgb) => rgb.map((v) => v * light * ink)),
      sigma: look.sigma.map((s) => s * thick), soft_sigma: look.soft_sigma.map((s) => s * thick) } };
  }
  if (mist !== 1) fr = { ...fr, haze: fr.haze.map((h) => h * mist) };
  if (colour !== 1) fr = { ...fr, tintSteps: fr.tintSteps / Math.max(colour, 1e-3) };
  return fr;
}

/** Only the strongest lines; the last of them fades in. */
function firstLines(fr, share) {
  const n = fr.lens.length, light = new Float64Array(n), b = new Float32Array(fr.b);
  for (let k = 0, i = 0; k < n; k++) for (const end = i + fr.lens[k]; i < end; i++) light[k] += fr.b[i];
  const rank = new Uint32Array(n);
  [...light.keys()].sort((p, q) => light[q] - light[p]).forEach((k, r) => { rank[k] = r; });
  const shown = Math.max(1, share * n);
  for (let k = 0, i = 0; k < n; k++) {
    const gain = clamp01(shown - rank[k]);
    for (const end = i + fr.lens[k]; i < end; i++) b[i] *= gain;
  }
  return { ...fr, b };
}

/** From a fader's place (0 to 1, 0.5 is right) to a factor between `least` and `most`. */
const factor = (least, most) => (v) => (v < 0.5 ? least + (1 - least) * v * 2 : most ** (v * 2 - 1));
const amount = factor(0, 4), thickness = factor(0.3, 6), pace = factor(0.1, 4);
const RIGHT = 'Just right';
const verdict = (little, much) => (v) => (Math.abs(v - 0.5) < 0.03 ? RIGHT : v < 0.5 ? little : much);

/**
 * name     on the fader, and `ends`, the words at its two ends
 * path     where scrolling takes it: [share of the stop, place], ...
 * right    the place the project uses, if there is one
 * set      what a place means for the view
 * say      the word above the fader
 */
export const FADERS = {
  size: { name: 'Size', ends: ['Small', 'Big'], path: [[0, 0], [0.75, 1]], set: (v) => ({ grow: v }),
    say: (v) => (v < 0.2 ? 'Too small' : v < 0.6 ? 'Getting soft' : 'Just blur') },
  lines: { name: 'Lines', ends: ['One', 'All'], path: [[0, 0], [0.8, 1]], right: 1, set: (v) => ({ lines: v ** 3 }),
    say: (v, { count }) => { const n = Math.max(1, Math.round(v ** 3 * count)); return `${n} line${n === 1 ? '' : 's'}`; } },
  light: { name: 'Light', ends: ['None', 'Blinding'], path: [[0, 0], [0.45, 1], [0.6, 1], [0.85, 0.5]], right: 0.5,
    set: (v) => ({ glow: v * 2 }), say: verdict('Too cold', 'Too much') },
  width: { name: 'Thickness', ends: ['Thin', 'Thick'], path: [[0, 0.5 + Math.log(0.85 / 0.42) / Math.log(6) / 2], [0.2, 0.95], [0.32, 0.95], [0.56, 0.02], [0.66, 0.02], [0.86, 0.5]], right: 0.5,
    note: [0.5 + Math.log(0.85 / 0.42) / Math.log(6) / 2, 'First try'], set: (v) => ({ thick: thickness(v) }), say: verdict('Too thin', 'Too thick') },
  smooth: { name: 'Smoothness', ends: ['Jagged', 'Soft'], path: [[0, 0], [0.22, 0], [0.45, 1], [0.62, 1], [0.86, 0.5]], right: 0.5,
    set: (v) => ({ jagged: clamp01(1.25 - 2.8 * v), soft: clamp01(2.8 * v - 1.55) }), say: verdict('Too jagged', 'Too soft') },
  colour: { name: 'Trust the video', ends: ['Not at all', 'Too much'], path: [[0, 0.5], [0.3, 1], [0.4, 1], [0.65, 0], [0.75, 0], [0.92, 0.5]], right: 0.5, open: true,
    set: (v) => ({ colour: amount(v) }), say: (v) => (v < 0.15 ? 'Only green' : v < 0.44 ? 'Greener' : v < 0.56 ? 'As in the video' : 'Way too much') },
  dim: { name: 'Darkness', ends: ['Bright', 'Black'], path: [[0, 0], [0.2, 0], [0.5, 1], [0.6, 1], [0.86, 0.72]], right: 0.72,
    set: (v) => ({ dim: 1 - v }), say: (v) => (Math.abs(v - 0.72) < 0.04 ? RIGHT : v < 0.72 ? 'Too bright' : 'Too dark') },
  window: { name: 'Window', ends: ['Left', 'Right'], path: [[0, 0], [1, 1]], set: (v) => ({ window: v }), say: () => '' },
};
/** The same controls together, for the end. All start somewhere wrong. */
export const DESK = {
  light: { ...FADERS.light, path: [[0, 0.8], [0.6, 0.5]] },
  width: { ...FADERS.width, note: null, path: [[0, 0.75], [0.6, 0.5]] },
  colour: { ...FADERS.colour, name: 'Colour', path: [[0, 0.9], [0.6, 0.5]] },
  haze: { name: 'Haze', ends: ['None', 'Fog'], path: [[0, 0.9], [0.6, 0.5]], right: 0.5, set: (v) => ({ haze: v < 0.5 ? v * 2 : 5 ** (v * 2 - 1) }), say: verdict('Too clear', 'Too foggy') },
  speed: { name: 'Speed', ends: ['Slow', 'Fast'], path: [[0, 0.1], [0.6, 0.5]], right: 0.5, set: (v) => ({ speed: pace(v) }), say: verdict('Too slow', 'Too fast') },
};

/** Where scrolling alone puts a fader, at share p of its stop. */
function along(path, p) {
  let i = 0;
  while (i < path.length - 1 && path[i + 1][0] < p) i++;
  const [p0, v0] = path[i], [p1, v1] = path[Math.min(i + 1, path.length - 1)];
  return p1 > p0 ? v0 + (v1 - v0) * smooth(clamp01((p - p0) / (p1 - p0))) : v0;
}

/** One fader on the page. What a hand did to it wears off as the page scrolls on. */
export class Fader {
  constructor(spec, onChange) {
    Object.assign(this, { spec, onChange, p: 0, hand: 0 });
    const el = this.el = document.createElement('div');
    el.className = 'fader';
    el.innerHTML = `<div class="rail"><i class="right"></i><i class="note"></i><b class="knob"></b><input type="range" min="0" max="1" step="0.01"></div><div class="ends" aria-hidden="true"><span></span><strong></strong><span></span></div>`;
    [this.rail, this.input] = ['.rail', 'input'].map((q) => el.querySelector(q));
    const [low, high] = el.querySelectorAll('.ends span');
    [low.textContent, high.textContent] = spec.ends;
    el.querySelector('strong').textContent = spec.name;
    this.input.ariaLabel = spec.name;
    if (spec.right === undefined) el.querySelector('.right').remove(); else el.style.setProperty('--right', spec.right);
    const note = el.querySelector('.note');
    if (spec.note) { note.style.setProperty('--at', spec.note[0]); note.textContent = spec.note[1]; } else note.remove();
    this.input.addEventListener('input', () => this.put(+this.input.value));
    this.drag(this.rail, true);
    this.show();
  }
  get value() { return clamp01(along(this.spec.path, this.p) + this.hand); }
  get isRight() { return this.spec.right !== undefined && Math.abs(this.value - this.spec.right) < 0.03; }
  /** By hand. */
  put(v) {
    this.hand = clamp01(v) - along(this.spec.path, this.p);
    this.show();
    this.onChange(this);
  }
  /** By scrolling to share p of the stop, `moved` screens from the last place. */
  scroll(p, moved) {
    this.hand = Math.abs(this.hand) < 0.004 ? 0 : this.hand * Math.exp(-5 * moved);
    this.p = p;
    this.show();
  }
  show() {
    const v = this.value;
    if (v === this.shown) return;
    this.shown = v;
    this.el.style.setProperty('--v', v.toFixed(4));
    this.input.value = v;
    this.el.classList.toggle('is-right', this.isRight);
  }
  /** Let `area` move this fader. On the rail the knob jumps to the finger; elsewhere it moves along with it. */
  drag(area, jump = false) {
    let from = null;
    area.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('a, button') || (!jump && e.target.closest('.rail'))) return;
      from = { id: e.pointerId, x: e.clientX, v: this.value, held: false };
      if (jump && e.pointerType === 'mouse') this.take(area, from, e);
    });
    area.addEventListener('pointermove', (e) => {
      if (from?.id !== e.pointerId) return;
      if (!from.held && Math.abs(e.clientX - from.x) < 6) return;      // it may still become a scroll
      this.take(area, from, e);
    });
    for (const type of ['pointerup', 'pointercancel']) area.addEventListener(type, (e) => {
      if (from?.id !== e.pointerId) return;
      if (type === 'pointerup' && jump && !from.held) this.take(area, from, e);
      const { right } = this.spec;
      if (from.held && Math.abs(this.value - right) < 0.05) this.put(right);   // it clicks into place
      from = null;
      this.el.classList.remove('held');
    });
    if (jump) area.addEventListener('pointerdown', (e) => e.stopPropagation());
  }
  take(area, from, e) {
    if (!from.held) { from.held = true; area.setPointerCapture(e.pointerId); this.el.classList.add('held'); }
    const { left, width } = this.rail.getBoundingClientRect();
    this.put(area === this.rail ? (e.clientX - left) / width : from.v + (e.clientX - from.x) / width);
  }
}
