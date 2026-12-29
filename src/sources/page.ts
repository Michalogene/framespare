import { existsSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Browser, BROWSER_FLAGS, type Page } from "../browser.ts";
import { mixAudio } from "../encode.ts";
import { machine, pageRuntime, pageRuntimeDigest, systemFontsDigest } from "../environment.ts";
import { ProjectServer } from "../server.ts";
import type { AudioPlan, AudioTrack, CapturedFrame, FrameFingerprint, FrameSource, FrameWorker, VideoInfo } from "../types.ts";
import { FrameSpareError, canonical, parseFps, sha256File, type Rational } from "../util.ts";

export type PageContract = "framespare" | "remotion" | "hyperframes" | "cinetic" | "css";

export interface PageSourceOptions {
  /** An HTML file, a folder with an index.html, or an http(s) URL. */
  target: string;
  /** Folder to serve. Defaults to the folder of the HTML file. */
  root?: string;
  query?: string;
  contract?: PageContract | "auto";
  width?: number;
  height?: number;
  fps?: string | number | Rational;
  /** Seconds. */
  duration?: number;
  frames?: number;
  scale?: number;
  audio?: AudioTrack[];
  transparent?: boolean;
  /** Forces preserveDrawingBuffer on WebGL contexts so that their pixels can be checked. */
  preserveWebgl?: boolean;
  /** Makes Date, performance.now() and requestAnimationFrame follow the frame number. */
  virtualClock?: boolean;
  /** Makes Math.random() a function of the frame number, so that frames which use it can be reused. */
  seedRandom?: boolean;
  /** `png` is lossless. `jpeg` captures about twice as fast, at quality 100. */
  capture?: "png" | "jpeg";
  browser?: string;
  settleTimeoutMs?: number;
  id?: string;
}

/** What an integration can add on top of a plain page. */
export interface PageHooks {
  /** JavaScript to run before any page script. */
  init?: string[];
  environment?: Record<string, unknown>;
  /** Runs once the page has loaded and before the contract is opened. */
  prepare?(page: Page): Promise<void>;
  audio?(frames: FrameFingerprint[]): Promise<AudioPlan | null>;
  changedInputs?(): string[];
  close?(): Promise<void>;
}

interface RawFrame {
  h: string;
  v: string[];
  x?: string;
}
const toFingerprint = (f: RawFrame): FrameFingerprint => ({ hash: f.h, volatile: f.v, ...(f.x === undefined ? {} : { extra: f.x }) });

export class PageSource implements FrameSource {
  readonly id: string;
  readonly info: VideoInfo;
  readonly environment: Record<string, unknown>;
  readonly transparent: boolean;
  readonly contract: PageContract;
  /** Idle browsers. Each worker gets its own, because pages of one browser share a compositor process. */
  readonly #idle: Browser[];
  readonly #all: Browser[];
  readonly #server: ProjectServer | null;
  readonly #url: string;
  readonly #options: PageSourceOptions;
  readonly #hooks: PageHooks;
  readonly #tracks: AudioTrack[];

  private constructor(args: { browser: Browser; server: ProjectServer | null; url: string; options: PageSourceOptions; hooks: PageHooks; contract: PageContract; info: VideoInfo; tracks: AudioTrack[] }) {
    this.#idle = [args.browser];
    this.#all = [args.browser];
    this.#server = args.server;
    this.#url = args.url;
    this.#options = args.options;
    this.#hooks = args.hooks;
    this.#tracks = args.tracks;
    this.contract = args.contract;
    this.info = args.info;
    this.transparent = args.options.transparent ?? false;
    this.id = args.options.id ?? args.options.target;
    this.environment = {
      renderer: "page",
      contract: args.contract,
      browser: args.browser.version,
      flags: BROWSER_FLAGS,
      machine: machine(),
      systemFonts: systemFontsDigest(),
      runtime: pageRuntimeDigest,
      scale: args.options.scale ?? 1,
      transparent: this.transparent,
      preserveWebgl: args.options.preserveWebgl ?? false,
      virtualClock: args.options.virtualClock ?? false,
      seedRandom: args.options.seedRandom ?? false,
      capture: args.options.capture ?? "png",
      ...args.hooks.environment,
    };
  }

