# Changelog

## 0.1.1

First public release. 0.1.0 was not published.

- Fixed: pages that wait for `requestAnimationFrame` before they are ready failed or hung when FrameSpare gave them a virtual clock. It does that with `--virtual-clock`, and by itself to check frames that came out different in two workers. Remotion projects that make a random id while loading, such as Remotion's own Hello World, could not be rendered with more than one worker.
- Tested with Remotion 4.0.552 and HyperFrames 0.10.82
- The documentation says which projects gain, which do not, and when another tool fits better

## 0.1.0

Not published. Tested on Windows 11 only. macOS and Linux are untested. Developed under the working name RenderDelta; an unrelated project uses that name.

- Paint-input fingerprints for web pages, with volatile content detected and never reused
- Content-defined segments, so inserted and deleted time costs only the segments around the edit
- A reset of Chrome's rasteriser history before every capture, so that a frame has the same pixels whichever worker draws it
- Randomness and live clocks told apart from history; `--seed-random` and `--virtual-clock` make them repeatable
- `--capture jpeg` for faster captures
- In-order fallback for frames that depend on earlier frames
- Adapters for plain pages, Remotion, HyperFrames, Cinetic films and renderers in other languages
- `render`, `plan`, `verify`, `cache`, `doctor` and `mcp` commands, and a JavaScript API
- H.264, H.265, ProRes 422 HQ and ProRes 4444 with alpha
