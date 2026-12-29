import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { decodedFrameHashes } from "./encode.ts";
import { Engine } from "./engine.ts";
import { openHyperframes, renderHyperframesFull } from "./sources/hyperframes.ts";
import { PageSource, type PageContract } from "./sources/page.ts";
import { openProcess } from "./sources/process.ts";
import { openRemotion } from "./sources/remotion.ts";
import type { AudioTrack, FrameSource, RenderOptions, RenderReport } from "./types.ts";
import { FrameSpareError, sha256File, toRanges } from "./util.ts";

export type Adapter = "auto" | "page" | "remotion" | "hyperframes" | "process";

/** One description of a project for the CLI, the MCP server and scripts. */
export interface TargetOptions {
  /** HTML file, project folder, URL, or Remotion entry point. */
  target: string;
  adapter?: Adapter;
  /** Remotion composition id. */
  composition?: string;
  /** Remotion input props or HyperFrames variables. */
  props?: Record<string, unknown>;
  /** Command of a process renderer. */
  command?: string[];
  fps?: string | number;
  width?: number;
  height?: number;
  duration?: number;
  scale?: number;
  contract?: PageContract | "auto";
  audio?: AudioTrack[];
  transparent?: boolean;
  preserveWebgl?: boolean;
  virtualClock?: boolean;
  seedRandom?: boolean;
  capture?: "png" | "jpeg";
  browser?: string;
}

export function detectAdapter(o: TargetOptions): Exclude<Adapter, "auto"> {
  if (o.adapter && o.adapter !== "auto") return o.adapter;
  if (o.command?.length) return "process";
  if (/^https?:/.test(o.target)) return "page";
  const path = resolve(o.target);
  if (!existsSync(path)) throw new FrameSpareError("NOT_FOUND", `${path} does not exist`);
  if (o.composition || /\.[jt]sx?$/.test(path)) return "remotion";
  const index = statSync(path).isDirectory() ? join(path, "index.html") : path;
  if (existsSync(index) && statSync(path).isDirectory() && /data-composition-id/.test(readFileSync(index, "utf8")) && !/window\.framespare\b/.test(readFileSync(index, "utf8"))) return "hyperframes";
  return "page";
}

const COMMON = ["target", "adapter"];
/** What each adapter understands. Anything else is an error, because an ignored option is a wrong video. */
const ACCEPTS: Record<Exclude<Adapter, "auto">, string[]> = {
  page: ["browser", "fps", "width", "height", "duration", "scale", "contract", "audio", "transparent", "preserveWebgl", "virtualClock", "seedRandom", "capture"],
  remotion: ["browser", "composition", "props", "scale", "transparent", "preserveWebgl", "seedRandom", "capture"],
  hyperframes: ["browser", "props", "fps", "scale", "seedRandom", "capture"],
  process: ["command"],
};

export async function openTarget(o: TargetOptions): Promise<FrameSource> {
  const adapter = detectAdapter(o);
  const unknown = Object.entries(o).filter(([k, v]) => v !== undefined && !COMMON.includes(k) && !ACCEPTS[adapter].includes(k)).map(([k]) => k);
  if (unknown.length) throw new FrameSpareError("BAD_OPTIONS", `The ${adapter} adapter has no option ${unknown.join(", ")}. It takes ${ACCEPTS[adapter].join(", ")}.`);
  switch (adapter) {
    case "remotion":
      if (!o.composition) throw new FrameSpareError("BAD_OPTIONS", "Remotion needs --composition <id>");
      return openRemotion({ entry: o.target, composition: o.composition, inputProps: o.props, browser: o.browser, scale: o.scale, transparent: o.transparent, preserveWebgl: o.preserveWebgl, seedRandom: o.seedRandom, capture: o.capture });
    case "hyperframes":
      return openHyperframes({ project: o.target, variables: o.props, fps: o.fps, scale: o.scale, browser: o.browser, seedRandom: o.seedRandom, capture: o.capture });
    case "process":
      return openProcess({ command: o.command ?? [], cwd: o.target ? resolve(o.target) : undefined });
    case "page":
      return PageSource.open({ ...o });
  }
}

export interface FullRenderFallback {
  output: string;
  sha256: string;
  fallback: { renderer: string; reason: string };
  milliseconds: { total: number };
}

/** Renders incrementally, or hands the whole job to the original renderer when that cannot be proven safe. */
export async function renderTarget(o: TargetOptions, options: RenderOptions): Promise<RenderReport | FullRenderFallback> {
  const started = performance.now();
  let source: FrameSource;
  try {
    source = await openTarget(o);
  } catch (e) {
    if (!(e instanceof FrameSpareError) || e.code !== "UNSUPPORTED" || detectAdapter(o) !== "hyperframes") throw e;
    const output = resolve(options.output);
    await renderHyperframesFull({ project: o.target, variables: o.props, fps: o.fps, scale: o.scale, browser: o.browser }, output, options.encoder, options.workers);
    return { output, sha256: await sha256File(output), fallback: { renderer: "hyperframes", reason: e.message }, milliseconds: { total: Math.round(performance.now() - started) } };
  }
  try {
    return await new Engine(source, options).render();
  } finally {
    await source.close();
  }
}

export interface VerifyReport {
  identical: boolean;
  /** Whole files are equal, byte for byte. */
  sameBytes: boolean;
  frames: number;
  differingRanges: [number, number][];
  incremental: RenderReport;
  clean: RenderReport;
}

/** Renders incrementally, renders again from nothing, and compares every decoded frame. */
export async function verifyTarget(o: TargetOptions, options: RenderOptions): Promise<VerifyReport> {
  const cleanPath = join(tmpdir(), `framespare-verify-${randomUUID()}${options.output.slice(options.output.lastIndexOf("."))}`);
  const once = async (extra: Partial<RenderOptions>) => {
    const source = await openTarget(o);
    try {
      return await new Engine(source, { ...options, ...extra }).render();
    } finally {
      await source.close();
    }
  };
  try {
    const incremental = await once({});
    const clean = await once({ output: cleanPath, cache: "off" });
    const [a, b] = await Promise.all([decodedFrameHashes(incremental.output), decodedFrameHashes(cleanPath)]);
    const differing = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => i).filter((i) => a[i] !== b[i]);
    return { identical: differing.length === 0, sameBytes: incremental.sha256 === clean.sha256, frames: a.length, differingRanges: toRanges(differing), incremental, clean };
  } finally {
    rmSync(cleanPath, { force: true });
  }
}
