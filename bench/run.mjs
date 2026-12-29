// Benchmarks. Every number is the wall time of a whole process, from start to finished file.
//   npm run bench                      launch film at 1080p, Remotion, HyperFrames, and cases that cannot be cached
//   npm run bench -- launch            one suite: launch | remotion | hyperframes | uncacheable | launch4k
//   npm run bench -- launch4k          the launch film at 3840x2160. Takes many minutes and all of the CPU
// Options: --workers <n>  --runs <n> (median of n)  --verify (compare every edit with a clean render)
// Maps of drawn and reused segments, and the hashes of the files, are kept in bench/results/*.json.
import { spawn } from "node:child_process";
import { cpSync, lstatSync, mkdirSync, readFileSync, rmSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const work = join(here, "work");
const cli = join(repo, "dist/cli.js");
const { values: v, positionals } = parseArgs({ allowPositionals: true, options: { workers: { type: "string" }, runs: { type: "string", default: "1" }, verify: { type: "boolean" } } });
const CRF = "18";
const runs = Number(v.runs);

function node(args, cwd = repo) {
  return new Promise((ok, no) => {
    const started = performance.now();
    const child = spawn(process.execPath, args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err = (err + d).slice(-3000)));
    child.on("close", (code) => (code ? no(new Error(`${args.join(" ")}\n${out.slice(-2000)}${err}`)) : ok({ seconds: (performance.now() - started) / 1000, out })));
  });
}
const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
const round = (x) => Math.round(x * 100) / 100;
const mb = (path) => round(statSync(path).size / 1e6);
const edit = (path, change) => writeFileSync(path, change(readFileSync(path, "utf8")));
const editFilm = (change) => (dir) =>
  edit(join(dir, "film.json"), (text) => {
    const film = JSON.parse(text);
    change(film);
    return JSON.stringify(film, null, 2);
  });

