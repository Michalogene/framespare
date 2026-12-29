import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Cache } from "./cache.ts";
import { Engine } from "./engine.ts";
import { openTarget, renderTarget, verifyTarget, type TargetOptions } from "./open.ts";
import type { RenderOptions, RenderPlan } from "./types.ts";

const target = {
  target: { type: "string", description: "Absolute path of an HTML file or folder, a HyperFrames folder or a Remotion entry file, or a URL" },
  adapter: { type: "string", enum: ["auto", "page", "remotion", "hyperframes"] },
  composition: { type: "string", description: "Remotion composition id" },
  props: { type: "object", description: "Remotion input props or HyperFrames variables" },
  fps: { type: "number" },
  width: { type: "number" },
  height: { type: "number" },
  duration: { type: "number", description: "Seconds. Only for pages that do not declare a duration" },
  scale: { type: "number", description: "Output pixels per CSS pixel, default 1. Use 0.5 for quick drafts" },
  transparent: { type: "boolean", description: "Keep the alpha channel. Needs codec prores4444" },
  preserveWebgl: { type: "boolean" },
  virtualClock: { type: "boolean", description: "Date and requestAnimationFrame follow the frame number" },
  seedRandom: { type: "boolean", description: "Makes Math.random() repeatable, so that frames which use it can be reused" },
  capture: { type: "string", enum: ["png", "jpeg"], description: "png is lossless and the default. jpeg is about twice as fast" },
  cacheDir: { type: "string", description: "Absolute path. Keep it the same between revisions" },
  workers: { type: "number" },
};
const output = { output: { type: "string", description: "Absolute path of the video to write" }, codec: { type: "string", enum: ["h264", "h265", "prores", "prores4444"] }, crf: { type: "number" }, preset: { type: "string" } };

const TOOLS = [
  { name: "plan", description: "Report which frames of a video project changed since the last render and what a render would cost. Renders nothing. Call it after an edit to check that the edit touched only the frames you meant to change.", inputSchema: { type: "object", properties: target, required: ["target", "cacheDir"] } },
  { name: "render", description: "Render a video project to a file, re-rendering only the segments whose frames changed. The result equals a render from nothing.", inputSchema: { type: "object", properties: { ...target, ...output }, required: ["target", "output", "cacheDir"] } },
  { name: "verify", description: "Render incrementally and from nothing, and compare every decoded frame. Costs a full render.", inputSchema: { type: "object", properties: { ...target, ...output }, required: ["target", "output", "cacheDir"] } },
  { name: "cache_stats", description: "Size of a cache folder.", inputSchema: { type: "object", properties: { cacheDir: target.cacheDir }, required: ["cacheDir"] } },
];

/** Per-segment detail is long and rarely useful to a model. */
const brief = ({ segments, ...rest }: RenderPlan) => ({ ...rest, segments: { total: segments.length, reused: segments.filter((s) => s.status === "reused").length } });

async function call(name: string, args: any): Promise<unknown> {
  const { cacheDir, workers, output, codec, crf, preset, ...project } = args as TargetOptions & RenderOptions & { codec?: any; crf?: number; preset?: string };
  const options: RenderOptions = { output, cacheDir, workers, encoder: { codec, crf, preset } };
  if (name === "cache_stats") return new Cache(cacheDir!).stats();
  if (name === "plan") {
    const source = await openTarget(project);
    try {
      return brief(await new Engine(source, options).plan());
    } finally {
      await source.close();
    }
  }
  if (name === "render") {
    const r = await renderTarget(project, options);
    return "fallback" in r ? r : brief(r);
  }
  if (name === "verify") {
    const r = await verifyTarget(project, options);
    return { ...r, incremental: brief(r.incremental), clean: brief(r.clean) };
  }
  throw new Error(`Unknown tool ${name}`);
}

/** Model Context Protocol over stdio: newline-delimited JSON-RPC. Tool calls run one at a time. */
export function serveMcp(): void {
  const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let last: Promise<unknown> = Promise.resolve();
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return send({ id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (m.id === undefined) return;
    if (m.method === "initialize")
      return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "framespare", version: JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version } } });
    if (m.method === "ping") return send({ id: m.id, result: {} });
    if (m.method === "tools/list") return send({ id: m.id, result: { tools: TOOLS } });
    if (m.method !== "tools/call") return send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
    last = last.then(async () => {
      try {
        const args = m.params?.arguments ?? {};
        const required = TOOLS.find((t) => t.name === m.params?.name)?.inputSchema.required ?? [];
        const missing = required.filter((k) => args[k] === undefined);
        if (missing.length) throw new Error(`Missing argument: ${missing.join(", ")}`);
        const result = await call(m.params?.name, args);
        send({ id: m.id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 1) }], structuredContent: result } });
      } catch (e) {
        const { code, message } = e as Error & { code?: string };
        send({ id: m.id, result: { isError: true, content: [{ type: "text", text: code ? `${code}: ${message}` : message }] } });
      }
    });
  });
  lines.on("close", () => void last.then(() => process.exit(0)));
}
