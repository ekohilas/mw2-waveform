// Two more ways for a heading or number to arrive, both from the game. The
// page's own way, "flash", is CSS. The letters are wrapped one by one only
// while they move; afterwards the plain text is back.

/** The same "random" number for the same seed. */
const rnd = (n) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };
const GLYPHS = 'ABCDEFGHJKLNPRSTUVXYZ0123456789';
const glyph = (n, number, thin) => (thin ? 'I1' : number ? '0123456789' : GLYPHS)[Math.floor(rnd(n) * (thin ? 2 : number ? 10 : GLYPHS.length))];
const ramp = (t, a, b) => Math.min(1, Math.max(0, (t - a) / (b - a)));

/** Wrap each letter, and note where it sits. */
function split(el) {
  const text = el.dataset.text, number = el.classList.contains('figure');
  const sr = document.createElement('span'), shown = document.createElement('span'), over = document.createElement('div');
  sr.className = 'sr'; sr.textContent = text;
  shown.ariaHidden = over.ariaHidden = 'true';
  over.className = 'over';
  for (const c of text) {
    if (c === ' ') { shown.append(' '); continue; }
    const b = document.createElement('b');
    b.textContent = c;
    shown.append(b);
  }
  el.replaceChildren(sr, shown, over);
  el.classList.add('split');
  const box = el.getBoundingClientRect(), style = getComputedStyle(el), lh = parseFloat(style.lineHeight), em = parseFloat(style.fontSize);
  const letters = [...shown.querySelectorAll('b')].map((b) => {
    const r = b.getBoundingClientRect(), pad = number ? .1 * em : 0;
    return { b, c: b.textContent, x: r.left - box.left + r.width / 2, y: r.top - box.top + (r.height - pad - lh) / 2, thin: r.width < .7 * em };
  });
  if (number) for (const l of letters) l.b.style.backgroundPositionX = `${-l.b.offsetLeft}px`;
  return { el, number, over, letters };
}
/** A stand-in glyph, centred where a letter goes. */
function standIn(over, l, cls) {
  const i = document.createElement('i');
  i.className = cls;
  if (l) { i.style.left = `${l.x}px`; i.style.top = `${l.y}px`; }
  over.append(i);
  return i;
}

const WAYS = {
  /** The text that opens each mission: a letter every 30 ms, as in the game's SetPulseFX( 30, ... ). */
  typed({ el, number, over, letters }) {
    const each = number ? 100 : 30, last = letters.length * each, head = standIn(over, null, 'hot');
    let done = 0;
    for (const { b } of letters) b.style.opacity = 0;
    return { end: last + 700, frame(t) {
      const n = Math.min(letters.length, Math.floor(t / each)), cool = ramp(t, last, last + 700), l = letters[n];
      for (; done < n; done++) letters[done].b.style.opacity = 1;
      el.style.setProperty('--streak', cool);
      if (!number) el.style.color = `rgb(${204 + 51 * cool} 255 ${204 + 51 * cool})`;
      head.style.opacity = l ? 1 : 0;
      if (l) { head.textContent = /\w/.test(l.c) ? glyph(Math.floor(t / 30) + n * 7, number, l.thin) : l.c; head.style.left = `${l.x}px`; head.style.top = `${l.y}px`; }
    } };
  },
  /** Mission text breaks up as it leaves, over 700 ms. This is that, backwards. */
  decode({ el, number, over, letters }) {
    const all = letters.map((l, i) => { l.b.style.opacity = 0; return { ...l, i: standIn(over, l, 'dim'), on: 200 * rnd(i * 9.1), lock: 160 + 540 * rnd(i * 3.7 + letters.length), step: -1 }; });
    return { end: 1300, frame(t) {
      el.style.setProperty('--streak', ramp(t, 500, 1300));
      const step = Math.floor(t / 55);
      all.forEach((l, k) => {
        if (l.locked) return;
        if (t >= l.lock) { l.locked = true; l.b.style.opacity = 1; l.i.remove(); return; }
        if (step === l.step) return;
        l.step = step;
        l.i.style.opacity = t < l.on ? 0 : .35 + .55 * rnd(step + k * 17);
        l.i.textContent = /\w/.test(l.c) ? glyph(step + k * 31, number, l.thin) : l.c;
      });
    } };
  },
};
export const known = (way) => way in WAYS;

export function enter(el, way) {
  const run = WAYS[way](split(el));
  let t = 0, before = 0;
  const tick = (now) => {
    if (before) t += Math.min(50, now - before);
    before = now;
    if (t < run.end) { run.frame(t); requestAnimationFrame(tick); return; }
    el.textContent = el.dataset.text;
    el.classList.remove('split');
    el.style.color = '';
    el.style.removeProperty('--streak');
  };
  run.frame(0);
  requestAnimationFrame(tick);
}
