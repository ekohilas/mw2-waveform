# Reports about a pull request

A report about a pull request (better and worse, before and after, a comparison of options) goes in that pull request's description, in full and with its pictures. Don't make a separate page or document for it.

This repository is public, so the report is too. Look at every picture before it goes up, and don't quote private messages or link private pages.

## Where the pictures go

On the `report-pictures` branch, in a folder named after the pull request: `pr19/01.jpg`. The repository's owner approved pushing to this branch from any session. It shares no history with `main`; never merge it, rewrite it, or delete anything from it, because descriptions link to its files.

```
git clone --depth 1 --branch report-pictures "$(git remote get-url origin)" /tmp/report-pictures
mkdir -p /tmp/report-pictures/pr19 && cp 01.jpg 02.jpg /tmp/report-pictures/pr19/
cd /tmp/report-pictures && git add pr19 && git commit -m "Pictures for the report on #19"
git pull --rebase && git push origin report-pictures
```

- JPEG, at most 2400 px on the long side, usually well under 1 MB.
- Only frames from the clip in `reference/`, never from the rest of the trailer.
- For a new picture use a new file name. GitHub may keep showing the old one under the same name.

From a computer where `gh` is signed in, `gh pr edit 19 --attach 01.jpg` (gh 2.108 has it) uploads a picture as an attachment instead. Claude Code's cloud sessions can't: on 2026-12-30 their GitHub access refused both that command and the upload itself.

## In the description

Put the report at the end, above the footer:

```
<!-- report:start -->
## Full report: better and worse

<details open>
<summary>Show or hide the report (2 pictures)</summary>

…

<img src="https://raw.githubusercontent.com/ekohilas/mw2-waveform/report-pictures/pr19/01.jpg" width="900" alt="What the picture shows">

</details>
<!-- report:end -->
```

Read the description again right before you change it, and keep what others added, the report block included. A description holds at most 65,536 characters. Afterwards, check that every picture's address answers with an image.
