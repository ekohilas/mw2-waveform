# Speed tests

`tests/speed/` fails when a change makes the WebGL2 player's animation slower.
It runs on every pull request (`.github/workflows/speed.yaml`), and locally:

```
npm ci && npx playwright install chromium   # once; needs Node 22
npm run test:speed                          # everything, about 1.5 min
npm run test:speed:update                   # save the current work counts as the budget
npm run test:speed:fastest                  # record the committed player as the fastest so far
node tests/speed/compare.mjs [BASE]         # only the timing, against any commit
```

Milliseconds on a CI runner without a GPU say little about a viewer's machine,
and they change from run to run. So no test has a limit in milliseconds.

| test | fails when | catches |
|---|---|---|
| work per frame (`work.test.mjs`) | any count differs from `budgets.json`, by however little | more draws, points, pixels, blur reads, uploads or texture memory |
| second play (`work.test.mjs`) | textures, buffers or shaders are created on it | leaks and mid-playback stutter |
| playback (`work.test.mjs`) | the clock drifts, a held frame is drawn twice, or a paused player draws | wasted renders |
| timing (`time.test.mjs`) | a frame, or its JavaScript alone, takes over 1.02× the time of the base version or of the fastest version so far, or a gain isn't recorded; JavaScript can be traded for faster frames, see below | heavier shaders and slower JavaScript, which the counts can't see |

**Work** is counted by wrapping the WebGL2 context and dropping the draws, over
all 270 content frames at 960×540, 1080p and 4K. The counts don't depend on the
machine.

**Timing** runs the base version and this checkout in one browser, taking turns,
and compares the median ratio. The base is where the branch left `origin/main`,
or `SPEED_BASE`; in CI it is the pull request's target. A case just over its
limit is measured again with three times the rounds before it fails.

## The ratchet

Gains are kept, and small losses can't add up:

- **Counts:** a drop fails too, until `npm run test:speed:update` is run and
  `budgets.json` committed. If a change needs more work and is worth it, the
  same command accepts that, and the cost shows in the diff.
- **Timing:** `fastest.json` names the fastest version so far of each timed
  case, as a commit. The player is timed against it as well as against the base,
  so however many small slowdowns there are, their total stays within about 2 %.
  When a case beats its fastest version by over 2 %, the test fails until the
  gain is recorded: commit `web/`, run `npm run test:speed:fastest`, and commit
  `fastest.json`.

**Trades:** JavaScript may get over 2 % slower when the same change makes frames
over 2 % faster than the base, averaged over the three resolutions. The test
then asks for the new JavaScript time to be recorded, with the same command as a
gain. A ceiling holds however good the trade is: JavaScript may never take over
1.4× the time it took in commit b13a4e8 (`CEILING` in `ratchet.mjs`), about 4 ms
a frame where that version takes 2.9 ms. It is a ratio because milliseconds
depend on the machine: that same player took between 2.2 and 4.0 ms on the 16
runners below. The ceiling matters because software rendering makes drawing
look more expensive, compared with JavaScript, than it is on a real GPU.

The fastest versions come from the base's `fastest.json`, so a pull request can't
loosen its own check. To accept any other slowdown for good, record it by name, such as
`npm run test:speed:fastest -- "frame 4K"`, and merge with the check red. The
next pull request then compares with the new version.

The second comparison is skipped when `web/` is unchanged, and when the fastest
version is the same player as the base. So is the one with the ceiling.

## Why 2 %

Measured on 2026-12-24 on 16 GitHub runners (five CPU models), with the player
timed against itself, and against itself plus a wait of 3 % or 5 % of each
frame's time. The numbers are how often one measurement came out over 2 %:

| case | no change | 3 % slower | 5 % slower | largest result with no change |
|---|---|---|---|---|
| 960×540 | 0 of 32 | 16 of 16 | 16 of 16 | +1.6 % |
| 1080p | 0 of 32 | 15 of 16 | 16 of 16 | +1.7 % |
| 4K | 0 of 32 | 15 of 16 | 16 of 16 | +1.7 % |
| JavaScript | 0 of 32 | 12 of 16 | 16 of 16 | +1.1 % |

At a limit of 1 %, 7 of the 128 measurements with no change would have been
over it. After this, the rounds for 4K went from 5 to 8 and for JavaScript from
30 to 60, to catch more of the 3 % cases. The work counts were identical on all
16 runners, so they have no tolerance. The script is `tests/speed/noise.mjs` in
commit 39b451b.

## Limits

- Everything runs on SwiftShader (software rendering). A shader that is only
  slow on a real GPU can pass.
- When the base is already almost 2 % behind the fastest version, noise can push
  a harmless change to the player over the limit.
- `work.mjs` reads the uniforms `uTarget` and `uR` and the rectangle buffer. If
  the renderer stops using them, the test fails and `work.mjs` needs updating.
- Loading time is not tested.
