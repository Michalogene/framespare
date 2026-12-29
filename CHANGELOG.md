# Changelog

## 0.1.0

First release. Tested on Windows 11 only. macOS and Linux are untested. Developed under the working name RenderDelta; an unrelated project uses that name.

- Paint-input fingerprints for web pages, with volatile content detected and never reused
- Content-defined segments, so inserted and deleted time costs only the segments around the edit
- A reset of Chrome's rasteriser history before every capture, so that a frame has the same pixels whichever worker draws it
- Randomness and live clocks told apart from history; `--seed-random` and `--virtual-clock` make them repeatable
- `--capture jpeg` for faster captures
- In-order fallback for frames that depend on earlier frames
- Adapters for plain pages, Remotion, HyperFrames, Cinetic films and renderers in other languages
- `render`, `plan`, `verify`, `cache`, `doctor` and `mcp` commands, and a JavaScript API
- H.264, H.265, ProRes 422 HQ and ProRes 4444 with alpha
