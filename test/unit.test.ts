import assert from "node:assert/strict";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Cache } from "../src/cache.ts";
import { detectAdapter, openTarget } from "../src/open.ts";
import { limitsFor, segmentFrames } from "../src/segment.ts";
import { canonical, parseFps, toRanges } from "../src/util.ts";
import { fixture, rng, tempDir } from "./helpers.ts";

const limits = limitsFor(30);
const frames = (n: number, seed: number) => Array.from({ length: n }, (_, i) => `${seed}:${i}`);
const contents = (hashes: string[]) => segmentFrames(hashes, limits).map((s) => hashes.slice(s.from, s.to).join());

test("segments cover every frame once, within the limits", () => {
  const random = rng(1);
  for (let round = 0; round < 200; round++) {
    // Mixes moving stretches with still holds.
    const hashes = Array.from({ length: 1 + Math.floor(random() * 400) }, (_, i) => (random() < 0.5 ? `${round}:${i}` : "still"));
    const segments = segmentFrames(hashes, limits);
    assert.equal(segments[0]!.from, 0);
    assert.equal(segments.at(-1)!.to, hashes.length);
    segments.forEach((s, i) => {
      if (i) assert.equal(s.from, segments[i - 1]!.to);
      assert.ok(s.to - s.from <= limits.max);
      if (i < segments.length - 1) assert.ok(s.to - s.from >= limits.min);
    });
  }
  assert.deepEqual(segmentFrames([], limits), []);
});

test("after an insertion, a deletion or a change, the cuts line up again", () => {
  const random = rng(2);
  let lost = 0;
  const rounds = 200;
  for (let round = 0; round < rounds; round++) {
    const before = frames(1800, round);
    const at = Math.floor(random() * 1700);
    const size = Math.floor(random() * 90);
    const after = [...before.slice(0, at), ...frames(size, -round - 1), ...before.slice(at + (round % 3 ? 0 : size))];
    const old = new Set(contents(before));
    lost += contents(after).filter((c) => !old.has(c)).length;
  }
  // 1,800 frames make about 60 segments. An edit of up to 90 frames costs its own segments and a few around them.
  assert.ok(lost / rounds < 6, `an edit costs ${lost / rounds} segments on average`);
});

test("canonical text does not depend on key order, and keeps different values apart", () => {
  assert.equal(canonical({ b: 1, a: [1, { d: 1, c: 2 }] }), canonical({ a: [1, { c: 2, d: 1 }], b: 1 }));
  assert.notEqual(canonical({ a: "1" }), canonical({ a: 1 }));
  assert.notEqual(canonical([["a"], "b"]), canonical([["a", "b"]]));
  assert.equal(canonical({ a: undefined }), "{}");
});

test("frame rates and ranges", () => {
  assert.deepEqual(parseFps("29.97"), { num: 30000, den: 1001 });
  assert.deepEqual(parseFps("24000/1001"), { num: 24000, den: 1001 });
  assert.deepEqual(parseFps(60), { num: 60, den: 1 });
  for (const bad of ["0", "-1", "x", "30/0"]) assert.throws(() => parseFps(bad), /Invalid frame rate/);
  assert.deepEqual(toRanges([0, 1, 2, 5, 7, 8]), [[0, 3], [5, 6], [7, 9]]);
  assert.deepEqual(toRanges([]), []);
});

test("cache: damage is noticed, pruning drops the least recently used", async () => {
  using tmp = tempDir();
  const cache = new Cache(tmp.dir);
  const store = async (key: string, text: string) => {
    const path = cache.temp(".bin");
    writeFileSync(path, text);
    return cache.put("segments", key, path, { n: text.length });
  };
  const a = await store("aa11", "first");
  await store("bb22", "second");
  assert.equal((await cache.get("segments", "aa11"))!.meta.n, 5);
  assert.equal(await cache.get("segments", "cc33"), null);
  appendFileSync(a.path, "!");
  assert.equal(await cache.get("segments", "aa11"), null);
  assert.equal(existsSync(a.path), false);

  await store("aa11", "first");
  await new Promise((ok) => setTimeout(ok, 20));
  await cache.get("segments", "bb22");
  assert.deepEqual(cache.prune(6), { removed: 1, freed: 5 });
  assert.ok(await cache.get("segments", "bb22"));
  assert.deepEqual(cache.prune(0), { removed: 1, freed: 6 });
  assert.equal(cache.stats().entries, 0);
});

test("adapters are detected, and options they would ignore are refused", async () => {
  assert.equal(detectAdapter({ target: fixture("basic") }), "page");
  assert.equal(detectAdapter({ target: "https://example.com" }), "page");
  assert.equal(detectAdapter({ target: "", command: ["python", "x.py"] }), "process");
  assert.equal(detectAdapter({ target: join(fixture("process"), "renderer.mjs"), composition: "Film" }), "remotion");
  assert.throws(() => detectAdapter({ target: "missing.html" }), /does not exist/);
  await assert.rejects(openTarget({ target: "", command: ["x"], scale: 2 }), /no option scale/);
  await assert.rejects(openTarget({ target: fixture("basic"), colour: "red" } as never), /no option colour/);
});
