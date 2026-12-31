## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (`ekohilas/mw2-waveform`). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Reports about a pull request

They go in the pull request's description, in full, pictures included. See `docs/agents/pull-request-reports.md`.

## 4K screenshot in every pull request

Every pull request's description shows the drawing at 6.29 s in 4K, made with `npm run shot -- <folder>`. See "The 4K screenshot" in `docs/agents/pull-request-reports.md`.

## Phone speed

Before calling a change to the story page or the renderer (`web/`) done, if it can affect speed on a phone, measure its preview on a real iPhone. See `docs/phone-tests.md`.
