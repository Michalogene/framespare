# Correctness

The promise: **an incremental render has the same bytes as a render from nothing.** When FrameSpare cannot show that a frame is safe to reuse, it draws the frame again.

One thing no renderer can promise: frames that a project draws with unseeded random numbers or a live clock differ between any two renders, full or not. They are never reused, and the report names them.

This page says how that works, how it is tested, and where it ends.

## A frame is reused because of what it paints, not because of which files changed

Most caches ask "did an input file change?" and need you, or a dependency graph, to say which files feed which scene. One missing entry gives you a stale frame.

FrameSpare always runs your current project. It loads the page, seeks to every frame, and hashes everything the browser is about to paint:

- every visible box, its geometry and its computed style, including pseudo-elements, transforms, filters, masks, clip paths and blend modes
- every line of text, with the position of its glyph runs
- the *contents* of every image, background, mask and font that is used, not their names
- the pixels of canvases, and decoded `<video>` frames
- SVG geometry and the elements it refers to

That hash is the frame's fingerprint. Code, props, data files, CSS, fonts and randomness need no tracking of their own: if they change what is painted, the fingerprint changes. If a refactor paints the same thing, it does not.

Transitions and overlaps need no special case either. During a crossfade both scenes are on the page, so editing one of them changes the fingerprints of the crossfade.

## Equal inputs must give equal pixels, and in Chrome they do not

A fingerprint is worth nothing if the same inputs can be drawn in two ways. In Chrome they can. When an element has been animated and comes to rest, its text keeps a subpixel offset from the animation. Layers with `will-change: transform` keep the scale they were first rasterised at. The same settled frame came out in three versions in our tests, depending on which frames the browser had drawn before it, and no computed style differed.

So before every capture, FrameSpare makes Chrome rebuild all layout objects of the page, which clears that memory. It costs a few milliseconds and leaves animations, transitions, focus and scroll positions alone. A frame then has the same pixels whichever worker draws it, and however it got there.

This also means that a FrameSpare render can differ from the output of other parallel renderers in the antialiasing of such text, because theirs depends on how frames were divided between workers.

## What else is in a cache key

A segment's key covers the fingerprints of all its frames plus everything outside the page that can change pixels or bytes: the browser build and its flags, the machine, the installed system fonts, FrameSpare's own page runtime, size, scale and frame rate, all encoder settings, and the FFmpeg build. Remotion and HyperFrames add their versions.

Caches are therefore not shared between different machines. That is deliberate: text rasterisation differs between them.

## The fallback ladder

| What FrameSpare sees | What it does |
| --- | --- |
| Frames are the same however they are reached | `pure` mode: parallel workers, full reuse |
| A frame depends on the frames before it (accumulating canvas, physics stepped once per call) | `ordered` mode: one worker plays the video in order. Unchanged segments are still reused, because the history is part of what was painted |
| Something it cannot observe is visible in a frame | That frame's segment is drawn on every render and never stored. The report names the reason |
| Frames differ between two visits because of `Math.random()` or a live clock | They are drawn on every render, in parallel, and never stored. FrameSpare tells this from history by analysing the page once more with randomness and clocks tied to the frame number. `--seed-random` and `--virtual-clock` do the same for good, and make such frames reusable |
| A frame comes out different when it is captured than when it was analysed, for any other reason | The segment is used for this video, not stored, and reported |
| A project whose pixels are made outside the page (HyperFrames with embedded video or shader transitions) | The whole render is handed to HyperFrames |
| An input file changes while a render is running | The result is discarded with an error |

History is detected in three ways: every worker replays the first frame of its neighbour's range, every worker jumps backwards through its own range, and every captured frame is fingerprinted a second time at the moment of capture and compared with the plan.

### Never reused while visible

Animated GIF, APNG and WebP images, `<iframe>`, `<object>` and `<embed>`, playing videos, cross-origin canvases and videos, WebGPU canvases, canvases drawn from a worker, WebGL canvases without `preserveDrawingBuffer` (pass `--preserve-webgl` to turn it on), CSS `paint()`, `element()` and `random()`, view transitions, custom highlights, text selections and blinking carets.

## Between the frames and the file

- Segments are closed groups of pictures. No frame refers to a frame outside its segment, so replacing one segment cannot disturb another.
- Every cached file is checked against its SHA-256 each time it is read. A damaged entry is drawn again.
- After joining, every packet's timestamp is checked against the frame grid, and the frame count against the project.
- The output appears under its final name only once all of that has passed.
- Sound is mixed separately, and has its own key made from the contents of the audio files, their placement and volume.

## How it is tested

`npm test` runs, among others:

- **An oracle** (`test/oracle.test.ts`): 60 kinds of visible change to a page that uses most of CSS, each compared with real screenshots. If the pixels changed, the fingerprint must change. 10 kinds of invisible change must cost nothing.
- **Edits** (`test/edits.test.ts`): text, colour, timing, inserted and deleted time, swapped scenes, replaced image contents, shared styles. Each result must have the same bytes as a render from nothing.
- **Raster history** (`test/safety.test.ts`): one frame, reached in four ways, must have one set of pixels.
- **Fuzzing** (`test/fuzz.test.ts`): a random series of edits, each compared the same way. Set `FRAMESPARE_SEED` and `FRAMESPARE_EDITS` for longer runs.
- **Safety** (`test/safety.test.ts`): every step of the ladder above, damaged cache entries, inputs that change during a render, failing pages, pages that wait for an animation frame.
- **Integrations** (`test/integrations.test.ts`): the Remotion and HyperFrames examples, edited and compared with clean renders.

You can run the same check on your own project:

```
framespare verify <target> -o out.mp4
```

It renders incrementally, renders again from nothing, and compares every decoded frame and the file bytes. Exit code 3 means that they differ. Please report that as a bug.

## Known limits

- **Computed styles are read as text.** Browsers print them with about six significant digits. A change smaller than that would go unnoticed; it is also far below one pixel step.
- **Closed shadow roots written in HTML** (`<template shadowrootmode="closed">`) cannot be seen. Closed roots made with `attachShadow()` can.
- **A source that lies.** Process renderers and custom `FrameSource`s compute their own fingerprints. FrameSpare checks that a captured frame repeats the fingerprint it announced, but it cannot know what a foreign renderer forgot to include.
- **Chrome's own determinism.** FrameSpare uses software rasterisation, sRGB and no LCD text, so equal inputs give equal pixels. It does not support GPU rasterisation.
