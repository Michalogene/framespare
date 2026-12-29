#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Browser, findBrowser } from "./browser.ts";
import { Cache } from "./cache.ts";
import { ffmpegVersion } from "./encode.ts";
import { Engine } from "./engine.ts";
import { serveMcp } from "./mcp.ts";
import { detectAdapter, openTarget, renderTarget, verifyTarget, type Adapter, type TargetOptions } from "./open.ts";
import type { PageContract } from "./sources/page.ts";
import type { CacheMode, Codec, ProgressEvent, RenderOptions, RenderPlan } from "./types.ts";
import { FrameSpareError } from "./util.ts";

const HELP = `framespare - incremental rendering for code-generated video

  framespare render <target> -o out.mp4   render, reusing every segment whose frames are unchanged
  framespare plan <target>                show what a render would do, without rendering
  framespare verify <target> -o out.mp4   render, then render from nothing and compare every frame
  framespare cache <stats|prune|clear>    inspect or shrink the cache
  framespare doctor                       check the browser and FFmpeg
  framespare mcp                          serve the same commands to an agent over MCP (stdio)

Target
  An HTML file or folder, a URL, a HyperFrames folder, or a Remotion entry file with --composition.
  A renderer in another language: framespare render -o out.mp4 -- python renderer.py

  --adapter <name>       auto | page | remotion | hyperframes | process
  --composition <id>     Remotion composition
  --props <json|file>    Remotion input props or HyperFrames variables
  --fps, --width, --height, --duration <seconds>, --scale
                         for pages that do not declare them
  --contract <name>      auto | framespare | hyperframes | cinetic | css
  --audio <file>         add a sound track (repeatable)
  --transparent          keep the alpha channel (needs --codec prores4444)
  --preserve-webgl       force preserveDrawingBuffer, so that WebGL frames can be reused
  --virtual-clock        make Date and requestAnimationFrame follow the frame number
  --seed-random          make Math.random() repeatable, so that frames which use it can be reused
  --capture <format>     png (default, lossless) | jpeg (about twice as fast, quality 100)

Output
  -o, --output <file>
  --codec <name>         h264 (default) | h265 | prores | prores4444
  --crf <n>              default 18 for h264, 20 for h265
  --preset <name>        default medium
  --segment <seconds>    average segment length, default 1

Engine
  --workers <n>          browser pages in parallel; default depends on free memory
  --cache-dir <dir>      default .framespare
  --cache <mode>         use | refresh (re-render and store again) | off
  --mode <name>          auto | pure | ordered
  --max-size <GB>        for cache prune, default 5
  --json                 print one JSON object to stdout and nothing else

Exit codes: 0 success, 1 failure, 2 wrong usage, 3 verify found a difference.
`;

const usage = (message: string): never => {
  throw new FrameSpareError("USAGE", message);
};
const number = (value: string | undefined, name: string): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : usage(`--${name} needs a positive number, got "${value}"`);
};
const oneOf = <T extends string>(value: string | undefined, name: string, allowed: readonly T[]): T | undefined =>
  value === undefined || allowed.includes(value as T) ? (value as T | undefined) : usage(`--${name} must be one of ${allowed.join(", ")}`);

function describe(plan: RenderPlan): string {
  const list = (r: [number, number][]) => (r.length > 6 ? `${r.slice(0, 6).map(([a, b]) => `${a}-${b - 1}`).join(", ")} and ${r.length - 6} more` : r.map(([a, b]) => `${a}-${b - 1}`).join(", ") || "none");
  const { frames: f } = plan;
  const lines = [
    `frames      ${f.total} at ${plan.info.width}x${plan.info.height}`,
    `reused      ${f.reused} (${((100 * f.reused) / f.total).toFixed(1)}%)`,
    ...(f.repeated ? [`repeated    ${f.repeated} (identical to other parts of this video)`] : []),
    `rendered    ${f.toRender} in ${plan.segments.filter((s) => s.status === "rendered" || s.status === "uncacheable").length} of ${plan.segments.length} segments: ${list(plan.renderRanges)}`,
  ];
  if (plan.changedRanges) lines.push(`changed     ${list(plan.changedRanges)}`);
  for (const u of plan.uncacheable) lines.push(`uncacheable ${list(u.ranges)}: ${u.reason}`);
  for (const n of plan.notes) lines.push(`note        ${n}`);
  return lines.join("\n");
}

