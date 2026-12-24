# Speed tests

`tests/speed/` fails when a change makes the WebGL2 player's animation slower.
It runs on every pull request (`.github/workflows/speed.yaml`), and locally:

```
npm ci && npx playwright install chromium   # once; needs Node 22
npm run test:speed                          # everything, about 1.5 min
npm run test:speed:update                   # accept the current work as the new budget
node tests/speed/compare.mjs [BASE]         # only the timing, against any commit
```

Milliseconds on a CI runner without a GPU say little about a viewer's machine,
and they change from run to run. So no test has a limit in milliseconds.

| test | fails when | catches |
|---|---|---|
| work per frame (`work.test.mjs`) | any count is above `budgets.json`, by however little | more draws, points, pixels, blur reads, uploads or texture memory |
| second play (`work.test.mjs`) | textures, buffers or shaders are created on it | leaks and mid-playback stutter |
| playback (`work.test.mjs`) | the clock drifts, a held frame is drawn twice, or a paused player draws | wasted renders |
| timing (`time.test.mjs`) | a frame, or its JavaScript alone, takes over 1.02× the base version's time | heavier shaders and slower JavaScript, which the counts can't see |

**Work** is counted by wrapping the WebGL2 context and dropping the draws, over
all 270 content frames at 960×540, 1080p and 4K. The counts don't depend on the
machine. If a change needs more work and is worth it, run
`npm run test:speed:update` and commit `budgets.json`, so the cost shows in the
diff. Do the same after an optimisation, to lock it in.

**Timing** runs the base version and this checkout in one browser, taking turns,
and compares the median ratio. The base is where the branch left `origin/main`,
or `SPEED_BASE`; in CI it is the pull request's target. A case just over its
limit is measured again with three times the rounds before it fails.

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
- Timing compares with the base only, so several changes of up to 2 % each
  can add up unseen, unless they also raise a count.
- `work.mjs` reads the uniforms `uTarget` and `uR` and the rectangle buffer. If
  the renderer stops using them, the test fails and `work.mjs` needs updating.
- Loading time is not tested.
