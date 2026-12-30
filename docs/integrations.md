# Integrations

## Any web page

A page tells FrameSpare its size and length, and how to show a frame:

```html
<script>
window.framespare = {
  width: 1920, height: 1080, fps: 30, frames: 300,   // or duration, in seconds
  audio: [{ src: "music.wav", start: 0, volume: 0.8 }], // optional
  ready: document.fonts.ready,                       // optional promise
  seek(frame, seconds) { /* draw this frame; may be async */ },
};
</script>
```

`seek` should depend on nothing but its arguments. If it does depend on earlier frames, FrameSpare notices and renders in order.

Pages without a contract work too, if they are animated by CSS, the Web Animations API, SMIL or a GSAP global timeline:

```
framespare render page.html --duration 12 --fps 60 -o out.mp4
```

For pages driven by `requestAnimationFrame` or `Date`, add `--virtual-clock`.

Cinetic Studio films (`window.cinetic`) are recognised as they are.

## Remotion

```
framespare render src/index.ts --composition MyVideo -o out.mp4
framespare render src/index.ts --composition MyVideo --props '{"title":"Hi"}' -o out.mp4
```

Nothing in the project changes. FrameSpare uses the project's own Remotion packages (`@remotion/bundler` and `@remotion/renderer`, which `@remotion/cli` brings along; with pnpm, add them to the project) for bundling, `calculateMetadata`, `delayRender()` and the audio mix. See `examples/remotion`.

Tested with Remotion 4.0.551 and 4.0.552, also with `<OffthreadVideo>`, and with Remotion's Hello World template. That template gives its gradients random ids, so its frames are drawn on every render unless you pass `--seed-random`. The adapter relies on globals that `@remotion/renderer` shares with the bundle and that are not a public API, so another version may need an update. Remotion has its own licence, which may require a company licence.

## HyperFrames

```
framespare render my-project/ -o out.mp4
```

The project needs `@hyperframes/producer`, which compiles it, serves it and mixes its sound. The `hyperframes` command does not install it:

```
npm install --save-dev @hyperframes/producer
```

See `examples/hyperframes`. Tested with 0.10.75 and 0.10.82.

Projects with an embedded `<video>` or with shader transitions are rendered in full by HyperFrames, because it composites those outside the page. The report then has a `fallback` field with the reason.

Many other projects are rendered in order by one worker (`mode: "ordered"`). GSAP writes inline styles when a timeline is played and rewound, so the same frame does not look the same to FrameSpare in every worker, even where the pixels are equal. The result is right, but slower.

## A renderer in another language

If your frames come from Python, Rust or anything else, run it as a process:

```
framespare render . -o out.mp4 -- python renderer.py
```

FrameSpare starts several copies and sends one JSON object per line to stdin. Your program answers on stdout with the same `id`. Use stderr for logs.

| Request | Answer |
| --- | --- |
| `{"id":1,"method":"describe"}` | `{"id":1,"width":1280,"height":720,"fps":30,"frames":240,"version":"…"}` |
| `{"id":2,"method":"fingerprint","from":0,"to":12}` | `{"id":2,"frames":[{"hash":"…"}, …]}`, one per frame, `to` excluded |
| `{"id":3,"method":"capture","frame":7}` | `{"id":3,"hash":"…","png":"<base64>"}` |

- **`version`** must change whenever the drawing code or its libraries change. A hash of the source plus library versions is a good choice.
- **`hash`** must cover everything the frame's pixels depend on. The easy way to get this right is to split the renderer in two: one function that turns a frame number into a list of drawing commands, and one that turns the list into pixels. Hash the list. `examples/python/renderer.py` does this in under 100 lines.
- A frame that cannot be hashed honestly may carry `"volatile": ["why"]`. It is then never reused.
- `capture` returns the hash again, computed for the frame it has just drawn. A mismatch means that the frame is not stored.
- Answer `{"id":3,"error":"message"}` to stop the render.
- The program should exit when stdin closes.

## From JavaScript

```js
import { PageSource, render } from "framespare";

const source = await PageSource.open({ target: "film/index.html" });
try {
  const report = await render(source, { output: "film.mp4", cacheDir: ".framespare" });
  console.log(report.frames, report.changedRanges, report.milliseconds);
} finally {
  await source.close();
}
```

`openRemotion`, `openHyperframes` and `openProcess` return the same kind of source. `renderTarget` and `verifyTarget` do what the CLI does, including the choice of adapter.

To connect a renderer directly, implement `FrameSource` (`src/types.ts`): `info`, `environment`, and `openWorker()` with `fingerprint(from, to)` and `capture(frame)`. The engine does the rest: segmentation, caching, purity checks, encoding, joining and reports.

## Agents

`framespare mcp` serves `plan`, `render`, `verify` and `cache_stats` over MCP (stdio):

```json
{ "mcpServers": { "framespare": { "command": "framespare", "args": ["mcp"] } } }
```

`skills/framespare/SKILL.md` teaches an agent the edit, plan, render loop. Every CLI command takes `--json`.