function tone(path, notes) {
  const chord = notes.map((f, i) => `0.09*sin(2*PI*${f}*t)*(0.6+0.4*sin(2*PI*t/${7 + i * 2}))`).join("+");
  return new Promise((ok, no) => spawn("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `aevalsrc=${chord}:s=48000:d=60`, "-af", "afade=in:d=2,afade=out:st=57:d=3", path]).on("close", (c) => (c ? no(new Error("ffmpeg")) : ok())));
}

const launchEdits = [
  ["Nothing changed", () => {}],
  ["Reword one headline (5.4 s scene)", editFilm((f) => (f.scenes[4].title = "forecast accuracy at 96 hours"))],
  ["Recolour one scene", editFilm((f) => ((f.scenes[2].accent = "#fef08a"), (f.scenes[2].accent2 = "#eab308")))],
  ["Make the second scene 2 s longer, moving everything after it", editFilm((f) => (f.scenes[1].seconds += 2))],
  ["Swap two neighbouring scenes", editFilm((f) => ([f.scenes[7], f.scenes[8]] = [f.scenes[8], f.scenes[7]]))],
  ["Replace the music", async (dir) => (await tone(join(dir, "bed2.wav"), [98, 147, 196, 247]), editFilm((f) => (f.audio = "bed2.wav"))(dir))],
  ["Change the background colour of every scene", (dir) => edit(join(dir, "film.css"), (c) => c.replace("--ink: #060a16", "--ink: #0a0616"))],
];
const seedGrain = (dir) =>
  edit(join(dir, "film.js"), (js) => js.replace("seek(n); const g", "seek(n); let r = n + 1; const next = () => ((r = (r * 48271) % 2147483647), r / 2147483647); const g").replace("Math.random() * 255", "next() * 255"));
const page = (extra) => ({
  prepare: (dir) => cpSync(join(here, "launch"), dir, { recursive: true }),
  target: (dir) => [dir],
  baselines: [["Conventional full render", (dir, out, w) => node([join(here, "conventional.mjs"), dir, out, "--workers", w, "--crf", CRF, ...(extra.scale ? ["--scale", extra.scale] : [])])]],
  args: extra.scale ? ["--scale", extra.scale] : [],
  edits: launchEdits,
  ...extra,
});
/** Deletes a work folder. Borrowed node_modules are unlinked first, so that nothing can follow the link. */
function wipe(root) {
  for (const l of [join(root, "node_modules"), join(root, "project/node_modules")]) {
    if (!lstatSync(l, { throwIfNoEntry: false })) continue;
    if (process.platform === "win32") rmdirSync(l);
    else unlinkSync(l);
  }
  rmSync(root, { recursive: true, force: true });
}
const link = (name, dir) => symlinkSync(join(repo, "examples", name, "node_modules"), join(dir, "node_modules"), "junction");

const suites = {
  launch: page({ title: "Launch film, 60 s, 1920x1080, 30 fps", workers: "4" }),
  launch4k: page({ title: "Launch film, 60 s, 3840x2160, 30 fps", workers: "4", scale: "2", edits: launchEdits.filter((_, i) => i !== 2) }),
  uncacheable: page({
    title: "Launch film cut to 15 s, with film grain that cannot be proven repeatable",
    workers: "4",
    prepare: async (dir) => {
      suites.launch.prepare(dir);
      editFilm((f) => (f.scenes = f.scenes.slice(0, 3)))(dir);
      edit(join(dir, "film.js"), (js) => `${js}
const grain = el(stage, "canvas"); grain.width = 480; grain.height = 270; grain.style.cssText = "position:absolute;inset:0;width:100%;height:100%;opacity:.08";
const seek = window.framespare.seek;
window.framespare.seek = (n) => { seek(n); const g = grain.getContext("2d"), d = g.createImageData(480, 270); for (let i = 0; i < d.data.length; i += 4) d.data[i] = d.data[i+1] = d.data[i+2] = Math.random() * 255, d.data[i+3] = 255; g.putImageData(d, 0, 0); };`);
    },
    edits: [
      ["Nothing changed, but every frame has new random grain", () => {}],
      ["Same film with seeded grain (the fix), then one headline reworded", (dir) => (seedGrain(dir), editFilm((f) => (f.scenes[1].title = "14,900 buoys"))(dir)), seedGrain],
    ],
  }),
  remotion: {
    title: "Remotion project, 14.4 s, 1920x1080, 30 fps, JPEG capture",
    workers: "4",
    prepare(dir) {
      for (const f of ["package.json", "src", "public"]) cpSync(join(repo, "examples/remotion", f), join(dir, f), { recursive: true });
      link("remotion", dir);
    },
    target: (dir) => [join(dir, "src/index.tsx"), "--composition", "Film"],
    baselines: [["remotion render", async (dir, out, w) => {
      const { findBrowser } = await import("../dist/browser.js");
      return node([join(dir, "node_modules/@remotion/cli/remotion-cli.js"), "render", "src/index.tsx", "Film", out, `--concurrency=${w}`, `--crf=${CRF}`, "--x264-preset=medium", `--browser-executable=${findBrowser()}`, "--log=error"], dir);
    }]],
    args: ["--capture", "jpeg"],
    edits: [
      ["Nothing changed", () => {}],
      ["Reword one headline", editSrc("Equal inputs, equal pixels", "Same inputs, same pixels")],
      ["Change the music volume", (dir) => edit(join(dir, "src/index.tsx"), (t) => t.replace("volume={0.5}", "volume={0.4}"))],
      ["Change a spring used by every scene", (dir) => edit(join(dir, "src/index.tsx"), (t) => t.replace("damping: 16", "damping: 15"))],
    ],
  },
  hyperframes: {
    title: "HyperFrames project, 12 s, 1920x1080, 30 fps, JPEG capture",
    workers: "4",
    prepare(dir) {
      cpSync(join(repo, "examples/hyperframes/index.html"), join(dir, "index.html"));
      cpSync(join(repo, "examples/hyperframes/node_modules/gsap/dist/gsap.min.js"), join(dir, "gsap.min.js"));
      edit(join(dir, "index.html"), (t) => t.replace("node_modules/gsap/dist/", ""));
      link("hyperframes", dir);
    },
    target: (dir) => [dir],
    baselines: [["HyperFrames render", (dir, out, w) => node([join(here, "hyperframes.mjs"), dir, out, w, CRF])]],
    args: ["--capture", "jpeg"],
    edits: [
      ["Nothing changed", () => {}],
      ["Reword one headline", (dir) => edit(join(dir, "index.html"), (t) => t.replace("Segments, reused", "Segments, kept"))],
      ["Change a font size used by every scene", (dir) => edit(join(dir, "index.html"), (t) => t.replace("font-size: 130px", "font-size: 128px"))],
    ],
  },
};
function editSrc(from, to) {
  return (dir) => edit(join(dir, "src/film.json"), (t) => t.replace(from, to));
}

async function suite(name) {
  const s = suites[name];
  const workers = v.workers ?? s.workers;
  const root = join(work, name);
  wipe(root);
  const fresh = async (label) => {
    const dir = join(root, label);
    mkdirSync(dir, { recursive: true });
    await s.prepare(dir);
    return dir;
  };
  const project = join(root, "project");
  const reset = async () => {
    // The same path every time, as when a person edits a project in place.
    wipe(project);
    return fresh("project");
  };
  const out = (label) => join(root, `${label}.mp4`);
  const render = async (cache, output, extra = []) => {
    const { seconds, out: text } = await node([cli, "render", ...s.target(project), "-o", output, "--json", "--cache-dir", cache, "--workers", workers, "--crf", CRF, ...s.args, ...extra]);
    return { seconds, report: JSON.parse(text) };
  };
  const rows = [];
  const add = (row) => {
    rows.push(row);
    console.log(`${row.seconds.toFixed(1).padStart(7)} s  ${row.frames === undefined ? "" : `${String(row.frames).padStart(5)} frames drawn  `}${row.label}${row.identical === undefined ? "" : row.identical ? "  [equals a clean render]" : "  [DIFFERS]"}`);
  };
  console.log(`\n${s.title} (${workers} workers, CRF ${CRF})`);
  await reset();
  for (const [i, [label, run]] of s.baselines.entries()) {
    const times = [];
    for (let r = 0; r < runs; r++) times.push((await run(project, out(`full${i}`), workers)).seconds);
    add({ label, kind: "full", seconds: round(median(times)), megabytes: mb(out(`full${i}`)) });
  }
  const colds = [];
  let first;
  for (let r = 0; r < runs; r++) {
    rmSync(join(root, "cache"), { recursive: true, force: true });
    first = await render(join(root, "cache"), out("first"));
    colds.push(first.seconds);
  }
  add({ label: "FrameSpare, first render", kind: "first", seconds: round(median(colds)), megabytes: mb(out("first")), frames: first.report.capturedFrames, phases: first.report.milliseconds, map: first.report.segments.map((x) => [x.from, x.to, x.status]) });
  for (const [i, [label, change, base]] of s.edits.entries()) {
    const times = [];
    let last;
    for (let r = 0; r < runs; r++) {
      const cache = join(root, `cache-${i}`);
      rmSync(cache, { recursive: true, force: true });
      await reset();
      if (base) {
        await base(project);
        await render(cache, out(`edit${i}`));
        await reset();
      } else cpSync(join(root, "cache"), cache, { recursive: true });
      await change(project);
      last = await render(cache, out(`edit${i}`));
      times.push(last.seconds);
      rmSync(cache, { recursive: true, force: true });
    }
    const row = { label, kind: "edit", seconds: round(median(times)), frames: last.report.capturedFrames, total: last.report.frames.total, segments: [last.report.segments.filter((x) => x.status === "rendered" || x.status === "uncacheable").length, last.report.segments.length], phases: last.report.milliseconds, audio: last.report.audio, mode: last.report.mode, map: last.report.segments.map((x) => [x.from, x.to, x.status]), changed: last.report.changedRanges, sha256: last.report.sha256, uncacheable: last.report.uncacheable.map((u) => u.reason), notes: last.report.notes };
    if ((v.verify || (name === "launch4k" && i === 1)) && !row.uncacheable.length) row.identical = (await render(join(root, "none"), out("clean"), ["--cache", "off"])).report.sha256 === last.report.sha256;
    add(row);
  }
  const full = Math.min(...rows.filter((r) => r.kind === "full").map((r) => r.seconds));
  for (const r of rows) r.speedup = round(full / r.seconds);
  const result = { suite: name, title: s.title, workers: Number(workers), crf: Number(CRF), runs, date: new Date().toISOString().slice(0, 10), machine: { cpu: cpus()[0].model.trim(), threads: cpus().length, memoryGB: Math.round(totalmem() / 1e9), platform: process.platform, node: process.version }, rows };
  mkdirSync(join(here, "results"), { recursive: true });
  writeFileSync(join(here, "results", `${name}.json`), `${JSON.stringify(result, null, 1).replace(/\[\s+(\d+),\s+(\d+)(,\s+"\w+")?\s+\]/g, (_, a, b, c) => `[${a}, ${b}${c ? c.replace(/\s+/g, " ") : ""}]`)}\n`);
}

for (const name of positionals.length ? positionals : ["launch", "remotion", "hyperframes", "uncacheable"]) {
  if (!suites[name]) throw new Error(`Unknown suite ${name}. Choose from ${Object.keys(suites).join(", ")}`);
  await suite(name);
}
