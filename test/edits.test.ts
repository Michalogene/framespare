/** Edits a revision usually contains. Every result is compared, byte for byte, with a render from nothing. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Film } from "./film.ts";
import { png, scenes } from "./helpers.ts";

const contains = (ranges: [number, number][], n: number) => ranges.some(([a, b]) => n >= a && n < b);

test("no edit: nothing is rendered", async () => {
  using film = new Film();
  film.write({ scenes: scenes() });
  const first = await film.render();
  assert.equal(first.frames.reused, 0);
  const again = await film.check();
  assert.equal(again.frames.toRender, 0);
  assert.equal(again.capturedFrames, 0);
  assert.equal(again.sha256, first.sha256);
});

test("one scene edited: the crossfades on both sides are rendered too", async () => {
  using film = new Film();
  const s = scenes();
  film.write({ scenes: s });
  await film.render();
  s[1]!.text = "Bravo!";
  film.write({ scenes: s });
  const r = await film.check();
  // Scene 2 is on screen for frames 28 to 68, both fades included.
  assert.deepEqual(r.changedRanges, [[28, 69]]);
  assert.ok(contains(r.renderRanges, 28) && contains(r.renderRanges, 68));
  assert.ok(r.frames.reused >= 40, `only ${r.frames.reused} reused`);
});

test("time inserted early: the shifted remainder is reused", async () => {
  using film = new Film();
  const s = [...scenes(), ...scenes().map((x) => ({ ...x, text: `${x.text} again` }))];
  film.write({ scenes: s });
  await film.render();
  s[0]!.frames += 7;
  film.write({ scenes: s });
  const r = await film.check();
  assert.ok(r.frames.reused > r.frames.total * 0.6, `only ${r.frames.reused} of ${r.frames.total} reused after a 7-frame shift`);
});

test("scenes swapped, and one deleted", async () => {
  using film = new Film();
  const s = [...scenes(), ...scenes().map((x) => ({ ...x, text: `${x.text} two`, frames: x.frames + 30 }))];
  film.write({ scenes: s, fade: 0 });
  await film.render();
  [s[5], s[6]] = [s[6]!, s[5]!];
  film.write({ scenes: s, fade: 0 });
  assert.ok((await film.check()).frames.reused > 0);
  s.splice(2, 1);
  film.write({ scenes: s, fade: 0 });
  assert.ok((await film.check()).frames.reused > 0);
});

test("image contents replaced under the same name", async () => {
  using film = new Film();
  const s = scenes();
  s[2]!.image = "logo.png";
  film.write({ scenes: s });
  writeFileSync(join(film.dir, "logo.png"), png(40, 40, () => [255, 0, 0]));
  await film.render();
  writeFileSync(join(film.dir, "logo.png"), png(40, 40, () => [254, 0, 0]));
  const r = await film.check();
  assert.ok(r.frames.toRender > 0 && r.frames.reused > 0);
});

test("a shared style edit renders exactly the scenes that use it", async () => {
  using film = new Film();
  const s = scenes();
  const css = (c: string) => `:root{--late:${c}} section:nth-of-type(4) h1{color:var(--late)}`;
  film.write({ scenes: s, css: css("#ff0") });
  await film.render();
  film.write({ scenes: s, css: css("#f0f") });
  const r = await film.check();
  assert.equal(r.changedRanges!.length, 1);
  assert.equal(r.changedRanges![0]![1], r.frames.total);
  assert.ok(r.frames.reused > 0);
});

test("a refactor that paints the same reuses everything", async () => {
  using film = new Film();
  film.write({ scenes: scenes(), script: "function unused(){}" });
  await film.render();
  film.write({ scenes: scenes(), css: ".new-rule{color:red}", script: "const helper=()=>1;helper();/* rewritten */" });
  assert.equal((await film.check()).frames.toRender, 0);
});

test("frame echo: an edit reaches the later frames that still show it", async () => {
  using film = new Film();
  // Paints the positions of the last 12 frames, as a trail or motion blur does.
  const script = (jump: number) =>
    `const c=document.getElementById("c").getContext("2d");const pos=n=>(n>=60&&n<62?${jump}:0)+n%80;
window.extra=n=>{c.clearRect(0,0,320,40);for(let k=0;k<12;k++){c.globalAlpha=1-k/12;c.fillRect(pos(n-k)*2,10,10,10)}}`;
  const body = '<canvas id="c" width="320" height="40" style="position:absolute;bottom:0"></canvas>';
  film.write({ scenes: scenes(), body, script: script(0) });
  await film.render();
  film.write({ scenes: scenes(), body, script: script(25) });
  const r = await film.check();
  assert.deepEqual(r.changedRanges, [[60, 73]]);
});

test("settings that change pixels or bytes never share a segment", async () => {
  using film = new Film();
  film.write({ scenes: scenes().slice(0, 1) });
  await film.render();
  const runs = [
    film.render({ output: join(film.cacheDir, "1.mp4"), encoder: { preset: "veryfast", crf: 30 } }),
    film.render({ output: join(film.cacheDir, "2.mp4"), encoder: { preset: "veryfast", codec: "h265" } }),
    film.render({ output: join(film.cacheDir, "3.mp4") }, { fps: 25, frames: 34 }),
    film.render({ output: join(film.cacheDir, "4.mp4") }, { scale: 2 }),
  ];
  for (const r of await Promise.all(runs.map((x, i) => x.catch((e) => assert.fail(`run ${i}: ${e.message}`))))) assert.equal(r.frames.reused, 0);
});
