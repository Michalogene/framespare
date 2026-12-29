import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { EncoderOptions } from "../types.ts";
import { findBrowser } from "../browser.ts";
import { FrameSpareError, canonical, changedStamps, parseFps, sha256, sha256File, treeStamps } from "../util.ts";
import { PageSource, type PageSourceOptions } from "./page.ts";

export interface HyperframesSourceOptions extends Pick<PageSourceOptions, "browser" | "fps" | "scale" | "settleTimeoutMs" | "seedRandom" | "capture"> {
  /** The project folder. */
  project: string;
  entryFile?: string;
  variables?: Record<string, unknown>;
}

const quiet = { debug() {}, info() {}, warn() {}, error: (m: string) => console.error(m) };

/**
 * Opens a HyperFrames project. The project's own @hyperframes/producer compiles it, serves it and mixes its
 * audio. Throws UNSUPPORTED for projects whose pixels are composited outside the page (embedded video),
 * which callers should render with HyperFrames itself.
 */
export async function openHyperframes(options: HyperframesSourceOptions): Promise<PageSource> {
  const project = resolve(options.project);
  if (!existsSync(project)) throw new FrameSpareError("NOT_FOUND", `${project} does not exist`);
  const { producer, version } = await loadProducer(project);
  const fps = parseFps(options.fps ?? 30);
  const stamps = treeStamps(project);
  const temp = mkdtempSync(join(tmpdir(), "framespare-hf-"));
  const workDir = join(temp, "work");
  let server: { url: string; close(): void } | null = null;
  const cleanup = () => {
    server?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    const entryFile = options.entryFile ?? "index.html";
    const compiled = await producer.compileProject(project, { workDir, entryFile, variables: options.variables, logger: quiet });
    if (compiled.videos.length) throw new FrameSpareError("UNSUPPORTED", "HyperFrames composites embedded <video> outside the page, so its frames cannot be fingerprinted yet");
    if (compiled.hasShaderTransitions) throw new FrameSpareError("UNSUPPORTED", "HyperFrames composites shader transitions outside the page, so their frames cannot be fingerprinted yet");
    server = await producer.createFileServer({ projectDir: project, compiledDir: join(workDir, "compiled"), port: 0, fps });
    return await PageSource.open(
      {
        target: `${server!.url}/${entryFile}`, contract: "hyperframes", width: compiled.width, height: compiled.height, fps, scale: options.scale, browser: options.browser,
        settleTimeoutMs: options.settleTimeoutMs, seedRandom: options.seedRandom, capture: options.capture, virtualClock: true, preserveWebgl: true, id: `hyperframes:${project}/${entryFile}`,
      },
      {
        init: options.variables ? [`window.__hfVariables=${JSON.stringify(options.variables)}`] : [],
        environment: { hyperframes: version },
        changedInputs: () => changedStamps(stamps, project),
        async audio() {
          if (!compiled.audios.length) return null;
          // Volume can be automated from the project's scripts, so any change to the project mixes the sound again.
          const files: Record<string, string> = {};
          for (const path of stamps.keys()) files[path.slice(project.length)] = await sha256File(path);
          return {
            key: canonical({ hyperframes: version, files: sha256(canonical(files)), fps }),
            render: (output: string) => producer.exportAudioMix(project, output, { fps, logger: quiet }),
          };
        },
        close: async () => cleanup(),
      },
    );
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** A conventional full render by HyperFrames itself, for projects that cannot be fingerprinted. */
export async function renderHyperframesFull(options: HyperframesSourceOptions, output: string, encoder: EncoderOptions = {}, workers?: number): Promise<void> {
  const codec = encoder.codec ?? "h264";
  if (options.scale && options.scale !== 1) throw new FrameSpareError("UNSUPPORTED", "This project needs a full render by HyperFrames, which cannot apply --scale");
  if (codec !== "h264" && codec !== "prores4444") throw new FrameSpareError("UNSUPPORTED", `This project needs a full render by HyperFrames, which cannot write ${codec} here`);
  const project = resolve(options.project);
  const { producer } = await loadProducer(project);
  // HyperFrames only uses a browser it installed itself or one that is named here.
  process.env.PRODUCER_HEADLESS_SHELL_PATH ??= findBrowser(options.browser);
  const job = producer.createRenderJob({
    fps: parseFps(options.fps ?? 30), quality: "standard", format: codec === "h264" ? "mp4" : "mov", entryFile: options.entryFile, variables: options.variables, workers, logger: quiet,
    ...(codec === "h264" ? { crf: encoder.crf ?? 18 } : {}),
  });
  await producer.executeRenderJob(job, project, resolve(output));
}

async function loadProducer(project: string): Promise<{ producer: any; version: string }> {
  try {
    const require = createRequire(join(project, "noop.js"));
    const found = (require.resolve.paths("@hyperframes/producer") ?? []).map((p) => join(p, "@hyperframes/producer")).find((p) => existsSync(join(p, "package.json")));
    if (!found) throw new Error("run `npm install @hyperframes/producer`");
    const manifest = require(join(found, "package.json"));
    return { version: manifest.version, producer: await import(pathToFileURL(join(found, manifest.exports["."].import)).href) };
  } catch (e) {
    throw new FrameSpareError("MISSING_DEPENDENCY", `The project needs @hyperframes/producer: ${(e as Error).message}`);
  }
}
