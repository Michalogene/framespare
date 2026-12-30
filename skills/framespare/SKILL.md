---
name: framespare
description: Render and re-render code-generated video (HTML, Remotion, HyperFrames, or a custom renderer) quickly by drawing only the frames that changed. Use after editing a video project, to check which frames an edit touched, or when full renders are slow.
---

# Rendering with FrameSpare

Loop: **edit → plan → render**. Keep the same `--cache-dir` for the life of the project.

1. After an edit, run `framespare plan <target> --json`. It draws nothing.
   - `changedRanges` lists the frames `[from, to)` that look different from the last render. Compare it with what you meant to change. Frames you did not expect mean the edit leaked: a shared style, a shifted timeline, an unseeded random number.
   - `null` means that there is no earlier render.
2. Run `framespare render <target> -o out.mp4 --json`. The result has the same bytes as a full render.
3. Look at the changed frames before you say it is done, for example `ffmpeg -ss <from/fps> -i out.mp4 -frames:v 1 check.png`.

Targets: an HTML file or folder, a HyperFrames folder, `src/index.ts --composition <id>` for Remotion, or `-- <command>` for a process renderer. A HyperFrames project needs `npm install --save-dev @hyperframes/producer`; ask before you add it. For drafts add `--scale 0.5` and `--capture jpeg`; drafts and finals are cached side by side.

## Reading the report

- `uncacheable`: frames that are drawn on every render, and why. Usually fixable in the project:
  - `Math.random()`, `Date.now()`: derive the value from the frame number, or pass `--seed-random` and `--virtual-clock`.
  - WebGL without `preserveDrawingBuffer`: pass `--preserve-webgl`.
  - Animated GIF: use a sprite sheet or an image sequence driven by the frame.
- `mode: "ordered"`: frames depend on earlier frames. It works, but on one worker. `notes` names the element. A common cause is an invalid CSS value, such as a negative blur from an overshooting spring, which keeps the previous frame's value.
- `fallback`: another renderer drew the whole video. There is nothing to fix.

## Making edits cheap

- Give each scene its own clock, starting at zero, so that moving a scene does not change it.
- Things that span the whole film (a progress bar, a drifting background, grain) make every frame after a timing edit different. Prefer to restart them with each scene.

Exit codes: 0 success, 1 failure, 2 wrong usage, 3 `verify` found a difference. Errors with `--json` are `{"error":{"code","message"}}`.
