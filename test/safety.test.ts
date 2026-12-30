/** Situations in which reuse is wrong or cannot be proven right. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodedFrameHashes } from "../src/encode.ts";
import { PageSource } from "../src/index.ts";
import { Film } from "./film.ts";
import { fixture, scenes } from "./helpers.ts";

const canvas = '<canvas id="c" width="320" height="50" style="position:absolute;bottom:0"></canvas>';

test("frames that build on earlier frames: detected, rendered in order, and still incremental", async () => {
  using film = new Film();
  // Never clears its canvas, so frame n shows everything since frame 0.
  const paint = (from: number, color: string) => `const c=document.getElementById("c").getContext("2d");window.extra=n=>{c.fillStyle=n>=${from}?"${color}":"#fff";c.fillRect(n*2,(n*7)%40,5,5)}`;
  film.write({ scenes: scenes(), body: canvas, script: paint(999, "#fff") });
  const first = await film.check();
  assert.equal(first.mode, "ordered");
  assert.match(first.notes.join(), /depends on the frames rendered before it/);
  film.write({ scenes: scenes(), body: canvas, script: paint(80, "#f00") });
  const r = await film.check();
  assert.equal(r.mode, "ordered");
  // The change must reach every later frame, because they all still show it.
  assert.deepEqual(r.changedRanges, [[80, r.frames.total]]);
  assert.ok(r.frames.reused > 0);
});

test("Math.random(): never cached and never reused, but still drawn in parallel", async () => {
  using film = new Film();
  film.write({ scenes: scenes().slice(0, 2), script: 'window.extra=n=>{els[1].children[0].style.marginLeft=(n>=40?Math.random()*40:0)+"px"}' });
  await film.render();
  const r = await film.render();
  assert.equal(r.mode, "pure");
  assert.ok(r.segments.every((s) => s.status === (s.to > 40 ? "uncacheable" : "reused")));
  assert.deepEqual(r.uncacheable.map((u) => u.ranges), [[[40, r.frames.total]]]);
  assert.match(r.uncacheable[0]!.reason, /Math\.random/);
  // Seeded, the same project is as reusable as any other.
  const seeded = await film.check({}, { seedRandom: true });
  assert.deepEqual([seeded.mode, seeded.uncacheable], ["pure", []]);
  assert.equal((await film.render({}, { seedRandom: true })).frames.toRender, 0);
});

test("randomness that adds up over time is drawn in order", async () => {
  using film = new Film();
  film.write({ scenes: scenes().slice(0, 2), script: 'let x=0;window.extra=n=>{x+=Math.random();els[0].children[0].style.marginLeft=els[1].children[0].style.marginLeft=x+"px"}' });
  await film.render();
  const r = await film.render();
  assert.equal(r.mode, "ordered");
  assert.equal(r.frames.reused, 0);
});

test("a live clock is noticed, and the virtual clock fixes it", async () => {
  using film = new Film();
  film.write({ scenes: scenes().slice(0, 2), script: 'window.extra=n=>{els[0].children[0].textContent=els[1].children[0].textContent=Date.now()}' });
  await film.render();
  assert.equal((await film.render()).frames.reused, 0);
  await film.check({}, { virtualClock: true });
  assert.equal((await film.render({}, { virtualClock: true })).frames.toRender, 0);
});

test("a page that waits for an animation frame does not hang when its clock is virtual", { timeout: 60_000 }, async () => {
  using film = new Film();
  // Waits once while loading and once per frame. Its random offset differs between workers, so both are checked again with a virtual clock.
  const script = `const next=()=>new Promise(ok=>requestAnimationFrame(ok)),shift=Math.random()*3,{seek}=window.framespare;
window.framespare.ready=next();window.framespare.seek=async n=>{await next();seek(n);els.forEach(el=>el.children[0].style.marginLeft=shift+"px")}`;
  film.write({ scenes: scenes().slice(0, 2), script });
  await film.render();
  assert.equal((await film.render()).mode, "pure");
  await film.check({}, { virtualClock: true, seedRandom: true });
  assert.equal((await film.render({}, { virtualClock: true, seedRandom: true })).frames.toRender, 0);
});

test("WebGL without preserveDrawingBuffer is not trusted; with it, it is", async () => {
  using film = new Film();
  const script = 'const gl=document.getElementById("c").getContext("webgl");window.extra=n=>{gl.clearColor(n/140,.3,.6,1);gl.clear(gl.COLOR_BUFFER_BIT)}';
  film.write({ scenes: scenes().slice(0, 2), body: canvas, script });
  await film.render();
  const blind = await film.render();
  assert.equal(blind.frames.reused, 0);
  assert.match(blind.uncacheable[0]!.reason, /preserveDrawingBuffer/);
  await film.render({}, { preserveWebgl: true });
  assert.equal((await film.check({}, { preserveWebgl: true })).frames.toRender, 0);
});

test("animated GIFs and iframes are not trusted, and only while visible", async () => {
  using film = new Film();
  const s = scenes();
  s[3]!.image = "loop.gif";
  film.write({ scenes: s });
  const frame = [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  writeFileSync(join(film.dir, "loop.gif"), Buffer.from([...Buffer.from("GIF89a"), 1, 0, 1, 0, 0x80, 0, 0, 255, 0, 0, 0, 0, 255, ...frame, ...frame, 0x3b]));
  await film.render();
  const r = await film.render();
  assert.match(r.uncacheable[0]!.reason, /animated image/);
  assert.equal(r.uncacheable[0]!.ranges[0]![0], 95);
  assert.ok(r.frames.reused > 0);
  film.write({ scenes: scenes().slice(0, 1), body: '<iframe srcdoc="<p>hi" style="position:absolute"></iframe>' });
  assert.match((await film.render()).uncacheable[0]!.reason, /iframe/);
});

test("a damaged cache entry is noticed and rendered again", async () => {
  using film = new Film();
  film.write({ scenes: scenes() });
  const first = await film.render();
  const root = join(film.cacheDir, "v1/segments");
  const victim = readdirSync(root, { recursive: true }).map(String).find((f) => f.endsWith(".mp4"))!;
  appendFileSync(join(root, victim), "x");
  const r = await film.render();
  assert.equal(r.segments.filter((s) => s.status === "rendered").length, 1);
  assert.equal(r.sha256, first.sha256);
});

test("an input that changes during a render discards the result", async () => {
  using film = new Film();
  const s = scenes();
  s[0]!.image = "late.svg";
  film.write({ scenes: s });
  const svg = (c: string) => writeFileSync(join(film.dir, "late.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${c}"/></svg>`);
  svg("red");
  let edited = false;
  await assert.rejects(
    film.render({ onProgress: (e) => void (e.phase === "render" && !edited && ((edited = true), svg("blue2"))) }),
    { code: "INPUT_CHANGED" },
  );
  svg("blue");
  assert.equal((await film.check()).frames.reused, 0);
});

test("sound edited: no frame is rendered, and the new sound is used", async () => {
  using film = new Film();
  const tone = (hz: number) => {
    const n = 48000;
    const b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(48000, 24); b.writeUInt32LE(96000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.sin((i * hz * 2 * Math.PI) / 48000) * 9000, 44 + i * 2);
    return b;
  };
  const p = { scenes: scenes(), audio: [{ src: "tone.wav", start: 0.5, volume: 0.8 }] };
  film.write(p);
  writeFileSync(join(film.dir, "tone.wav"), tone(440));
  const first = await film.render();
  const frames = await decodedFrameHashes(first.output);
  assert.equal(first.audio, "rendered");
  assert.equal((await film.render()).audio, "reused");
  writeFileSync(join(film.dir, "tone.wav"), tone(441));
  const r = await film.check();
  assert.equal(r.audio, "rendered");
  assert.equal(r.frames.toRender, 0);
  assert.notEqual(r.sha256, first.sha256);
  assert.deepEqual(await decodedFrameHashes(r.output), frames);
  p.audio[0]!.volume = 0.4;
  film.write(p);
  assert.equal((await film.render()).audio, "rendered");
});

test("a page that fails is reported, and leaves no output behind", async () => {
  using film = new Film();
  film.write({ scenes: scenes(), script: 'window.extra=n=>{if(n===70)throw new Error("boom at 70")}' });
  await assert.rejects(film.render({ output: join(film.dir, "never.mp4") }), /boom at 70/);
  assert.ok(!readdirSync(film.dir).some((f) => f.includes("never")));
});

test("the same frame has the same pixels, whatever the browser drew before it", async () => {
  // Without a reset, Chrome keeps subpixel offsets and raster scales from earlier frames of this page.
  const source = await PageSource.open({ target: fixture("history") });
  try {
    for (const frame of [45, 90]) {
      const images = await Promise.all(
        [[], Array.from({ length: 40 }, (_, i) => frame - 40 + i), [5], [110, 12]].map(async (path) => {
          const worker = await source.openWorker();
          for (const n of path) await worker.capture(n);
          const { image } = await worker.capture(frame);
          await worker.close();
          return image.toString("base64");
        }),
      );
      assert.equal(new Set(images).size, 1, `frame ${frame} has ${new Set(images).size} versions`);
    }
  } finally {
    await source.close();
  }
});
