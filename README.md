# FrameSpare

**Incremental rendering for video made with code.** Change two seconds of a one-minute film, and only those seconds and a few frames around them are drawn again. The result has the same bytes as a full render.

<!-- numbers:start -->
**On our 60-second 4K demo film, re-rendering after a headline edit was at least 5x faster than a conventional full render, and at least 7x faster after inserting two seconds.** The files were byte-identical to renders from nothing.

| 60 s, 3840x2160, 30 fps, three rounds | Median | Fastest to slowest | Against a full render |
| --- | ---: | ---: | ---: |
| Conventional full render | 6 min 23 s | 5 min 45 s to 6 min 46 s |  |
| One headline reworded | 49.5 s | 39.3 s to 1 min 2 s | **at least 5x faster** |
| 2 s inserted, everything after it moved | 39.1 s | 38.0 s to 46.6 s | **at least 7x faster** |

| Same film, one run each | Time | Against a 5 min 28 s full render |
| --- | ---: | ---: |
| Music replaced | 11.5 s | 28x faster |
| First render, nothing cached | 5 min 35 s | 2% slower |
| Background of every scene changed | 5 min 45 s | 5% slower |

**What we compared with.** The conventional full render is our own baseline ([`bench/conventional.mjs`](https://github.com/Michalogene/framespare/blob/HEAD/bench/conventional.mjs)): the same browser, capture format, 4 workers and CRF 18, without the incremental part. We have not measured Remotion or HyperFrames at 4K and make no claim about them there. This is one film, made for the benchmark, on one Windows laptop (AMD Ryzen 7 7435HS). Small edits gain; first renders and edits to every frame do not. [Method, limits, raw data and how to repeat it](docs/benchmarks.md).
<!-- numbers:end -->

[Watch the demo](https://github.com/Michalogene/framespare/blob/HEAD/docs/demo.mp4), itself rendered with FrameSpare. Works with plain HTML, [Remotion](https://remotion.dev), [HyperFrames](https://github.com/heygen-com/hyperframes), and renderers in any other language.

> **Version 0.1.0, tested on Windows 11 only.** See [platforms](#platforms) before you use it anywhere else.

## Start

You need Node 22.18 or later, FFmpeg, and Chrome, Edge or `chrome-headless-shell`. There are no other dependencies, and nothing leaves your machine.

From the [release](https://github.com/Michalogene/framespare/releases):

```
npm install -g https://github.com/Michalogene/framespare/releases/download/v0.1.0/framespare-0.1.0.tgz
framespare doctor
```

Or from source:

```
git clone https://github.com/Michalogene/framespare.git
cd framespare
npm install && npm run build && npm link
framespare doctor
```

The examples below use the film in `bench/launch`, which is in the repository and not in the package.

Render something, change it, render it again:

```
framespare render bench/launch -o film.mp4        # everything is drawn
#  edit a headline in bench/launch/film.json
framespare plan   bench/launch                    # which frames did that touch?
framespare render bench/launch -o film.mp4        # only those are drawn
framespare verify bench/launch -o film.mp4        # prove it against a render from nothing
```

| Your project | Command |
| --- | --- |
| HTML page or folder | `framespare render film/ -o out.mp4` |
| Page animated by CSS or GSAP, with no setup | `framespare render page.html --duration 12 -o out.mp4` |
| Remotion | `framespare render src/index.ts --composition MyVideo -o out.mp4` |
| HyperFrames | `framespare render my-project/ -o out.mp4` |
| Python, Rust, anything | `framespare render . -o out.mp4 -- python renderer.py` |

## How it works

Drawing a 4K frame, reading it back and encoding it takes hundreds of milliseconds. Asking the browser *what it would draw* takes about ten. So FrameSpare runs your current project, seeks to every frame, and hashes everything that goes into the paint: boxes, styles, text positions, and the contents of images, fonts and canvases.

Frames with the same hash look the same, whatever happened to the code. Their encoded segments are copied from the cache. The rest are drawn. You do not declare dependencies or mark scenes, and there is no list of files to keep up to date.

Cuts between segments follow the content, so when you insert or delete time, everything after the edit is still recognised in its new place. [How it is built](docs/architecture.md).

## When it cannot be sure

- **Frames that depend on earlier frames** are detected and drawn in order.
- **Random numbers, live clocks, GIFs, iframes** and other things that cannot be checked are drawn on every render, and the report says which frames and why. `--seed-random` and `--virtual-clock` make the first two repeatable.
- **HyperFrames projects with embedded video or shader transitions** are handed to HyperFrames for a full render.
- **Files that change during a render** make it fail rather than mix two versions.

[What is covered, how it is tested, and the known limits](docs/correctness.md).

## When it does not help

If an edit changes every frame, every frame is drawn, and you pay for the analysis on top. The same goes for a video full of unseeded randomness. Short, small, simple videos gain little, because starting the browsers takes most of the time. [All measurements, including these](docs/benchmarks.md).

## Platforms

| Platform | State |
| --- | --- |
| Windows 11, x64 | Tested: full test suite, benchmarks and installation, with Node 24 and Chrome 155 |
| macOS | **Untested.** Written to run there, never run |
| Linux | **Untested.** Written to run there, never run |
| Windows 10, Windows on Arm, Node 22 | **Untested** |

## For tools and agents

- `--json` on every command, stable exit codes, and `plan` to see what an edit touched before anything is drawn
- `framespare mcp`, an MCP server with `plan`, `render`, `verify` and `cache_stats`
- [An agent skill](skills/framespare/SKILL.md)
- [A JavaScript API, and a small interface for connecting other renderers](docs/integrations.md)

## Also good to know

The cache lives in `.framespare` and is safe to delete. `framespare cache prune --max-size 5` keeps it under 5 GB. Files are somewhat larger than one continuous encode, because every segment starts with a keyframe.

## Licence

MIT. The fonts in `bench/launch` and `demo` are under the SIL Open Font License. Remotion has its own licence, which may require a company licence for your use.
