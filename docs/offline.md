# Offline

The story page can be added to a Home Screen, and the whole site, with the
player, opens without a connection.

| file | |
|---|---|
| `web/app.webmanifest`, `web/icons/` | name and icon of the app (`npm run icons`) |
| `web/sw.js` | the service worker: keeps the files and answers for the network |
| `web/offline.js` | starts it from the page, and writes the last line of the page |
| `tools/web/make_offline.mjs` | lists the files of a built site, with their hashes, in its `sw.js` |

## How it stays out of the way

- **Saving starts last**, once the page has the traces and the clip.
- **An update waits.** It downloads next to the version in use, one file at a
  time, and only the files that changed. It takes over once every page of the
  old version is closed. The only thing that changes on an open page is its last
  line, which offers to show the new version now.
- **A version is whole or not there.** Each file is checked against its hash, so
  half a deployment or an interrupted download never shows. The next check goes
  on where the last one stopped.

The site is checked for updates whenever a page opens. A page that stays open
also checks every hour, and when it comes back into view or online, at most
every 10 minutes.

So after a deployment, the first visit still shows the old version. Close the
page and open it again, or use the line at its end.

## On an iPhone

Safari and an app on the Home Screen don't share what they have saved. After
adding the app, open it once with a connection and stay until the last line of
the page says that it is saved.

## Good to know

- Everything in the built site is kept, so a new file needs no change here.
  A new page needs `<script type="module" src="offline.js">` only if visitors can
  arrive there first, and it has to report its downloads through `loading.js`.
- **Never remove `sw.js` from the site.** Without it, browsers that have the site
  saved would show the old version for good. To end offline support, publish an
  `sw.js` that deletes its caches and unregisters itself.
- Served straight from `web/`, nothing is saved: the list of files is empty.
- Google Fonts are saved too, but a version doesn't fail without them.

`npm run test:offline` checks all this on a built copy, in Chromium.
