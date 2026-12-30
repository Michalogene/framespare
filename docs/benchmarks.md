# Benchmarks

Measured on one laptop: AMD Ryzen 7 7435HS, 16 threads, 16 GB of memory, Windows 11, Node v24.16.0. This file is generated from `bench/results` by `node bench/report.mjs`.

## The claim

> On our 60-second 4K demo film, re-rendering after a headline edit was at least 5x faster than a conventional full render, and at least 7x faster after inserting two seconds. The files were byte-identical to renders from nothing.

Launch film, 60 s, 3840x2160, 30 fps. 4 workers, CRF 18, PNG capture. Three rounds in rotating order, with 30 s of rest before every render.

| | Median | Fastest to slowest | By medians | Lowest | Peak memory |
| --- | ---: | ---: | ---: | ---: | ---: |
| Conventional full render | 383.3 s | 344.8 to 405.9 s |  |  | 5.9 GB |
| One headline reworded | 49.5 s | 39.3 to 61.8 s | 7.7x faster | 5.3x faster | 7.5 GB |
| 2 s inserted, everything after it moved | 39.1 s | 38.0 to 46.6 s | 9.8x faster | 7.0x faster | 5.3 GB |

"Lowest" divides the fastest full render by the slowest edit, and includes the single run further down. The claim is that number, rounded down.

### What this does and does not show

- **The baseline is ours.** The conventional full render is `bench/conventional.mjs`, a renderer written for this comparison. It is not a product. It uses the same browser, seeking, capture format, number of workers and CRF as FrameSpare, without the incremental part.
- **Nothing is claimed against Remotion or HyperFrames at 4K.** They were not measured at 4K. The only measurements against them are the short 1080p projects below.
- **One film, one laptop, Windows 11.** The film was made for this benchmark and has 12 separate scenes, which suits an incremental renderer. macOS and Linux have not been tested at all.
- **The spread is wide.** The laptop was in normal use. Its average CPU clock varied from 106% to 129% of base speed between renders, and other programs used up to 14% of the CPU on average. Three rounds are few.
- **It is about small edits.** A first render was 2% slower than the baseline, and an edit to every scene 5% slower (one run each).
- **It needs more memory.** Full 4K renders with 4 workers peaked at 8.8 GB with FrameSpare, against 5.9 GB for the baseline.
- **Files are slightly larger**, by 2.7% here.
- The clean renders that the edits were compared with were made once, before the three rounds. All rounds gave the same bytes.

## What is compared

- Every time is the wall time of a whole process, from start to finished file. Starting browsers, bundling, analysis, sound and joining are included.
- The **conventional full render** (`bench/conventional.mjs`) uses the same browser build and flags, the same seeking, the same PNG capture and the same number of workers as FrameSpare. It leaves out fingerprints and segments, and encodes one continuous stream that may use every thread. It is meant to be a hard baseline, but it is our own code.
- For Remotion and HyperFrames the baseline is the tool's own renderer with the same number of workers and the same CRF. The encoders are set up differently, so the files are not the same size, and their quality was not compared. These are short projects at 1080p.
- Each edit starts from the original project and a cache that holds only the original render.
- ✓ marks edits whose file was also compared with a render from nothing, and had the same bytes.
- Browser, FFmpeg and file caches of the operating system are warm in every row. The laptop was in normal use, not specially prepared. The tables below are single runs, unlike the one above. In the repeated test, the same render varied by up to 45% of its median, so read these as an indication.
- The raw results were recorded under the project's earlier working name, RenderDelta. After the rename, a render of the launch film at 480x270 gave the same bytes as before it.
- Everything here was measured with FrameSpare 0.1.0. Version 0.1.1 only changes how it waits for pages that are on a virtual clock. The launch film is not rendered that way.

## Launch film, 60 s, 3840x2160, 30 fps

4 workers, CRF 18, one run, 2026-12-29.

| | Time | Against the fastest full render | Frames drawn |
| --- | ---: | ---: | ---: |
| Conventional full render | 328.1 s |  | all |
| FrameSpare, first render | 334.8 s | about the same | 1800 |
| Nothing changed | 10.4 s | **31.6x faster** | 0 of 1800 |
| Reword one headline (5.4 s scene) ✓ | 44.9 s | **7.3x faster** | 170 of 1800 |
| Make the second scene 2 s longer, moving everything after it ✓ | 36.0 s | **9.1x faster** | 97 of 1860 |
| Swap two neighbouring scenes | 45.6 s | **7.2x faster** | 159 of 1800 |
| Replace the music ✓ | 11.5 s | **28.5x faster** | 0 of 1800 |
| Change the background colour of every scene ✓ | 345.4 s | 5% slower | 1800 of 1800 |

File size: 96.0 MB from the conventional full render, 98.6 MB from FrameSpare.

## Launch film, 60 s, 1920x1080, 30 fps

4 workers, CRF 18, one run, 2026-12-27.

| | Time | Against the fastest full render | Frames drawn |
| --- | ---: | ---: | ---: |
| Conventional full render | 83.6 s |  | all |
| FrameSpare, first render | 95.5 s | 14% slower | 1800 |
| Nothing changed | 9.3 s | **9.0x faster** | 0 of 1800 |
| Reword one headline (5.4 s scene) | 16.9 s | **5.0x faster** | 159 of 1800 |
| Recolour one scene | 21.2 s | **3.9x faster** | 193 of 1800 |
| Make the second scene 2 s longer, moving everything after it | 20.0 s | **4.2x faster** | 107 of 1860 |
| Swap two neighbouring scenes | 22.1 s | **3.8x faster** | 223 of 1800 |
| Replace the music | 9.9 s | **8.4x faster** | 0 of 1800 |
| Change the background colour of every scene | 91.4 s | 9% slower | 1800 of 1800 |

