// The wallpaper at the end of the story: one drawing at the exact size of a screen, saved as a picture.
//
// Nothing is stored in these sizes. The browser draws the one that is asked for, from the same lines as the dive.
import { decodeFrame } from './webgl2/pack.js';
import { Lens } from './lens.js';

export const DRAWING = 377;                      // content frame: 6.29 s into the clip
const W = 960, H = 540;                          // the picture's own size
const UPRIGHT = 0.68;                            // the share of an upright screen's height that the picture takes; black above and below, for the clock and the icons
const MOST = 5120;                               // px on the long side

/** What each type is drawn at when it isn't the visitor's own screen. Large ones: devices scale a wallpaper down, not up. */
const TYPES = { phone: ['Phone', 1320, 2868], tablet: ['Tablet', 2064, 2752], computer: ['Computer', 3840, 2160], ultrawide: ['Ultrawide', 5120, 2160] };

/** The type of the visitor's device, and the size of its screen in px. */
export function thisDevice(view = window) {
  const { screen, navigator, devicePixelRatio: ratio } = view, coarse = view.matchMedia('(pointer: coarse)').matches;
  const [short, long] = [screen.width, screen.height].sort((a, b) => a - b);
  const iPad = /Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1;     // it says that it is a Mac
  if (coarse || iPad) {
    const size = [short, long].map((v) => Math.round(v * ratio));
    return { type: short < 600 ? 'phone' : 'tablet', width: size[0], height: size[1] };
  }
  // On a computer the ratio also changes with the page's zoom, so only the shape is certain: at least 4K, then.
  const wide = screen.width / screen.height, width = Math.min(MOST, Math.max(3840, Math.round(screen.width * ratio)));
  if (wide < 1) return { type: 'computer', width: 2160, height: Math.round(2160 / wide) };
  return { type: wide > 2 ? 'ultrawide' : 'computer', width: wide > 2 ? MOST : width, height: Math.round((wide > 2 ? MOST : width) / wide) };
}

/** All types to choose from, the visitor's own first. */
export function choices(own = thisDevice()) {
  const rest = Object.entries(TYPES).filter(([type]) => type !== own.type).map(([type, [name, width, height]]) => ({ type, name, width, height }));
  return [{ ...own, name: `This ${own.type === 'ultrawide' ? 'screen' : own.type}` }, ...rest];
}

/** Screen px per px of the picture: an upright screen shows its middle, any other is filled. */
export const zoom = ({ width, height }) => (height > width ? UPRIGHT * height / H : Math.max(width / W, height / H));

/** Draw the wallpaper, as a PNG: that keeps every pixel as it was drawn. */
export async function draw(pack, { width, height }) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const lens = new Lens(canvas), { gl } = lens;
  try {
    lens.add('now', decodeFrame(pack, DRAWING));
    lens.draw({ x: W / 2, y: H / 2, k: zoom({ width, height }), at: [width / 2, height / 2] }, [{ version: 'now' }]);
    if (gl.isContextLost() || gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) throw new Error(`no room to draw ${width}x${height}`);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error(`no picture of ${width}x${height}`);
    return blob;
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext();      // phones have little room for a second one
    canvas.width = canvas.height = 0;
  }
}

/** Show the choice in `box`, once `pack` has the drawing. */
export function offer(box, pack) {
  if (!pack.has(DRAWING)) return;
  const list = box.querySelector('fieldset'), shape = box.querySelector('.shape'), button = box.querySelector('button'), note = box.querySelector('[role=status]');
  // On an iPhone or iPad a download ends up in Files. The share sheet can save to Photos, where wallpapers come from.
  const apple = /iP(hone|ad|od)|Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1;
  const all = choices(), files = new Map();
  let chosen = all[0], busy = false;

  function choose(option) {
    chosen = option;
    const { width, height } = option;
    shape.style.setProperty('--shape', width / height);
    shape.style.setProperty('--share', `${100 * H * zoom(option) / height}%`);
    button.textContent = `Download ${width} × ${height}`;
    note.textContent = '';
  }
  for (const option of all) {
    const label = document.createElement('label'), radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'wallpaper', value: option.type, checked: option === chosen });
    radio.onchange = () => choose(option);
    label.append(radio, option.name);
    list.append(label);
  }

  async function save(option) {
    let file = files.get(option);
    if (!file) {
      note.textContent = 'Drawing it…';
      await new Promise((resolve) => setTimeout(resolve, 50));   // lets the words show first
      file = new File([await draw(pack, option)], `mw2-waveform-${option.width}x${option.height}.png`, { type: 'image/png' });
      files.clear();                             // only the last one: they are large
      files.set(option, file);
    }
    if (apple && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); note.textContent = ''; } catch (e) {
        // Drawing took so long that the tap no longer counts.
        note.textContent = e.name === 'NotAllowedError' ? 'It’s ready. Tap once more to save it.' : '';
        if (!['NotAllowedError', 'AbortError'].includes(e.name)) throw e;
      }
      return;
    }
    const url = URL.createObjectURL(file);
    Object.assign(document.createElement('a'), { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    note.textContent = 'Saved to your downloads.';
  }
  button.onclick = async () => {
    if (busy) return;
    busy = true;
    try { await save(chosen); } catch (e) {
      console.error(e);
      note.textContent = 'This device couldn’t draw it. Try another size.';
    }
    busy = false;
  };
  if (apple) box.querySelector('.how').hidden = false;
  choose(chosen);
  box.hidden = false;
}
