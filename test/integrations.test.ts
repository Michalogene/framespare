// Real Remotion and HyperFrames projects. Skipped until `npm install` has run in examples/.
import assert from "node:assert/strict";
import { cpSync, existsSync, readFileSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { renderTarget, type TargetOptions } from "../src/index.ts";
import type { RenderReport } from "../src/index.ts";
import { run } from "../src/util.ts";
import { tempDir } from "./helpers.ts";

const example = (name: string) => fileURLToPath(new URL(`../examples/${name}`, import.meta.url));
const skip = (name: string) => (existsSync(join(example(name), "node_modules")) ? false : `run npm install in examples/${name}`);

/** A copy of an example that borrows its node_modules. */
function borrow(name: string, files: string[]) {
  const tmp = tempDir();
  for (const f of files) cpSync(join(example(name), f), join(tmp.dir, f), { recursive: true });
  const link = join(tmp.dir, "node_modules");
  symlinkSync(join(example(name), "node_modules"), link, "junction");
  return {
    dir: tmp.dir,
    edit(file: string, from: string | RegExp, to: string | ((...m: string[]) => string)) {
      const text = readFileSync(join(tmp.dir, file), "utf8");
      assert.notEqual(text.replace(from, to as string), text, `nothing to replace in ${file}`);
      writeFileSync(join(tmp.dir, file), text.replace(from, to as string));
    },
    async render(project: TargetOptions, clean = false): Promise<RenderReport> {
      const r = await renderTarget(project, { output: join(tmp.dir, clean ? "clean.mp4" : "out.mp4"), cacheDir: join(tmp.dir, ".framespare"), cache: clean ? "off" : "use", workers: 2, encoder: { preset: "veryfast" } });
      assert.ok(!("fallback" in r), "fell back to a full render");
      return r;
    },
    [Symbol.dispose]() {
      // Remove the link itself first, so that nothing can follow it into the example.
      if (process.platform === "win32") rmdirSync(link);
      tmp[Symbol.dispose]();
    },
  };
}

test("Remotion: a text edit renders its scene, a sound edit renders nothing", { skip: skip("remotion") }, async () => {
  using p = borrow("remotion", ["package.json", "src", "public"]);
  p.edit("src/film.json", /"frames": (\d+)/g, (_, n) => `"frames": ${Number(n) / 2}`);
  const project: TargetOptions = { target: join(p.dir, "src/index.tsx"), composition: "Film", scale: 0.25, capture: "jpeg" };
  const first = await p.render(project);
  assert.deepEqual([first.frames.total, first.frames.reused, first.mode, first.audio], [192, 0, "pure", "rendered"]);
  p.edit("src/film.json", "Equal inputs, equal pixels", "Same inputs, same pixels");
  const edited = await p.render(project);
  assert.ok(edited.frames.reused > 80, `only ${edited.frames.reused} frames reused`);
  assert.equal(edited.audio, "reused");
  assert.equal(edited.sha256, (await p.render(project, true)).sha256, "the incremental render differs from a clean one");
  p.edit("src/index.tsx", /volume=\{[^}]*\}/, "volume={0.11}");
  const sound = await p.render(project);
  assert.deepEqual([sound.frames.toRender, sound.audio], [0, "rendered"]);
});

test("HyperFrames: a text edit renders its scene", { skip: skip("hyperframes") }, async () => {
  using p = borrow("hyperframes", ["index.html"]);
  cpSync(join(example("hyperframes"), "node_modules/gsap/dist/gsap.min.js"), join(p.dir, "gsap.min.js"));
  p.edit("index.html", "node_modules/gsap/dist/gsap.min.js", "gsap.min.js");
  const project: TargetOptions = { target: p.dir, scale: 0.25 };
  const first = await p.render(project);
  assert.deepEqual([first.info.width, first.frames.total, first.frames.reused, first.mode], [480, 360, 0, "pure"]);
  p.edit("index.html", "Segments, reused", "Segments, kept");
  const edited = await p.render(project);
  assert.deepEqual(edited.changedRanges!.map(([a, b]) => [a >= 180, b <= 270]), edited.changedRanges!.map(() => [true, true]));
  assert.ok(edited.frames.reused > 200, `only ${edited.frames.reused} frames reused`);
  assert.equal(edited.sha256, (await p.render(project, true)).sha256, "the incremental render differs from a clean one");
});

test("HyperFrames: embedded video is handed to HyperFrames for a full render", { skip: skip("hyperframes") }, async () => {
  using p = borrow("hyperframes", ["index.html"]);
  process.env.HYPERFRAMES_EXTRACT_CACHE_DIR = "off"; // Keep the test inside its own folder.
  await run("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x180:r=30:d=1", "-pix_fmt", "yuv420p", join(p.dir, "clip.mp4")]);
  writeFileSync(join(p.dir, "index.html"), `<!doctype html><html><body style="margin:0"><div id="root" data-composition-id="main" data-start="0" data-duration="1" data-width="320" data-height="180" style="position:relative;width:320px;height:180px;overflow:hidden">
<video id="v" class="clip" src="clip.mp4" muted playsinline data-start="0" data-duration="1" data-track-index="0" style="width:320px;height:180px"></video></div>
<script>window.__timelines={main:{duration:()=>1,seek(){},pause(){},play(){},time:()=>0,totalDuration:()=>1,paused:()=>true}}</script></body></html>`);
  const output = join(p.dir, "out.mp4");
  const options = { output, cacheDir: join(p.dir, ".framespare") };
  const r = await renderTarget({ target: p.dir }, options);
  assert.ok("fallback" in r);
  assert.match(r.fallback.reason, /embedded <video>/);
  assert.match(await run("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", output]), /320,180/);
  await assert.rejects(renderTarget({ target: p.dir, scale: 0.5 }, options), /cannot apply --scale/);
});
