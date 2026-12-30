// Writes docs/benchmarks.md and the table in README.md from bench/results/*.json, so that no number is typed by hand.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const load = (name) => (existsSync(join(here, "results", `${name}.json`)) ? JSON.parse(readFileSync(join(here, "results", `${name}.json`), "utf8")) : null);
const suites = ["launch4k", "launch", "remotion", "hyperframes", "uncacheable"].map(load).filter(Boolean);
const m = suites[0].machine;
const repeat = load("launch4k-repeat");
const validation = load("launch4k-validation");
// The raw results were recorded before the project was renamed.
const shown = (text) => text.replaceAll("RenderDelta", "FrameSpare");
const time = (s) => (s >= 60 ? `${Math.floor(Math.round(s) / 60)} min ${Math.round(s) % 60} s` : `${s.toFixed(1)} s`);
const claim = (name) => Math.floor(repeat.summary[name].lowestIncludingEarlierRun);
const single = (text) => suites[0].rows.find((r) => r.label.includes(text));
const percent = (r) => `${Math.round((1 / r.speedup - 1) * 100)}% slower`;
const peak = (name) => (Math.max(...repeat.rows.filter((r) => r.name === name).map((r) => r.monitor.peakPrivateMB)) / 1000).toFixed(1);
const clocks = repeat.rows.map((r) => r.monitor.avgClockPercent);
const names = { full: "Conventional full render", headline: "One headline reworded", insertion: "2 s inserted, everything after it moved" };
const table = (s) => {
  const lines = ["| | Time | Against the fastest full render | Frames drawn |", "| --- | ---: | ---: | ---: |"];
  for (const r of s.rows) {
    const against = r.kind === "full" && r.speedup === 1 ? "" : r.speedup >= 1.095 ? `**${r.speedup.toFixed(1)}x faster**` : r.speedup > 0.95 ? "about the same" : `${Math.round((1 / r.speedup - 1) * 100)}% slower`;
    lines.push(`| ${shown(r.label)}${r.identical || (s.suite === "launch4k" && validation.cleanComparisons.some((c) => c.identical && c.label === r.label)) ? " ✓" : ""} | ${r.seconds.toFixed(1)} s | ${against} | ${r.frames === undefined ? "all" : `${r.frames}${r.total ? ` of ${r.total}` : ""}`} |`);
  }
  const reasons = [...new Set(s.rows.flatMap((r) => [...(r.uncacheable ?? []), ...(r.notes ?? [])]))];
  const [full, first] = [s.rows.find((r) => r.kind === "full"), s.rows.find((r) => r.kind === "first")];
  return `## ${s.title}\n\n${s.workers} workers, CRF ${s.crf}, ${s.runs === 1 ? "one run" : `median of ${s.runs} runs`}, ${s.date}.\n\n${lines.join("\n")}\n\nFile size: ${full.megabytes.toFixed(1)} MB from the ${full.label.replace("Conventional", "conventional")}, ${first.megabytes.toFixed(1)} MB from FrameSpare.${reasons.length ? `\n\nReported by FrameSpare: ${reasons.map((r) => `"${r}"`).join("; ")}` : ""}\n`;
};
const quality = load("quality");
const qualityRows = (rows) => rows.map((r) => `| ${shown(r.label)} | ${r.vmaf.toFixed(2)} | ${r.vmafMin.toFixed(2)} | ${r.ssim.toFixed(5)} | ${r.megabytes.toFixed(1)} MB |`).join("\n");
writeFileSync(
  join(here, "../docs/benchmarks.md"),
  `# Benchmarks

Measured on one laptop: ${m.cpu}, ${m.threads} threads, ${Math.round((m.memoryGB * 1e9) / 2 ** 30)} GB of memory, Windows 11, Node ${m.node}. This file is generated from \`bench/results\` by \`node bench/report.mjs\`.

## The claim

> On our 60-second 4K demo film, re-rendering after a headline edit was at least ${claim("headline")}x faster than a conventional full render, and at least ${claim("insertion")}x faster after inserting two seconds. The files were byte-identical to renders from nothing.

${repeat.title}. ${repeat.workers} workers, CRF ${repeat.crf}, PNG capture. Three rounds in rotating order, with 30 s of rest before every render.

| | Median | Fastest to slowest | By medians | Lowest | Peak memory |
| --- | ---: | ---: | ---: | ---: | ---: |
${Object.entries(names).map(([name, label]) => { const s = repeat.summary[name]; return `| ${label} | ${s.median.toFixed(1)} s | ${s.min.toFixed(1)} to ${s.max.toFixed(1)} s | ${s.medianSpeedup ? `${s.medianSpeedup.toFixed(1)}x faster` : ""} | ${s.lowestSpeedup ? `${s.lowestIncludingEarlierRun.toFixed(1)}x faster` : ""} | ${peak(name)} GB |`; }).join("\n")}

"Lowest" divides the fastest full render by the slowest edit, and includes the single run further down. The claim is that number, rounded down.

### What this does and does not show

- **The baseline is ours.** The conventional full render is \`bench/conventional.mjs\`, a renderer written for this comparison. It is not a product. It uses the same browser, seeking, capture format, number of workers and CRF as FrameSpare, without the incremental part.
- **Nothing is claimed against Remotion or HyperFrames at 4K.** They were not measured at 4K. The only measurements against them are the short 1080p projects below.
- **One film, one laptop, Windows 11.** The film was made for this benchmark and has 12 separate scenes, which suits an incremental renderer. macOS and Linux have not been tested at all.
- **The spread is wide.** The laptop was in normal use. Its average CPU clock varied from ${Math.min(...clocks)}% to ${Math.max(...clocks)}% of base speed between renders, and other programs used up to ${Math.max(...repeat.rows.map((r) => r.monitor.avgOtherAppsCpuPercent))}% of the CPU on average. Three rounds are few.
- **It is about small edits.** A first render was ${percent(single("first render"))} than the baseline, and an edit to every scene ${percent(single("background"))} (one run each).
- **It needs more memory.** Full 4K renders with 4 workers peaked at ${(Math.max(...validation.resources.map((r) => r.peakPrivateMB)) / 1000).toFixed(1)} GB with FrameSpare, against ${peak("full")} GB for the baseline.
- **Files are slightly larger**, by ${((validation.quality[1].megabytes / validation.quality[0].megabytes - 1) * 100).toFixed(1)}% here.
- The clean renders that the edits were compared with were made once, before the three rounds. All rounds gave the same bytes.

## What is compared

- Every time is the wall time of a whole process, from start to finished file. Starting browsers, bundling, analysis, sound and joining are included.
- The **conventional full render** (\`bench/conventional.mjs\`) uses the same browser build and flags, the same seeking, the same PNG capture and the same number of workers as FrameSpare. It leaves out fingerprints and segments, and encodes one continuous stream that may use every thread. It is meant to be a hard baseline, but it is our own code.
- For Remotion and HyperFrames the baseline is the tool's own renderer with the same number of workers and the same CRF. The encoders are set up differently, so the files are not the same size, and their quality was not compared. These are short projects at 1080p.
- Each edit starts from the original project and a cache that holds only the original render.
- ✓ marks edits whose file was also compared with a render from nothing, and had the same bytes.
- Browser, FFmpeg and file caches of the operating system are warm in every row. The laptop was in normal use, not specially prepared. The tables below are single runs, unlike the one above. In the repeated test, the same render varied by up to ${Math.round(Math.max(...Object.values(repeat.summary).map((s) => (s.max - s.min) / s.median)) * 100)}% of its median, so read these as an indication.
- The raw results were recorded under the project's earlier working name, RenderDelta. After the rename, a render of the launch film at 480x270 gave the same bytes as before it.
- Everything here was measured with FrameSpare 0.1.0. Version 0.1.1 only changes how it waits for pages that are on a virtual clock. The launch film is not rendered that way.

${suites.map(table).join("\n")}
${
  quality
    ? `## Quality

Each file against lossless frames from the same pipeline, at 4K:

| | VMAF, mean | VMAF, worst frame | SSIM | Size |
| --- | ---: | ---: | ---: | ---: |
${qualityRows(validation.quality)}

And at 1080p:

| | VMAF, mean | VMAF, worst frame | SSIM | Size |
| --- | ---: | ---: | ---: | ---: |
${qualityRows(quality.rows)}

Cached segments are copied, never encoded again, so the hundredth revision has the quality of the first.
`
    : ""
}
## Where the time goes

An incremental render has a floor: starting the browsers and fingerprinting every frame. That cost hardly depends on resolution, while drawing does. So the gain is largest for high resolutions, long videos and small edits, and smallest for short, simple, small videos. An edit that changes every frame gains nothing and pays for the analysis.

## Run them yourself

\`\`\`
npm install && npm run build
npm --prefix examples/remotion install
npm --prefix examples/hyperframes install
npm run bench                 # everything at 1080p, roughly 10 minutes
npm run bench -- launch4k     # the 4K film once, roughly half an hour of full load
node bench/repeat.mjs         # the claim: three rounds at 4K, roughly 45 minutes of full load
node bench/quality.mjs        # after the launch suite
node bench/report.mjs         # writes this page from bench/results
\`\`\`

4K with 4 workers needs about 9 GB of free memory and 2 GB of disk. To check the scripts first, \`node bench/repeat.mjs --rounds 1 --rest 0 --scale 0.25\` takes a few minutes. On Windows, \`powershell -ExecutionPolicy Bypass -File bench/monitor.ps1 bench/repeat.mjs\` records memory, temperature and CPU clock, and stops the benchmark when the computer runs short of something.

## Raw data

Everything on this page comes from [\`bench/results\`](https://github.com/Michalogene/framespare/tree/HEAD/bench/results):

- \`launch4k-repeat.json\`: the three rounds, with times, SHA-256 of every file, memory, clock and temperature
- \`launch4k-repeat-samples.csv\`: the samples behind them, about one every 6 s
- \`launch4k.json\` and \`launch4k-validation.json\`: the single 4K run, comparisons with clean renders, and quality
- \`launch.json\`, \`remotion.json\`, \`hyperframes.json\`, \`uncacheable.json\`, \`quality.json\`: the runs at 1080p

The three rounds were run with an earlier copy of \`bench/repeat.mjs\` that took the cache and the clean renders from the single 4K run instead of making its own. The commands and settings are the same. The quality figures at 4K were measured like those of \`bench/quality.mjs\`, with \`--scale 2\` added to both renders.
`,
);

