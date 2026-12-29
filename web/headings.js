// How the headings and big numbers arrive. Headings are typed out, like the text
// that opens a mission in the game. Numbers appear in solid white, like the date in
// the trailer; that part is CSS. A module of its own, so that the opening heading
// doesn't wait for the renderer.
const LETTER = 30;                               // ms per letter, as in the game's script: SetPulseFX( 30, ... )
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const GLYPHS = 'ABCDEFGHJKLNPRSTUVXYZ0123456789';
/** Something other than the letter, for the one being typed. */
const glyph = (letter) => (/i/i.test(letter) ? '1' : GLYPHS[Math.floor(Math.random() * GLYPHS.length)]);

/** Type a heading. Its letters are wrapped one by one while that lasts; afterwards the plain text is back. */
function type(el) {
  const text = el.dataset.text, line = document.createElement('span');
  line.ariaHidden = 'true';
  for (const part of text.split(/( )/)) {
    if (part === ' ') { line.append(part); continue; }
    for (const letter of part) line.append(Object.assign(document.createElement('b'), { textContent: letter }));
  }
  const letters = [...line.children];
  el.ariaLabel = text;                           // screen readers get the whole heading at once
  el.replaceChildren(line);
  el.classList.add('typing');
  let start = 0, typed = 0;
  const tick = (now) => {
    start ||= now;
    const n = Math.min(letters.length, Math.floor((now - start) / LETTER));
    letters[typed]?.removeAttribute('data-glyph');
    for (; typed < n; typed++) letters[typed].className = 'typed';
    if (n < letters.length) {
      letters[n].dataset.glyph = glyph(letters[n].textContent);
      requestAnimationFrame(tick);
      return;
    }
    el.textContent = text;
    el.ariaLabel = null;
    el.classList.replace('typing', 'cooling');
  };
  requestAnimationFrame(tick);
}

/** Bring in a heading or number, now. */
export function arrive(el, hidden = true) {
  el.classList.remove('waiting');
  el.classList.add('arrive');
  if (hidden && !el.matches('.figure')) type(el);
}

// Below the opening screen, each stays hidden until it is on screen.
const arrivals = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting, boundingClientRect } of entries) {
    const passed = boundingClientRect.bottom < 0;   // scrolled past, or the page opened further down
    if (!isIntersecting && !passed) continue;
    arrivals.unobserve(target);
    // The opening heading is hidden by CSS, for 2 s at most. If it is out already, it stays.
    if (!passed) { arrive(target, target.tagName !== 'H1' || getComputedStyle(target).opacity === '0'); continue; }
    target.classList.remove('waiting');
    target.classList.add('passed');
  }
}, { rootMargin: '0px 0px -6% 0px' });
for (const el of document.querySelectorAll('h1, h2, .figure')) {
  el.dataset.text = el.textContent;
  if (calm) continue;
  if (el.tagName !== 'H1') el.classList.add('waiting');
  if (!el.closest('.cap')) arrivals.observe(el);   // the page itself shows the captions
}