  static async open(options: PageSourceOptions, hooks: PageHooks = {}): Promise<PageSource> {
    if (options.transparent && options.capture === "jpeg") throw new FrameSpareError("BAD_OPTIONS", "JPEG capture has no alpha channel");
    let server: ProjectServer | null = null;
    let url = options.target;
    if (!/^https?:/.test(options.target)) {
      let file = resolve(options.target);
      if (!existsSync(file)) throw new FrameSpareError("NOT_FOUND", `${file} does not exist`);
      if (statSync(file).isDirectory()) file = join(file, "index.html");
      if (!existsSync(file)) throw new FrameSpareError("NOT_FOUND", `${file} does not exist`);
      const root = resolve(options.root ?? dirname(file));
      if (!file.startsWith(root)) throw new FrameSpareError("BAD_OPTIONS", `${file} is outside the served folder ${root}`);
      server = await ProjectServer.start(root);
      url = `${server.url}/${file.slice(root.length + 1).split(/[\\/]/).map(encodeURIComponent).join("/")}`;
      if (basename(file) === "index.html") url = url.slice(0, -"index.html".length);
      options = { ...options, id: options.id ?? file };
    }
    if (options.query) url += `?${options.query}`;
    let browser: Browser | null = null;
    try {
      browser = await Browser.launch({ executable: options.browser });
      const width = options.width ?? 1920;
      const height = options.height ?? 1080;
      const { page, contract, info } = await openPage(browser, url, options, hooks, width, height, options.contract ?? "auto");
      await page.close();
      const fps = parseFps(options.fps ?? info.fps ?? 30);
      const seconds = options.duration ?? info.duration;
      // Tolerate a duration such as 6.7 that is not exact in binary, but never drop a partial last frame.
      const frames = options.frames ?? (options.duration === undefined ? info.frames : undefined) ?? (seconds === undefined ? undefined : Math.ceil((seconds * fps.num) / fps.den - 1e-6));
      if (!frames || frames < 1 || !Number.isInteger(frames))
        throw new FrameSpareError("NO_DURATION", contract === "css" ? "The page does not declare a video. Pass --duration (seconds) and --fps, or expose window.framespare." : `The page declares no usable duration (frames=${frames})`);
      const tracks = options.audio ?? ((info.audio as AudioTrack[] | undefined) ?? []).map((t) => ({ ...t, src: server && !isAbsolute(t.src) ? join(server.root, t.src) : t.src }));
      for (const t of tracks) if (!existsSync(t.src)) throw new FrameSpareError("NOT_FOUND", `Audio file ${t.src} does not exist`);
      return new PageSource({
        browser, server, url, hooks, contract, tracks,
        options: { ...options, width: options.width ?? info.width ?? width, height: options.height ?? info.height ?? height },
        info: { width: Math.round((options.width ?? info.width ?? width) * (options.scale ?? 1)), height: Math.round((options.height ?? info.height ?? height) * (options.scale ?? 1)), fps, frames },
      });
    } catch (e) {
      await browser?.close();
      await server?.close();
      throw e;
    }
  }

