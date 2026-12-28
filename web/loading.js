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
  Object.assign(item, update);
  changes.dispatchEvent(new Event('change'));
}

/** Whole percent of all bytes that have arrived. 100 only once every item is done. */
export function percent() {
  if (items.every((i) => i.state === 'done')) return 100;
  const known = items.filter((i) => i.total);
  const sum = (key) => known.reduce((s, i) => s + i[key], 0);
  return known.length ? Math.min(99, Math.floor(100 * sum('loaded') / sum('total'))) : 0;
}
