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

test("Remotion: a random id made on load, as in Remotion's Hello World, does not stop the render", { skip: skip("remotion"), timeout: 180_000 }, async () => {
  using p = borrow("remotion", ["package.json", "src", "public"]);
  writeFileSync(join(p.dir, "src/hello.tsx"), `import { useState } from "react";
import { Composition, random, registerRoot, useCurrentFrame } from "remotion";
import text from "./hello.json";
const Film = () => {
  const [id] = useState(() => String(random(null)));
  const frame = useCurrentFrame();
  return <svg viewBox="0 0 320 180" style={{ background: "#fff" }}><defs><linearGradient id={id}><stop offset="0" stopColor="red" /><stop offset="1" stopColor="blue" /></linearGradient></defs>
    <rect x={frame} y="20" width="80" height="80" fill={"url(#" + id + ")"} />{frame >= 100 ? <text x="20" y="150">{text.title}</text> : null}</svg>;
};
registerRoot(() => <Composition id="Hello" component={Film} width={320} height={180} fps={30} durationInFrames={150} />);`);
  writeFileSync(join(p.dir, "src/hello.json"), '{ "title": "Welcome" }');
  const project: TargetOptions = { target: join(p.dir, "src/hello.tsx"), composition: "Hello" };
  const first = await p.render(project);
  assert.equal(first.mode, "pure");
  assert.match(first.uncacheable[0]!.reason, /Math\.random/);
  // Seeded, the same project is as reusable as any other.
  const seeded = { ...project, seedRandom: true };
  await p.render(seeded);
  p.edit("src/hello.json", "Welcome", "Goodbye");
  const edited = await p.render(seeded);
  assert.deepEqual([edited.mode, edited.uncacheable, edited.changedRanges], ["pure", [], [[100, 150]]]);
  assert.ok(edited.frames.reused > 0);
  assert.equal(edited.sha256, (await p.render(seeded, true)).sha256, "the incremental render differs from a clean one");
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