  async openWorker({ repeatable = false } = {}): Promise<FrameWorker> {
    let browser = this.#idle.pop();
    if (!browser) this.#all.push((browser = await Browser.launch({ executable: this.#options.browser })));
    const options = repeatable ? { ...this.#options, seedRandom: true, virtualClock: true } : this.#options;
    const { page } = await openPage(browser, this.#url, options, this.#hooks, this.#options.width!, this.#options.height!, this.contract);
    await page.evaluate(`__framespare.setFps(${this.info.fps.num},${this.info.fps.den})`);
    const guard = async <T>(what: string, work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (e) {
        const seen = page.problems.length ? `\nPage errors:\n${page.problems.join("\n")}` : "";
        throw new FrameSpareError(e instanceof FrameSpareError ? e.code : "PAGE_ERROR", `${what}: ${(e as Error).message}${seen}`);
      }
    };
    const shot = { transparent: this.transparent, format: options.capture ?? "png" };
    return {
      async fingerprint(from, to) {
        return (await guard(`Frames ${from}-${to - 1}`, page.evaluate<RawFrame[]>(`__framespare.range(${from},${to})`))).map(toFingerprint);
      },
      async capture(frame): Promise<CapturedFrame> {
        const raw = await guard(`Frame ${frame}`, page.evaluate<RawFrame>(`__framespare.frame(${frame},{capture:true})`));
        return { fingerprint: toFingerprint(raw), image: await guard(`Frame ${frame}`, page.screenshot(shot)) };
      },
      close: async () => {
        await page.close();
        this.#idle.push(browser);
      },
    };
  }

  /** The list of paint inputs behind one fingerprint, for debugging. */
  async record(frame: number, memo = true): Promise<{ hash: string; record: string[] }> {
    const { page } = await openPage(this.#all[0]!, this.#url, this.#options, this.#hooks, this.#options.width!, this.#options.height!, this.contract);
    const raw = await page.evaluate(`__framespare.setFps(${this.info.fps.num},${this.info.fps.den});__framespare.setMemo(${memo});__framespare.frame(${frame},{debug:true})`);
    await page.close();
    return { hash: raw.h, record: raw.record.map(String) };
  }

  async explainHistory(frame: number): Promise<string | null> {
    const visit = async (from: number): Promise<string[]> => {
      const { page } = await openPage(this.#all[0]!, this.#url, this.#options, this.#hooks, this.#options.width!, this.#options.height!, this.contract);
      try {
        await page.evaluate(`__framespare.setFps(${this.info.fps.num},${this.info.fps.den})`);
        if (from < frame) await page.evaluate(`__framespare.range(${from},${frame}).then(()=>0)`);
        return (await page.evaluate<{ record: unknown[] }>(`__framespare.frame(${frame},{debug:true})`)).record.map(String);
      } finally {
        await page.close();
      }
    };
    const alone = await visit(frame);
    const after = await visit(Math.max(0, frame - 150));
    if (alone.length !== after.length) return `Reached directly, frame ${frame} paints a different set of elements than when it follows earlier frames.`;
    // Prefer inline styles and text, which name something in the source.
    const differs = alone.map((_, i) => i).filter((i) => alone[i] !== after[i]);
    const readable = differs.find((i) => /^\s*[\w-]+\s*:/.test(after[i]!) || /^\s*[\w-]+\s*:/.test(alone[i]!) || alone[i]!.startsWith("T"));
    if (readable === undefined) return null;
    const show = (text: string) => JSON.stringify(text.split("\u0003")[0]!.trim().slice(0, 160));
    const tag = alone.slice(0, readable).findLastIndex((x) => /^E\d+$/.test(x));
    return `In <${alone[tag + 1]?.toLowerCase()}>, reached directly: ${show(alone[readable]!)}; after earlier frames: ${show(after[readable]!)}. A value the browser rejects, such as a negative blur, keeps the previous frame's value.`;
  }

  async audio(frames: FrameFingerprint[]): Promise<AudioPlan | null> {
    if (this.#hooks.audio) return this.#hooks.audio(frames);
    if (!this.#tracks.length) return null;
    const seconds = (this.info.frames * this.info.fps.den) / this.info.fps.num;
    const described = await Promise.all(this.#tracks.map(async (t) => ({ ...t, src: await sha256File(t.src) })));
    return { key: canonical({ mix: 1, described, seconds }), render: (out) => mixAudio(this.#tracks, seconds, out) };
  }

  changedInputs(): string[] {
    return [...(this.#server?.changedInputs() ?? []), ...(this.#hooks.changedInputs?.() ?? [])];
  }

  async close(): Promise<void> {
    await Promise.all(this.#all.map((b) => b.close()));
    await this.#server?.close();
    await this.#hooks.close?.();
  }
}

async function openPage(browser: Browser, url: string, options: PageSourceOptions, hooks: PageHooks, width: number, height: number, wanted: PageContract | "auto") {
  const page = await browser.newPage();
  await page.setViewport(width, height, options.scale ?? 1);
  if (options.transparent) await page.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  const config = { preserveWebgl: options.preserveWebgl ?? false, virtualClock: options.virtualClock ?? false, seedRandom: options.seedRandom ?? false, settleTimeoutMs: options.settleTimeoutMs ?? 30000 };
  for (const source of [`window.__framespareConfig=${JSON.stringify(config)};${pageRuntime}`, ...(hooks.init ?? [])])
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
  await page.goto(url);
  await hooks.prepare?.(page);
  let contract: PageContract | null = wanted === "auto" ? null : wanted;
  if (!contract) {
    // A module script may still be setting the contract up when the load event fires.
    for (let i = 0; i < 20 && !contract; i++) {
      contract = await page.evaluate("__framespare.contract()");
      if (!contract) await new Promise((ok) => setTimeout(ok, 50));
    }
    contract ??= "css";
  } else if (contract !== "css") {
    const deadline = Date.now() + config.settleTimeoutMs;
    while ((await page.evaluate("__framespare.contract()")) !== contract) {
      if (Date.now() > deadline) throw new FrameSpareError("NO_CONTRACT", `The page never exposed the ${contract} contract.\n${page.problems.join("\n")}`);
      await new Promise((ok) => setTimeout(ok, 50));
    }
  }
  const info = await page.evaluate<{ width?: number; height?: number; fps?: number; frames?: number; duration?: number; audio?: unknown }>(`__framespare.open(${JSON.stringify(contract)})`);
  return { page, contract, info };
}
