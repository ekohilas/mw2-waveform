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

- JPEG, at most 2400 px on the long side (except the 4K screenshot), usually well under 1 MB.
- Only frames from the clip in `reference/`, never from the rest of the trailer.
- For a new picture use a new file name. GitHub may keep showing the old one under the same name.

From a computer where `gh` is signed in, `gh pr edit 19 --attach 01.jpg` (gh 2.108 has it) uploads a picture as an attachment instead. Claude Code's cloud sessions can't: on 2026-12-30 their GitHub access refused both that command and the upload itself.

## The 4K screenshot, in every pull request

Every pull request's description shows our drawing at the moment and framing of the owner's phone wallpaper: 6.29 s, output frame 377, centred. That includes pull requests that don't change the picture, so that any two can be compared.

```
npm ci                                                     # once
npm run shot -- /tmp/report-pictures/pr19/shot-1           # from the pull request's branch, about 10 s
```

It writes `4k.jpg` (the whole picture, 3840×2160) and `wallpaper.jpg` (the phone's framing at the same size of pixel, 1467×3177). Push both to `report-pictures` as above; they are exempt from the 2400 px limit. If a later commit changes the drawing, take them again into `shot-2` and update the links.

Put this above the report, or above the footer if there is no report:

```
<!-- shot:start -->
## 4K screenshot at 6.29 s

<a href="https://raw.githubusercontent.com/ekohilas/mw2-waveform/report-pictures/pr19/shot-1/4k.jpg"><img src="https://raw.githubusercontent.com/ekohilas/mw2-waveform/report-pictures/pr19/shot-1/4k.jpg" width="900" alt="The whole drawing at 6.29 s in 4K"></a>

<a href="https://raw.githubusercontent.com/ekohilas/mw2-waveform/report-pictures/pr19/shot-1/wallpaper.jpg"><img src="https://raw.githubusercontent.com/ekohilas/mw2-waveform/report-pictures/pr19/shot-1/wallpaper.jpg" width="300" alt="The same drawing, framed as on the phone"></a>

Drawn from commit `abc1234`. Click a picture for full size.
<!-- shot:end -->
```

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
