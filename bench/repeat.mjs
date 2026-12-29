// The repeated 4K comparison behind the numbers in the README: a conventional full render, a headline edit and
// a 2 s insertion, several rounds in rotating order. Edits start from a cache that holds only the original film.
// Every edit is compared with a render from nothing.
//   node bench/repeat.mjs [--rounds 3] [--rest 30] [--scale 2] [--workers 4]
// At the default settings this takes about 45 minutes of full load. Close other programs first.
// Results go to bench/work/repeat/results.json. bench/monitor.ps1 can watch memory, heat and disk (Windows).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values: v } = parseArgs({ options: { rounds: { type: "string", default: "3" }, rest: { type: "string", default: "30" }, scale: { type: "string", default: "2" }, workers: { type: "string", default: "4" } } });
const root = join(here, "work/repeat"), project = join(root, "project"), warm = join(root, "warm"), cache = join(root, "cache");
const settings = ["--workers", v.workers, "--crf", "18", "--scale", v.scale];
const sha = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

const node = (args) =>
  new Promise((ok, no) => {
    const started = performance.now();
    const child = spawn(process.execPath, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
    child.on("close", (code) => (code ? no(new Error(`${args.join(" ")}\n${out.slice(-2000)}${err}`)) : ok({ seconds: (performance.now() - started) / 1000, out })));
  });
const framespare = (output, ...extra) => node([join(here, "../dist/cli.js"), "render", project, "-o", output, "--json", ...settings, ...extra]);
const reset = (change) => {
  rmSync(project, { recursive: true, force: true });
  cpSync(join(here, "launch"), project, { recursive: true });
  if (!change) return;
  const path = join(project, "film.json"), film = JSON.parse(readFileSync(path, "utf8"));
  change(film);
  writeFileSync(path, JSON.stringify(film, null, 2));
};
const edits = {
  headline: (film) => (film.scenes[4].title = "forecast accuracy at 96 hours"),
  insertion: (film) => (film.scenes[1].seconds += 2),
};

rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
console.log("Filling the cache with the original film, and rendering each edit from nothing for comparison (not timed)");
reset();
await framespare(join(root, "first.mp4"), "--cache-dir", warm);
const expected = {};
for (const [name, change] of Object.entries(edits)) {
  reset(change);
  await framespare(join(root, `${name}-clean.mp4`), "--cache", "off");
  expected[name] = sha(join(root, `${name}-clean.mp4`));
}

const names = ["full", "headline", "insertion"];
const rows = [];
for (let round = 1; round <= Number(v.rounds); round++) {
  for (const i of names.keys()) {
    const name = names[(i + round - 1) % names.length], output = join(root, `r${round}-${name}.mp4`);
    reset(edits[name]);
    rmSync(cache, { recursive: true, force: true });
    cpSync(warm, cache, { recursive: true });
    await new Promise((ok) => setTimeout(ok, Number(v.rest) * 1000));
    const { seconds, out } = name === "full" ? await node([join(here, "conventional.mjs"), project, output, ...settings]) : await framespare(output, "--cache-dir", cache);
    const sha256 = sha(output);
    expected.full ??= sha256;
    const row = { round, name, seconds: Math.round(seconds * 100) / 100, frames: name === "full" ? undefined : JSON.parse(out).capturedFrames, sha256, identical: sha256 === expected[name] };
    rows.push(row);
    console.log(`round ${round}  ${name.padEnd(9)} ${seconds.toFixed(1).padStart(6)} s  ${row.identical ? "same bytes as expected" : "DIFFERS"}`);
    writeFileSync(join(root, "results.json"), `${JSON.stringify({ workers: Number(v.workers), crf: 18, scale: Number(v.scale), cpu: cpus()[0].model.trim(), rows }, null, 1)}\n`);
    if (!row.identical) throw new Error(`${output} is not the file it should be`);
    rmSync(output);
  }
}
const times = (name) => rows.filter((r) => r.name === name).map((r) => r.seconds).sort((a, b) => a - b);
const median = (list) => (list[(list.length - 1) >> 1] + list[list.length >> 1]) / 2;
const full = times("full");
for (const name of names) {
  const t = times(name);
  console.log(`${name.padEnd(9)} median ${median(t).toFixed(1)} s, ${t[0].toFixed(1)} to ${t.at(-1).toFixed(1)} s${name === "full" ? "" : `, ${(median(full) / median(t)).toFixed(1)}x faster by medians, at least ${(full[0] / t.at(-1)).toFixed(1)}x`}`);
}
