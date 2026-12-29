import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findBrowser } from "../browser.ts";
import { encodeAudio } from "../encode.ts";
import type { FrameFingerprint } from "../types.ts";
import { FrameSpareError, canonical, sha256 } from "../util.ts";
import { PageSource, type PageSourceOptions } from "./page.ts";

export interface RemotionSourceOptions extends Pick<PageSourceOptions, "browser" | "settleTimeoutMs" | "transparent" | "scale" | "preserveWebgl" | "seedRandom" | "capture"> {
  /** The Remotion entry point (the file that calls registerRoot), or a folder made by `remotion bundle`. */
  entry: string;
  composition: string;
  inputProps?: Record<string, unknown>;
  envVariables?: Record<string, string>;
  publicDir?: string;
  /** Same meaning as in @remotion/bundler. */
  webpackOverride?: (config: any) => any;
}

async function load(require: NodeJS.Require, name: string): Promise<any> {
  try {
    const module = await import(pathToFileURL(require.resolve(name)).href);
    return module.default && Object.keys(module.default).length > 1 ? module.default : module;
  } catch (e) {
    throw new FrameSpareError("MISSING_DEPENDENCY", `The project needs ${name}: ${(e as Error).message.split("\n")[0]}`);
  }
}

/**
 * Opens a Remotion composition. Uses the project's own Remotion packages for bundling, props, delayRender(),
 * <OffthreadVideo> frames and the audio mix; FrameSpare decides which frames need a screenshot.
 */