async function main(argv: string[]): Promise<number> {
  const split = argv.indexOf("--");
  const command = split < 0 ? undefined : argv.slice(split + 1);
  const { values: v, positionals } = parseArgs({
    args: split < 0 ? argv : argv.slice(0, split),
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o" }, adapter: { type: "string" }, composition: { type: "string" }, props: { type: "string" },
      fps: { type: "string" }, width: { type: "string" }, height: { type: "string" }, duration: { type: "string" }, scale: { type: "string" },
      contract: { type: "string" }, audio: { type: "string", multiple: true }, transparent: { type: "boolean" }, "preserve-webgl": { type: "boolean" },
      "virtual-clock": { type: "boolean" }, "seed-random": { type: "boolean" }, capture: { type: "string" }, codec: { type: "string" }, crf: { type: "string" }, preset: { type: "string" }, segment: { type: "string" },
      workers: { type: "string" }, "cache-dir": { type: "string" }, cache: { type: "string" }, mode: { type: "string" }, "max-size": { type: "string" },
      browser: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean" },
    },
  });
  const [name, target] = positionals;
  const print = (value: unknown, text: string) => process.stdout.write(v.json ? `${JSON.stringify(value)}\n` : `${text}\n`);
  if (v.version) return print({ version: packageVersion() }, packageVersion()), 0;
  if (v.help || !name) return process.stdout.write(HELP), 0;

  const cacheDir = resolve(v["cache-dir"] ?? ".framespare");
  if (name === "mcp") return serveMcp(), new Promise<number>(() => {});
  if (name === "doctor") {
    const path = findBrowser(v.browser);
    const browser = await Browser.launch({ executable: path });
    const version = browser.version;
    await browser.close();
    const report = { ok: true, node: process.version, browser: { path, version }, ffmpeg: await ffmpegVersion(), cache: new Cache(cacheDir).stats() };
    return print(report, `node     ${report.node}\nbrowser  ${version}\n         ${path}\nffmpeg   ${report.ffmpeg.split(" | ")[0]}\ncache    ${report.cache.dir}`), 0;
  }
  if (name === "cache") {
    const cache = new Cache(cacheDir);
    if (target === "stats") {
      const s = cache.stats();
      return print(s, `${s.entries} entries, ${(s.bytes / 1e6).toFixed(1)} MB in ${s.dir}`), 0;
    }
    if (target === "prune" || target === "clear") {
      const r = cache.prune(target === "clear" ? 0 : (number(v["max-size"], "max-size") ?? 5) * 1e9);
      return print(r, `removed ${r.removed} entries, ${(r.freed / 1e6).toFixed(1)} MB`), 0;
    }
    usage("cache needs stats, prune or clear");
  }
  if (!["render", "plan", "verify"].includes(name)) usage(`Unknown command "${name}". Run framespare --help.`);
  if (!target && !command) usage(`${name} needs a target`);

  let props: Record<string, unknown> | undefined;
  if (v.props) {
    try {
      props = JSON.parse(v.props.trim().startsWith("{") ? v.props : readFileSync(v.props, "utf8"));
    } catch (e) {
      usage(`--props is neither JSON nor a JSON file: ${(e as Error).message}`);
    }
  }
  const project: TargetOptions = {
    target: target ?? "", command, props, composition: v.composition, fps: v.fps, browser: v.browser,
    adapter: oneOf<Adapter>(v.adapter, "adapter", ["auto", "page", "remotion", "hyperframes", "process"]),
    contract: oneOf<PageContract | "auto">(v.contract, "contract", ["auto", "framespare", "hyperframes", "cinetic", "css"]),
    width: number(v.width, "width"), height: number(v.height, "height"), duration: number(v.duration, "duration"), scale: number(v.scale, "scale"),
    audio: v.audio?.map((src) => ({ src: resolve(src) })), transparent: v.transparent, preserveWebgl: v["preserve-webgl"], virtualClock: v["virtual-clock"],
    seedRandom: v["seed-random"], capture: oneOf(v.capture, "capture", ["png", "jpeg"] as const),
  };
  const options: RenderOptions = {
    output: v.output ?? "", cacheDir, workers: number(v.workers, "workers"), segmentSeconds: number(v.segment, "segment"),
    cache: oneOf<CacheMode>(v.cache, "cache", ["use", "refresh", "off"]), mode: oneOf(v.mode, "mode", ["auto", "pure", "ordered"] as const),
    encoder: { codec: oneOf<Codec>(v.codec, "codec", ["h264", "h265", "prores", "prores4444"]), crf: v.crf === undefined ? undefined : Number(v.crf), preset: v.preset },
    onProgress: v.json || !process.stderr.isTTY ? undefined : progress,
  };
  if (name === "plan") {
    const source = await openTarget(project);
    try {
      const plan = await new Engine(source, options).plan();
      return print(plan, describe(plan)), 0;
    } finally {
      await source.close();
    }
  }
  if (!v.output) usage(`${name} needs --output <file>`);
  if (name === "verify") {
    if (detectAdapter(project) === "process" && !command) usage("verify needs a command after --");
    const r = await verifyTarget(project, options);
    print(r, `${describe(r.incremental)}\n${r.identical ? `verified    all ${r.frames} decoded frames equal a render from nothing${r.sameBytes ? ", and so do the file bytes" : ""}` : `DIFFERENT   frames ${r.differingRanges.map(([a, b]) => `${a}-${b - 1}`).join(", ")}`}`);
    return r.identical ? 0 : 3;
  }
  const r = await renderTarget(project, options);
  if ("fallback" in r) print(r, `full render by ${r.fallback.renderer}: ${r.fallback.reason}\nwrote       ${r.output} in ${(r.milliseconds.total / 1000).toFixed(1)} s`);
  else print(r, `${describe(r)}\nwrote       ${r.output} in ${(r.milliseconds.total / 1000).toFixed(1)} s (analyze ${(r.milliseconds.analyze / 1000).toFixed(1)}, render ${(r.milliseconds.render / 1000).toFixed(1)}, assemble ${(r.milliseconds.assemble / 1000).toFixed(1)})`);
  return 0;
}

const packageVersion = (): string => JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

let shown = 0;
function progress(e: ProgressEvent): void {
  const now = Date.now();
  if (now - shown < 100 && e.done < e.total) return;
  shown = now;
  process.stderr.write(`\r\x1b[2K${e.phase} ${e.done}/${e.total}${e.phase === "assemble" && e.done === e.total ? "\r\x1b[2K" : ""}`);
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (e: Error & { code?: string }) => {
    const wrongUsage = e.code === "USAGE" || e.code?.startsWith("ERR_PARSE_ARGS");
    if (process.argv.includes("--json")) process.stdout.write(`${JSON.stringify({ error: { code: e.code ?? "INTERNAL", message: e.message } })}\n`);
    else process.stderr.write(`framespare: ${e instanceof FrameSpareError || wrongUsage ? e.message : e.stack}\n`);
    process.exitCode = wrongUsage ? 2 : 1;
  },
);