// The claim and the table at the top of the README.
const readme = join(here, "../README.md");
const row = (label, r) => `| ${label} | ${time(r.seconds)} | ${r.speedup > 1 ? `${Math.floor(r.speedup)}x faster` : percent(r)} |`;
const block = `**On our 60-second 4K demo film, re-rendering after a headline edit was at least ${claim("headline")}x faster than a conventional full render, and at least ${claim("insertion")}x faster after inserting two seconds.** The files were byte-identical to renders from nothing.

| 60 s, 3840x2160, 30 fps, three rounds | Median | Fastest to slowest | Against a full render |
| --- | ---: | ---: | ---: |
${Object.entries(names).map(([name, label]) => { const t = repeat.summary[name]; return `| ${label} | ${time(t.median)} | ${time(t.min)} to ${time(t.max)} | ${name === "full" ? "" : `**at least ${claim(name)}x faster**`} |`; }).join("\n")}

| Same film, one run each | Time | Against a ${time(suites[0].rows[0].seconds)} full render |
| --- | ---: | ---: |
${[row("Music replaced", single("music")), row("First render, nothing cached", single("first render")), row("Background of every scene changed", single("background"))].join("\n")}

**What we compared with.** The conventional full render is our own baseline ([\`bench/conventional.mjs\`](https://github.com/Michalogene/framespare/blob/HEAD/bench/conventional.mjs)): the same browser, capture format, 4 workers and CRF 18, without the incremental part. We have not measured Remotion or HyperFrames at 4K and make no claim about them there. This is one film, made for the benchmark, on one Windows laptop (${m.cpu}). Small edits gain; first renders and edits to every frame do not. [Method, limits, raw data and how to repeat it](docs/benchmarks.md).`;
writeFileSync(readme, readFileSync(readme, "utf8").replace(/(<!-- numbers:start -->\n)[\s\S]*?(<!-- numbers:end -->)/, (_, a, b) => `${a}${block}\n${b}`));