File size: 31.7 MB from the conventional full render, 32.3 MB from FrameSpare.

## Remotion project, 14.4 s, 1920x1080, 30 fps, JPEG capture

4 workers, CRF 18, one run, 2026-12-27.

| | Time | Against the fastest full render | Frames drawn |
| --- | ---: | ---: | ---: |
| remotion render | 34.3 s |  | all |
| FrameSpare, first render | 31.7 s | about the same | 432 |
| Nothing changed | 9.9 s | **3.5x faster** | 0 of 432 |
| Reword one headline | 18.2 s | **1.9x faster** | 117 of 432 |
| Change the music volume | 14.7 s | **2.3x faster** | 0 of 432 |
| Change a spring used by every scene | 24.7 s | **1.4x faster** | 432 of 432 |

File size: 8.7 MB from the remotion render, 5.6 MB from FrameSpare.

## HyperFrames project, 12 s, 1920x1080, 30 fps, JPEG capture

4 workers, CRF 18, one run, 2026-12-27.

| | Time | Against the fastest full render | Frames drawn |
| --- | ---: | ---: | ---: |
| HyperFrames render | 18.4 s |  | all |
| FrameSpare, first render | 17.6 s | about the same | 340 |
| Nothing changed | 10.1 s | **1.8x faster** | 0 of 360 |
| Reword one headline | 11.2 s | **1.6x faster** | 133 of 360 |
| Change a font size used by every scene | 13.9 s | **1.3x faster** | 340 of 360 |

File size: 2.7 MB from the HyperFrames render, 1.9 MB from FrameSpare.

## Launch film cut to 15 s, with film grain that cannot be proven repeatable

4 workers, CRF 18, one run, 2026-12-27.

| | Time | Against the fastest full render | Frames drawn |
| --- | ---: | ---: | ---: |
| Conventional full render | 27.5 s |  | all |
| FrameSpare, first render | 44.4 s | 61% slower | 462 |
| Nothing changed, but every frame has new random grain | 37.8 s | 37% slower | 462 of 462 |
| Same film with seeded grain (the fix), then one headline reworded | 18.9 s | **1.4x faster** | 205 of 462 |

File size: 43.4 MB from the conventional full render, 43.4 MB from FrameSpare.

Reported by FrameSpare: "Math.random() or a live clock (--seed-random and --virtual-clock make them repeatable)"

## Quality

Each file against lossless frames from the same pipeline, at 4K:

| | VMAF, mean | VMAF, worst frame | SSIM | Size |
| --- | ---: | ---: | ---: | ---: |
| Conventional full render | 97.52 | 92.89 | 0.99970 | 96.0 MB |
| FrameSpare | 97.49 | 93.00 | 0.99970 | 98.6 MB |

And at 1080p:

| | VMAF, mean | VMAF, worst frame | SSIM | Size |
| --- | ---: | ---: | ---: | ---: |
| Conventional full render | 97.26 | 92.22 | 0.99918 | 31.7 MB |
| FrameSpare | 97.22 | 92.13 | 0.99916 | 32.3 MB |

Cached segments are copied, never encoded again, so the hundredth revision has the quality of the first.

## Where the time goes

An incremental render has a floor: starting the browsers and fingerprinting every frame. That cost hardly depends on resolution, while drawing does. So the gain is largest for high resolutions, long videos and small edits, and smallest for short, simple, small videos. An edit that changes every frame gains nothing and pays for the analysis.

## Run them yourself

```
npm install && npm run build
npm --prefix examples/remotion install
npm --prefix examples/hyperframes install
npm run bench                 # everything at 1080p, roughly 10 minutes
npm run bench -- launch4k     # the 4K film once, roughly half an hour of full load
node bench/repeat.mjs         # the claim: three rounds at 4K, roughly 45 minutes of full load
node bench/quality.mjs        # after the launch suite
node bench/report.mjs         # writes this page from bench/results
```

4K with 4 workers needs about 9 GB of free memory and 2 GB of disk. To check the scripts first, `node bench/repeat.mjs --rounds 1 --rest 0 --scale 0.25` takes a few minutes. On Windows, `powershell -ExecutionPolicy Bypass -File bench/monitor.ps1 bench/repeat.mjs` records memory, temperature and CPU clock, and stops the benchmark when the computer runs short of something.

## Raw data

Everything on this page comes from [`bench/results`](https://github.com/Michalogene/framespare/tree/HEAD/bench/results):

- `launch4k-repeat.json`: the three rounds, with times, SHA-256 of every file, memory, clock and temperature
- `launch4k-repeat-samples.csv`: the samples behind them, about one every 6 s
- `launch4k.json` and `launch4k-validation.json`: the single 4K run, comparisons with clean renders, and quality
- `launch.json`, `remotion.json`, `hyperframes.json`, `uncacheable.json`, `quality.json`: the runs at 1080p

The three rounds were run with an earlier copy of `bench/repeat.mjs` that took the cache and the clean renders from the single 4K run instead of making its own. The commands and settings are the same. The quality figures at 4K were measured like those of `bench/quality.mjs`, with `--scale 2` added to both renders.
