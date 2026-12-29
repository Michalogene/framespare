// A full render by HyperFrames itself. node hyperframes.mjs <project> <output> <workers> <crf>
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findBrowser } from "../dist/browser.js";

const [project, output, workers, crf] = process.argv.slice(2);
const root = join(resolve(project), "node_modules/@hyperframes/producer");
const require = createRequire(import.meta.url);
process.env.PRODUCER_HEADLESS_SHELL_PATH ??= findBrowser();
const producer = await import(pathToFileURL(join(root, require(join(root, "package.json")).exports["."].import)).href);
const quiet = { debug() {}, info() {}, warn() {}, error: console.error };
const job = producer.createRenderJob({ fps: { num: 30, den: 1 }, quality: "standard", format: "mp4", workers: Number(workers), crf: Number(crf), logger: quiet });
await producer.executeRenderJob(job, resolve(project), resolve(output));
process.exit(0);
