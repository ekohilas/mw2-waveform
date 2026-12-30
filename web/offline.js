// Saves the site for offline and keeps that copy up to date, through sw.js. See docs/offline.md.
//
// Nothing here may disturb a page that is being shown: it starts once the page has all its own
// downloads, never reloads by itself, and only speaks in the last lines of the page.

import { items, percent, changes } from './loading.js';

const CHECK_EVERY = 60 * 60 * 1000, AT_MOST_EVERY = 10 * 60 * 1000;

const line = document.getElementById('offline');
function say(text, action, run) {
  if (!line) return;
  line.hidden = false;
  line.textContent = text;
  if (!action) return;
  const button = document.createElement('button');
  button.textContent = action;
  button.onclick = run;
  line.append(' ', button);
}

const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
// An iPhone keeps the copies of Safari and of the Home Screen apart.
const SAVED = 'Saved on this device: it also opens without a connection.'
  + (navigator.standalone === false ? ' For the same from your Home Screen, add it there and open it once while online.' : '');

async function start() {
  const registration = await navigator.serviceWorker.register(new URL('sw.js', import.meta.url), { updateViaCache: 'none' });
  // Asks the browser not to clear the copy when space runs short. In a tab, some browsers would show a question.
  if (installed) navigator.storage?.persist?.().catch(() => {});

  const tell = () => {
    if (registration.waiting && registration.active) {
      say('A new version is ready. It shows the next time you close and open this page.', 'Show it now', () => {
        const next = registration.waiting;
        if (!next) { location.reload(); return; }        // another tab was first
        next.addEventListener('statechange', () => { if (next.state === 'activated') location.reload(); });
        next.postMessage('use this version');
      });
    } else if (registration.active) say(SAVED);
    else if (registration.installing || registration.waiting) say('Saving this page for offline…');
    else say('This page could not be saved for offline. It tries again the next time you open it.');
  };
  const follow = () => registration.installing?.addEventListener('statechange', tell);
  registration.addEventListener('updatefound', () => { follow(); tell(); });
  follow();
  tell();

  // Opening the page also checks. This is for one that stays open.
  let last = Date.now();
  const check = () => {
    if (document.hidden || !navigator.onLine || Date.now() - last < AT_MOST_EVERY) return;
    last = Date.now();
    registration.update().catch(() => {});       // no connection after all
  };
  document.addEventListener('visibilitychange', check);
  addEventListener('online', check);
  setInterval(check, CHECK_EVERY);
}

function whenLoaded() {
  if (!items.length || percent() < 100) return;
  changes.removeEventListener('change', whenLoaded);
  start().catch((e) => console.info('not saved for offline:', e.message));
}
if ('serviceWorker' in navigator) {
  changes.addEventListener('change', whenLoaded);
  whenLoaded();
}