export async function openRemotion(options: RemotionSourceOptions): Promise<PageSource> {
  const entry = resolve(options.entry);
  if (!existsSync(entry)) throw new FrameSpareError("NOT_FOUND", `${entry} does not exist`);
  const prebuilt = statSync(entry).isDirectory();
  const require = createRequire(prebuilt ? join(process.cwd(), "noop.js") : entry);
  const renderer = await load(require, "@remotion/renderer");
  const internals = createRequire(require.resolve("@remotion/renderer"))("remotion/no-react").NoReactInternals;
  const version: string = createRequire(require.resolve("@remotion/renderer"))("remotion/package.json").version;
  const browser = findBrowser(options.browser);
  const inputProps = options.inputProps ?? {};

  let bundle = entry;
  let temporary: string | null = null;
  let server: any = null;
  try {
    if (!prebuilt) {
      temporary = mkdtempSync(join(tmpdir(), "framespare-bundle-"));
      const bundler = await load(require, "@remotion/bundler");
      bundle = await bundler.bundle({ entryPoint: entry, outDir: temporary, webpackOverride: options.webpackOverride, ...(options.publicDir ? { publicDir: resolve(options.publicDir) } : {}) });
    }
    const envVariables = options.envVariables ?? {};
    const composition = await renderer.selectComposition({ serveUrl: bundle, id: options.composition, inputProps, envVariables, browserExecutable: browser, logLevel: "error" });
    server = await renderer.RenderInternals.prepareServer({
      webpackConfigOrServeUrl: bundle, port: null, remotionRoot: dirname(entry), offthreadVideoThreads: 2, logLevel: "error", indent: false,
      offthreadVideoCacheSizeInBytes: null, binariesDirectory: null, forceIPv4: false, sampleRate: 48000,
    });
    const serialize = (data: unknown) => internals.serializeJSONWithSpecialTypes({ data, indent: undefined, staticBase: null }).serializedString as string;

    // The globals that @remotion/renderer defines before the bundle runs.
    const init = `(() => {
      window.remotion_puppeteerTimeout = ${options.settleTimeoutMs ?? 30000};
      window.remotion_isMainTab = true;
      window.remotion_mediaCacheSizeInBytes = null;
      window.remotion_preferredEffectBackend = "auto";
      window.remotion_disableWebGpuEffects = true;
      window.remotion_initialMemoryAvailable = null;
      window.remotion_sampleRate = 48000;
      window.process ??= {}; window.process.env ??= {}; window.process.env.NODE_ENV = "production";
      window.remotion_broadcastChannel = new BroadcastChannel(crypto.randomUUID());
      const sources = { cache: null, claimSource() {}, onFrameReady: () => sources.cache && sources.cache.flushMountedSources() };
      window.remotion_renderMediaSources = sources;
      window.remotion_envVariables = ${JSON.stringify(JSON.stringify(envVariables))};
      window.remotion_inputProps = ${JSON.stringify(serialize(inputProps))};
      window.remotion_initialFrame = 0;
      window.remotion_attempt = 1;
      window.remotion_proxyPort = ${server.offthreadPort};
      window.remotion_audioEnabled = true;
      window.remotion_videoEnabled = true;
      window.remotion_logLevel = "error";
      window.__framespareComposition = ${JSON.stringify(composition.id)};
    })()`;
    const mode = {
      type: "composition", frameRange: null, compositionName: composition.id, serializedResolvedPropsWithSchema: serialize(composition.props),
      compositionDurationInFrames: composition.durationInFrames, compositionFps: composition.fps, compositionHeight: composition.height, compositionWidth: composition.width,
      compositionDefaultCodec: composition.defaultCodec ?? null, compositionDefaultOutName: composition.defaultOutName ?? null,
      compositionDefaultVideoImageFormat: composition.defaultVideoImageFormat ?? null, compositionDefaultPixelFormat: composition.defaultPixelFormat ?? null,
      compositionDefaultProResProfile: composition.defaultProResProfile ?? null, compositionDefaultSampleRate: composition.defaultSampleRate ?? null,
    };

    const audio = async (frames: FrameFingerprint[]) => {
      const perFrame = frames.map((f) => f.extra ?? "[]");
      const assets = perFrame.flatMap((x) => JSON.parse(x) as { type: string; src?: string }[]).filter((a) => a.type !== "artifact");
      if (!assets.length) return null;
      const contents: Record<string, string> = {};
      for (const src of new Set(assets.flatMap((a) => (a.src ? [a.src] : [])))) {
        const response = await fetch(src);
        if (!response.ok) throw new FrameSpareError("AUDIO", `Could not read ${src}: HTTP ${response.status}`);
        contents[src] = sha256(new Uint8Array(await response.arrayBuffer()));
      }
      const local = (text: string) => text.replaceAll(server.serveUrl, "");
      return {
        key: canonical({ remotion: version, assets: sha256(local(perFrame.join("\n"))), contents: local(canonical(contents)) }),
        // Remotion's own mixer. Audio-only renders take no screenshots.
        async render(output: string) {
          const wav = `${output}.wav`;
          try {
            await renderer.renderMedia({ codec: "wav", composition, serveUrl: bundle, inputProps, envVariables, outputLocation: wav, browserExecutable: browser, logLevel: "error" });
            await encodeAudio(["-i", wav], output);
          } finally {
            rmSync(wav, { force: true });
          }
        },
      };
    };

    return await PageSource.open(
      {
        target: server.serveUrl, contract: "remotion", width: composition.width, height: composition.height, fps: composition.fps, frames: composition.durationInFrames,
        browser, scale: options.scale, transparent: options.transparent, preserveWebgl: options.preserveWebgl, settleTimeoutMs: options.settleTimeoutMs, seedRandom: options.seedRandom, capture: options.capture, id: `remotion:${entry}#${options.composition}`,
      },
      {
        init: [init],
        environment: { remotion: version },
        audio,
        async prepare(page) {
          await page.evaluate(`window.remotion_setBundleMode(${JSON.stringify(mode)});document.body.style.background=${options.transparent ? '"transparent"' : '"black"'};`);
        },
        async close() {
          await server.closeServer(true);
          if (temporary) rmSync(temporary, { recursive: true, force: true });
        },
      },
    );
  } catch (e) {
    await server?.closeServer(true);
    if (temporary) rmSync(temporary, { recursive: true, force: true });
    throw e;
  }
}
