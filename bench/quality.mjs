// Compares the conventional and the FrameSpare file of the 1080p launch film with a lossless encode of its frames.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "work/launch");
const run = (file, args) => {
  const r = spawnSync(file, args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status) throw new Error(r.stderr.slice(-2000));
};
// "first.mp4" shows the original film. Put the project back into that state for the reference.
writeFileSync(join(dir, "project/film.json"), readFileSync(join(here, "launch/film.json")));
writeFileSync(join(dir, "project/film.css"), readFileSync(join(here, "launch/film.css")));
// Each file is compared with lossless frames from its own pipeline, so that only the encoding is measured.
const rows = [
  ["Conventional full render", "full0.mp4", [join(here, "conventional.mjs"), "project", "lossless.mp4", "--crf", "0", "--preset", "ultrafast"]],
  ["FrameSpare", "first.mp4", [join(here, "../dist/cli.js"), "render", "project", "-o", "lossless.mp4", "--cache", "off", "--workers", "4", "--crf", "0", "--preset", "ultrafast"]],
].map(([label, file, reference]) => {
  run(process.execPath, reference);
  run("ffmpeg", ["-v", "error", "-i", file, "-i", "lossless.mp4", "-lavfi", "[0:v][1:v]libvmaf=n_threads=12:feature=name=float_ssim:log_fmt=json:log_path=vmaf.json", "-f", "null", "-"]);
  const { pooled_metrics: p } = JSON.parse(readFileSync(join(dir, "vmaf.json"), "utf8"));
  return { label, vmaf: p.vmaf.mean, vmafMin: p.vmaf.min, ssim: p.float_ssim.mean, megabytes: statSync(join(dir, file)).size / 1e6 };
});
rmSync(join(dir, "lossless.mp4"));
writeFileSync(join(here, "results/quality.json"), `${JSON.stringify({ rows }, null, 1)}\n`);
console.table(rows);
