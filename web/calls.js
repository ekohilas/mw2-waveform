// The five calls of the story page: two real versions of the same moment, the reader's
// pick, and then the project's. Someone who only scrolls sees the project's pick arrive.
// The clips are drawn by earlier versions of this project: tools/web/make_calls.sh.
import { loadFootage } from './footage.js';
import { watch } from './headings.js';

const FPS = 30000 / 1001;
const REVEAL = 0.5;                              // share of the way through a scene at which the pick shows by itself

// pick: which side the project chose, null while that is open.
// level: the version a reader ends up with who prefers the other side (calls/yours-N.mp4).
const CALLS = {
  smooth: { ask: 'Which lines look better?', pick: 1, level: 0, clip: 'smooth', score: ['95% match', '87% match'],
    then: 'The computer scored the jagged one higher. A person looked, and chose smooth.' },
  sharp: { ask: 'Now which?', pick: 0, level: 1, clip: 'sharp',
    then: 'Smooth, but blurry. So every thin line was redrawn half as wide.' },
  rich: { ask: 'And these?', pick: 1, level: 2, clip: 'rich',
    then: 'Faint threads, truer colour. The computer found them; a person said yes.' },
  dim: { ask: 'Words on top. Which?', pick: 0, clip: 'rich', words: true,
    then: 'Dimmed, never blurred. The light always stays sharp.', other: 'This page now blurs, just for you.' },
  green: { ask: 'What colour was this line?', pick: null, clip: 'green', labels: ['As in the video', 'Pure green'],
    then: 'Still open. A person doubted the brown. The test: save a pure green line as video, and brown appears.', proof: true },
};

/** A copy of `fr` with only its n brightest lines, for drawing them one after another. */
export function firstLines(fr, n) {
  const starts = [], light = [];
  for (let k = 0, s = 0; k < fr.lens.length; s += fr.lens[k++]) {
    let sum = 0;
    for (let j = s; j < s + fr.lens[k]; j++) sum += fr.b[j];
    starts.push(s);
    light.push(sum);
  }
  const keep = [...starts.keys()].sort((a, b) => light[b] - light[a]).slice(0, n);
  const cut = (v) => {
    const out = new Float32Array(keep.reduce((sum, k) => sum + fr.lens[k], 0));
    let at = 0;
    for (const k of keep) { out.set(v.subarray(starts[k], starts[k] + fr.lens[k]), at); at += fr.lens[k]; }
    return out;
  };
  // Faint lines are drawn about as bright as the rest, or most of the tangle couldn't be seen.
  const b = cut(fr.b);
  for (let i = 0, s = 0; i < keep.length; s += fr.lens[keep[i++]]) {
    const line = b.subarray(s, s + fr.lens[keep[i]]), gain = Math.max(1, 0.22 / Math.max(1e-4, ...line));
    for (let j = 0; j < line.length; j++) line[j] *= gain;
  }
  return { ...fr, lens: Uint32Array.from(keep, (k) => fr.lens[k]), x: cut(fr.x), y: cut(fr.y), b, u: cut(fr.u) };
}

const make = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

class Call {
  constructor(el, info, number, decided) {
    Object.assign(this, { el, ...info, number, decided, yours: null, shown: false, near: false, time: 0 });
    const board = make('div', 'board');
    this.pair = make('div', 'pair');
    this.sides = [0, 1].map((i) => {
      const side = make('button', 'side'), canvas = document.createElement('canvas');
      side.type = 'button';
      side.dataset.side = i;
      side.style.setProperty('--still', `url(calls/${this.clip}.jpg)`);
      side.append(canvas);
      if (this.words) side.append(make('span', 'words', 'Nine seconds of light'));
      side.append(make('b', 'name', this.labels?.[i] ?? 'AB'[i]), make('span', 'marks'));
      side.setAttribute('aria-label', `${this.labels?.[i] ?? `Version ${'AB'[i]}`}: ${this.describe(i)}`);
      side.onclick = () => this.choose(i);
      return side;
    });
    this.pair.append(...this.sides);
    if (this.words) this.pair.classList.add('worded');
    this.verdict = make('div', 'verdict');
    this.verdict.setAttribute('aria-live', 'polite');
    this.verdict.append(make('p', 'hint', 'Tap one, or keep scrolling'));
    board.append(make('p', 'step', `Call ${number} of 5`), make('h2', '', this.ask), this.pair, this.verdict);
    el.append(board);
    watch(board.querySelector('h2'));
    new IntersectionObserver(([e]) => { this.near = e.isIntersecting; if (this.near) this.load(); else this.footage?.rest(); }, { rootMargin: '60% 0px' }).observe(el);
  }

  describe(i) {
    return { smooth: ['lines full of tiny zig-zags', 'smooth lines'], sharp: ['thin, crisp lines', 'thick, blurry lines'],
      rich: ['one shade of green, few faint threads', 'more shades and many faint threads'], dim: ['text over a darkened picture', 'text over a blurred picture'],
      green: ['brownish line', 'green line'] }[this.el.dataset.call][i];
  }

