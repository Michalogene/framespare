// The baseline: a full render the way frame-by-frame renderers do it, with nothing fingerprinted or reused.
// It shares FrameSpare's browser, flags, seeking and PNG capture, and pours every frame into one continuous
// encode that may use all threads. The only thing missing is the incremental part.
//   node conventional.mjs <project> <output> [--scale 1] [--workers 4] [--crf 18] [--preset medium]
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Browser } from "../dist/browser.js";
import { FrameEncoder, joinSegments, mixAudio, resolveEncoder } from "../dist/encode.js";
import { pageRuntime } from "../dist/environment.js";
import { ProjectServer } from "../dist/server.js";
import { parseFps } from "../dist/util.js";

const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { scale: { type: "string", default: "1" }, workers: { type: "string", default: "4" }, crf: { type: "string", default: "18" }, preset: { type: "string", default: "medium" } } });
const project = resolve(positionals[0]);
const output = resolve(positionals[1]);
const scale = Number(v.scale);
const server = await ProjectServer.start(project);

async function openPage() {
  const browser = await Browser.launch();
  const page = await browser.newPage();
  await page.setViewport(1920, 1080, scale);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.__framespareConfig={settleTimeoutMs:30000};${pageRuntime}` });
  await page.goto(`${server.url}/`);
  while (!(await page.evaluate("__framespare.contract()"))) await new Promise((ok) => setTimeout(ok, 20));
  const info = await page.evaluate(`__framespare.open("framespare")`);
  const fps = parseFps(info.fps);
  await page.evaluate(`__framespare.setFps(${fps.num},${fps.den})`);
  return { browser, page, info: { ...info, fps } };
}

const workers = await Promise.all(Array.from({ length: Number(v.workers) }, openPage));
const { info } = workers[0];
const size = { width: info.width * scale, height: info.height * scale, fps: info.fps, frames: info.frames };
const silent = `${output}.video.mp4`;
const encoder = new FrameEncoder(silent, size, resolveEncoder({ crf: Number(v.crf), preset: v.preset, threads: 0 }), true);

// Workers take the next frame as they become free. Frames are put back in order in front of the encoder.
const ready = new Map();
let next = 0;
let written = 0;
let wake = Promise.withResolvers();
const ahead = workers.length * 6;
const writer = (async () => {
  while (written < info.frames) {
    const image = ready.get(written);
    if (!image) {
      await wake.promise;
      continue;
    }
    ready.delete(written++);
    await encoder.write(image);
    wake.resolve();
    wake = Promise.withResolvers();
  }
})();
await Promise.all([
  writer,
  ...workers.map(async ({ page, browser }) => {
    while (next < info.frames) {
      const n = next++;
      while (n - written > ahead) await wake.promise;
      await page.evaluate(`__framespare.seek(${n})`);
      ready.set(n, await page.screenshot());
      wake.resolve();
      wake = Promise.withResolvers();
    }
    await browser.close();
  }),
]);
await encoder.finish();
let audio = null;
if (info.audio?.length) await mixAudio(info.audio.map((t) => ({ ...t, src: join(project, t.src) })), (info.frames * info.fps.den) / info.fps.num, (audio = `${output}.m4a`));
await joinSegments([{ path: silent, frames: info.frames }], audio, output, `${output}.txt`, size);
rmSync(silent);
if (audio) rmSync(audio);
await server.close();
