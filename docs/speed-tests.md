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
| work per frame (`work.test.mjs`) | any count is over 1 % above `budgets.json` | more draws, points, pixels, blur reads, uploads or texture memory |
| second play (`work.test.mjs`) | textures, buffers or shaders are created on it | leaks and mid-playback stutter |
| playback (`work.test.mjs`) | the clock drifts, a held frame is drawn twice, or a paused player draws | wasted renders |
| timing (`time.test.mjs`) | a frame takes over 1.1× the base version's time, or the JavaScript over 1.2× | heavier shaders and slower JavaScript, which the counts can't see |

**Work** is counted by wrapping the WebGL2 context and dropping the draws, over
all 270 content frames at 960×540, 1080p and 4K. The counts don't depend on the
machine. If a change needs more work and is worth it, run
`npm run test:speed:update` and commit `budgets.json`, so the cost shows in the
diff. Do the same after an optimisation, to lock it in.

**Timing** runs the base version and this checkout in one browser, taking turns,
and compares the median ratio. The base is where the branch left `origin/main`,
or `SPEED_BASE`; in CI it is the pull request's target. A case just over its
limit is measured again with three times the rounds before it fails.

## Limits

- Everything runs on SwiftShader (software rendering). A shader that is only
  slow on a real GPU can pass.
- Timing compares with the base only, so several changes of a few percent each
  can add up unseen, unless they also raise a count.
- `work.mjs` reads the uniforms `uTarget` and `uR` and the rectangle buffer. If
  the renderer stops using them, the test fails and `work.mjs` needs updating.
- Loading time is not tested.