  async load() {
    if (this.footage || !('VideoDecoder' in window)) return;   // the stills stay
    this.footage = { show() {}, rest() {} };
    const canvases = this.sides.map((side) => side.querySelector('canvas'));
    const paint = (frame) => {                   // one picture has both versions, one above the other
      const w = frame.displayWidth, h = frame.displayHeight / 2;
      canvases.forEach((c, i) => {
        if (c.width !== w) { c.width = w; c.height = h; }
        const from = this.words ? 1 : i;         // the same picture twice, behind words
        c.getContext('2d').drawImage(frame, 0, from * h, w, h, 0, 0, w, h);
      });
    };
    try {
      this.footage = await loadFootage(`calls/${this.clip}.mp4`, paint, { onProgress() {}, onFirst() {}, onFail() {} });
      this.pictures = this.footage.pictures;
      if (this.near) this.footage.show(0);
    } catch (e) { console.warn(e); }
  }

  choose(i) {
    if (this.shown) return;
    this.yours = i;
    this.reveal();
  }

  reveal() {
    if (this.shown) return;
    this.shown = true;
    const { pick, yours } = this;
    this.el.classList.add('shown', pick === null ? 'open' : `pick-${pick}`);
    this.sides.forEach((side, i) => {
      side.setAttribute('aria-disabled', 'true');
      const marks = side.querySelector('.marks');
      if (this.score) marks.append(make('i', i === 1 - pick ? 'machine best' : 'machine', this.score[i]));
      if (pick === i) marks.append(make('i', 'picked', 'Picked by eye'));
      if (yours === i) marks.append(make('i', 'you', 'Your call'));
    });
    this.verdict.replaceChildren();
    if (yours !== null && pick !== null) this.verdict.append(make('p', 'outcome', yours === pick ? 'Same call.' : 'You went your own way.'));
    this.verdict.append(make('p', '', this.other && yours !== null && yours !== pick ? this.other : this.then));
    if (this.proof) {
      const proof = make('div', 'proof');
      for (const [name, text] of [['before', 'Green in'], ['after', 'Brown out']]) {
        const figure = make('figure', '');
        figure.append(Object.assign(new Image(), { src: `calls/test-${name}.jpg`, alt: name === 'before' ? 'A pure green test line' : 'The same line after video compression, partly brown' }), make('figcaption', '', text));
        proof.append(figure);
      }
      this.verdict.append(proof);
    }
    this.decided(this);
  }

  scroll() {
    const { top, height } = this.el.getBoundingClientRect(), h = innerHeight;
    this.onScreen = top < h && top + height > 0;
    if (-top / (height - h) > REVEAL) this.reveal();
  }

  tick(dt) {
    if (!this.near || !this.onScreen || !this.pictures) return;
    this.time += dt;
    this.footage.show(Math.floor(this.time * (FPS) / 1000) % this.pictures);
  }
}

export class Calls {
  constructor({ calm, onChange }) {
    this.level = null;                           // of the reader's own version; null while it is the project's
    this.blur = false;
    this.calm = calm;
    this.all = [...document.querySelectorAll('.call')].map((el, i) => new Call(el, CALLS[el.dataset.call], i + 1, () => { this.sum(); onChange(); }));
    this.sum();
  }

  /** What the calls so far add up to. The versions were made one after the other, so the
   *  first call that differs from the project's decides which of them is the reader's. */
  sum() {
    const made = this.all.filter((c) => c.yours !== null), judged = made.filter((c) => c.pick !== null);
    const other = this.all.find((c) => c.level !== undefined && c.yours !== null && c.yours !== c.pick);
    this.level = other ? other.level : null;
    this.blur = this.all.some((c) => c.words && c.yours !== null && c.yours !== c.pick);
    const mine = document.querySelector('.mine');   // gone in a browser that can't show clips
    if (mine) mine.hidden = this.level === null;

    const same = judged.filter((c) => c.yours === c.pick).length;
    const [title, text] = !made.length ? ["The project's calls", 'You let the project choose. This is where its picks led.']
      : other ? ['Now yours', `${judged.length > 1 ? `You agreed on ${same} of ${judged.length}. ` : ''}This is ${mine ? 'the version your calls lead to, beside the real one' : 'the real one'}.`]
      : ['Yours is the real one', judged.length > 1 ? `You agreed on ${same} of ${judged.length}. Your light and the project's are the same.` : 'Your light and the project\'s are the same.'];
    const yours = document.getElementById('yours'), h2 = yours.querySelector('h2');
    if (h2.textContent !== title) { h2.textContent = title; if (h2.dataset.text) h2.dataset.text = title; }
    yours.querySelector('p').textContent = text;

    document.getElementById('tally').replaceChildren(...this.all.map((c) => {
      const li = make('li', '');
      li.setAttribute('aria-label', `${c.ask} ${c.pick === null ? 'Still open.' : `Project: ${c.describe(c.pick)}.`} ${c.yours === null ? '' : `You: ${c.describe(c.yours)}.`}`);
      for (const i of [0, 1]) {
        const half = make('span', `${c.words ? `word-${i} ` : ''}${c.pick === i ? 'picked ' : ''}${c.yours === i ? 'you' : ''}`);
        half.style.backgroundImage = `url(calls/${c.clip}.jpg)`;
        half.style.backgroundPositionY = i || c.words ? '100%' : '0';
        li.append(half);
      }
      return li;
    }));
  }

  scroll() { for (const c of this.all) c.scroll(); }
  tick(dt) { if (!this.calm) for (const c of this.all) c.tick(dt); }
}
