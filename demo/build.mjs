// Fills the demo film with measured results and renders it with FrameSpare.
// Frame maps and pictures come from the single 4K run, times from the three repeated rounds.
//   node demo/build.mjs      needs `npm run bench -- launch4k` first
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const load = (name) => JSON.parse(readFileSync(join(here, `../bench/results/${name}.json`), "utf8"));
const { rows } = load("launch4k");
const { summary } = load("launch4k-repeat");
const pick = (text) => rows.find((r) => r.label.includes(text));
const full = rows.find((r) => r.kind === "full");
const first = rows.find((r) => r.kind === "first");
const edits = rows.filter((r) => r.kind === "edit");
const atLeast = (name) => ({ share: 1 / summary[name].lowestIncludingEarlierRun, text: `at least ${Math.floor(summary[name].lowestIncludingEarlierRun)}x faster` });
const once = (r) => ({ share: r.seconds / full.seconds, text: `${r.speedup > 1 ? `${Math.floor(r.speedup)}x faster` : `${Math.round((r.seconds / full.seconds - 1) * 100)}% slower`}, one run` });
const edit = pick("Reword");
writeFileSync(
  join(here, "data.json"),
  `${JSON.stringify({
    full: { seconds: summary.full.median }, first: { map: first.map, total: first.map.at(-1)[1] },
    edit: { ...edit, seconds: summary.headline.median }, ripple: pick("2 s longer"),
    rows: [
      { label: "One headline reworded", ...atLeast("headline") },
      { label: "2 s inserted, the rest moved", ...atLeast("insertion") },
      { label: "Music replaced", ...once(pick("music")) },
      { label: "First render, nothing cached", ...once(first) },
      { label: "Background of every scene changed", ...once(pick("background")) },
    ],
  })}\n`,
);
const work = join(here, "../bench/work/launch4k");
const at = (edit.changed[0][0] + edit.changed.at(-1)[1]) / 2 / 30;
const still = (video, name) => execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(at), "-i", join(work, video), "-frames:v", "1", "-vf", "scale=1280:-1:flags=lanczos", join(here, name)]);
still("first.mp4", "before.png");
still(`edit${edits.indexOf(edit)}.mp4`, "after.png");
execFileSync(process.execPath, [join(here, "../dist/cli.js"), "render", here, "-o", join(here, "../docs/demo.mp4"), "--cache-dir", join(here, "../out/demo-cache"), "--workers", "4", "--crf", "20"], { stdio: "inherit" });
