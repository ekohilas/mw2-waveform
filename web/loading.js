// What the story page downloads, and how far along it is.

/** Each { name, loaded, total, state }: bytes, total null while unknown; state 'waiting', 'loading', 'done' or 'failed'. */
export const items = [];
/** Sends 'change' whenever an item is added or updated. */
export const changes = new EventTarget();

/** Add a download. Add it before it starts, or the percentage will drop when it does. */
export function addItem(name, total = null) {
  const item = { name, loaded: 0, total, state: 'waiting' };
  items.push(item);
  changes.dispatchEvent(new Event('change'));
  return item;
}

export function updateItem(item, update) {
  if (Object.keys(update).every((k) => item[k] === update[k])) return;
  Object.assign(item, update);
  changes.dispatchEvent(new Event('change'));
}

/** Take away a download that turns out not to be needed. */
export function removeItem(item) {
  if (items.includes(item)) items.splice(items.indexOf(item), 1);
  changes.dispatchEvent(new Event('change'));
}

/** Whole percent of all bytes that have arrived. 100 only once every item is done. */
export function percent() {
  if (items.every((i) => i.state === 'done')) return 100;
  const known = items.filter((i) => i.total);
  const sum = (key) => known.reduce((s, i) => s + i[key], 0);
  return known.length ? Math.min(99, Math.floor(100 * sum('loaded') / sum('total'))) : 0;
}

/** How much of an item has arrived, in words. */
export function amount({ loaded, total, state }) {
  if (state === 'waiting') return 'Waiting';
  if (state === 'failed') return "Didn't load";
  const size = total || loaded;
  if (!size) return state === 'done' ? 'Loaded' : 'Loading';
  const [unit, digits, name] = size < 1e6 ? [1e3, 0, 'KB'] : [1e6, 1, 'MB'];
  const all = `${(size / unit).toFixed(digits)} ${name}`;
  // Rounded down, so that it only says everything has arrived once it has.
  return state === 'done' || !total ? all : `${(Math.floor(loaded / unit * 10 ** digits) / 10 ** digits).toFixed(digits)} of ${all}`;
}
