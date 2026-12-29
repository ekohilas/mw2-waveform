# The pictures of "every choice, before and after"

The story page holds one moment on screen (output frame 405, drawing 202 of 270) and
shows it as the project's real versions drew it. The files are in `web/choices/`.

| file | drawn by |
|---|---|
| `*-jagged` | main before PR 12 (`cb8fef9`), one free point per pixel column |
| `*-smooth` | PR 12 (`332b0fb`), smooth lines |
| `*-sharp` | PR 20 (`ac1eb9a`), sharper lines |
| `*-now` | main (`8669294`), after PRs 19 and 31 to 34 |
| `spike-formula` | PR 21 (`0f06bb1`), closed |
| `arch-greener` | PR 38 (`d316831`), open and not approved |
| `whole-original` | the same picture in `reference/teaser-waveform.mp4` |
| `arch-green`, `arch-squashed` | the compression test of PR 38: the clip's shapes in green only, and those after video compression |
| `whole-blurred` | `whole-now`, blurred: a style that was considered, and never on the site |

Each version was drawn by the player of its own commit: check it out, open
`web/webgl2/`, call `player.setScale(8)` and `player.renderOutputFrame(405)`, and
crop the canvas. The close-ups are cut at 8 times 960x540, `whole-now` at 4 times.
Where each lies in the picture is at the top of `web/choices.js`.

The likeness figures: 0.9825 before PR 12, 0.9624 after it, 0.9828 today
(the likeness test at 960x540, `docs/fine-lines.md`).
