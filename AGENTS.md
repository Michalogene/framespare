# Working on FrameSpare

Incremental renderer for code-generated video. TypeScript with erasable syntax only (Node runs `src` directly), no runtime dependencies.

- `npm run build`, `npm run typecheck`, `npm test`. Tests need Chrome or `chrome-headless-shell` and FFmpeg (`framespare doctor` checks both). The Remotion and HyperFrames tests are skipped until `npm install` has run in `examples/remotion` and `examples/hyperframes`.
- `src/page/runtime.js` runs in the page and computes fingerprints. `src/engine.ts` plans, renders and joins. `src/sources/*` connect renderers. `docs/architecture.md` explains the design.

Rules that must hold:

1. Reuse needs proof. If something visible cannot be observed, mark the frame volatile. Never widen reuse without a case in `test/oracle.test.ts`.
2. An incremental render has the same bytes as a clean one. New behaviour gets a test that uses `Film.check`.
3. Anything outside the page that can change pixels or bytes belongs in the source's `environment` or in the engine's context hash.
4. If a cache key keeps its form but changes its meaning, bump `ENGINE_SCHEMA`.
5. Benchmark numbers in the docs come from `bench/results/*.json`, never from estimates. `node bench/report.mjs` writes `docs/benchmarks.md` and the table in `README.md`; do not edit those by hand. Speed claims use the lowest measured ratio, and none is made against Remotion or HyperFrames at 4K.

To *use* FrameSpare on a video project, read `skills/framespare/SKILL.md`.
