# Architecture

## What others do, and what was missing

Before writing any code we read the source of the tools people use to make video with code (December 2026).

| Tool | Reuse inside one render | Reuse between two renders after an edit |
| --- | --- | --- |
| [Remotion](https://github.com/remotion-dev/remotion) | Splits a render into chunks for distributed rendering | None. You can render a frame range by hand |
| [HyperFrames](https://github.com/heygen-com/hyperframes) | Skips frames it predicts to be static, and caches extracted video | Its segment manifest resumes an interrupted render of the *same* plan. An edit changes the plan |
| [Cinetic Studio](https://github.com/Leonxlnx/cinetic) | None | Fixed 240-frame parts. You list the input files of each part yourself |
| [video-assembly-kit](https://github.com/edusouzamarques/video-assembly-kit) | None | Caches whole clips by content, then encodes the finished video again on every run |
| [Manim](https://github.com/ManimCommunity/manim) | None | Hashes each `play()` call. The unit is the call, for Manim scenes only |

All of these decide at the level of the *source*: a file, a scene, a call. That leaves two bad options. Either a person declares the dependencies, and one day forgets one, or the unit is so coarse that a small edit redraws a lot.

FrameSpare decides at the level of the *paint*. Running a project's code and layout for a frame is cheap. Rasterising, reading back, compressing and encoding it is what takes the time, above all at 4K. So FrameSpare always does the cheap part, for every frame, and uses it to prove which of the expensive parts can be skipped.

## The pipeline

```
project ──► analyse ──► segment ──► look up ──► draw + encode ──► join ──► check
            every       cut by      by key      missing only     copy      every
            frame       content                                  packets   timestamp
```

**Analyse** (`src/page/runtime.js`). The page is loaded in several headless browsers. Each one seeks through its share of the frames and hashes the inputs of the paint step. Computed styles are the expensive part, so they are memoised: as long as the stylesheets, the element tree and the attributes that selectors mention have not changed, an element needs a new read only if something it or an ancestor carries has changed. Values that depend on layout are always read again. A test compares the memoised result with the plain one.

**Segment** (`src/segment.ts`). With a cut every 30 frames, inserting one frame would move every later cut, and nothing after the edit could be reused. FrameSpare cuts where the *content* says so: a cut is made between two frames if the hash of their fingerprints falls below a threshold. This is content-defined chunking, known from backup tools. After an insertion the cuts line up again within a segment or two.

**Look up** (`src/cache.ts`). A segment's key is a hash of its frames' fingerprints and of everything else that can change its bytes. The cache is a folder of files. Identical stretches of a video share one entry.

**Draw and encode** (`src/engine.ts`, `src/encode.ts`). Missing segments go to the workers. Each frame is fingerprinted again as it is captured, and compared with the plan. A segment is one closed group of pictures with fixed encoder settings and a fixed thread count, so the same frames always give the same bytes. A still hold is captured once.

**Join.** Segments are joined by copying packets. Nothing is encoded twice, so there is no loss of quality from one revision to the next, however many there are.

**Check.** See [correctness.md](correctness.md).

## Choices worth explaining

**Why not trace dependencies through the JavaScript?** It breaks on the first `fetch`, `Math.random()` or library with internal state, and it is specific to a framework. The paint is where all of them meet.

**Why not compare screenshots?** Taking the screenshot is most of the cost.

**Why one browser per worker?** Pages of one browser share a compositor. Three pages in one browser took 53 ms per 1080p frame; three browsers took 31 ms.

**Why software rasterisation?** GPU output differs between drivers, and sometimes between runs. A cache is only as good as the repeatability of what it stores.

**What does segmentation cost?** Every segment starts with a keyframe, so files are somewhat larger than one continuous encode at the same CRF. [benchmarks.md](benchmarks.md) has the measured difference. Longer segments (`--segment 2`) trade reuse for size.

## Adding a renderer

The engine knows nothing about pages. It talks to a `FrameSource`: something that can say what a frame *would* look like and, separately, draw it. [integrations.md](integrations.md) shows three ways to provide one.
