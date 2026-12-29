import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { FrameSpareError } from "./util.ts";

/** Locates a Chrome build. A headless shell is preferred: it starts faster and never updates itself. */
export function findBrowser(explicit?: string): string {
  const chosen = explicit ?? process.env.FRAMESPARE_BROWSER;
  if (chosen) {
    if (!existsSync(chosen)) throw new FrameSpareError("BROWSER_NOT_FOUND", `No browser at ${chosen}`);
    return chosen;
  }
  const home = homedir();
  const win = process.platform === "win32";
  const mac = process.platform === "darwin";
  const shell = win ? "chrome-headless-shell.exe" : "chrome-headless-shell";
  const newestFirst = (dir: string, filter: RegExp) =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((n) => filter.test(n))
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
          .map((n) => join(dir, n))
      : [];
  const nested = (dir: string) => newestFirst(dir, /^chrome-headless-shell/).map((d) => join(d, shell));
  const playwright = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (win ? join(home, "AppData/Local/ms-playwright") : mac ? join(home, "Library/Caches/ms-playwright") : join(home, ".cache/ms-playwright"));
  const candidates = [
    ...newestFirst(join(home, ".cache/puppeteer/chrome-headless-shell"), /./).flatMap(nested),
    ...newestFirst(playwright, /^chromium_headless_shell-/).flatMap(nested),
    ...(win
      ? [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter((d) => d !== undefined).map((d) => join(d, "Google/Chrome/Application/chrome.exe"))
      : mac
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]),
  ];
  const found = candidates.find((c) => existsSync(c));
  if (!found)
    throw new FrameSpareError("BROWSER_NOT_FOUND", "No Chrome found. Run `npx @puppeteer/browsers install chrome-headless-shell`, or set FRAMESPARE_BROWSER.");
  return found;
}

// Software raster on purpose: GPU output differs between drivers, and reuse needs equal inputs to give equal pixels.
const FLAGS = [
  "--headless",
  "--remote-debugging-pipe",
  "--disable-gpu",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--hide-scrollbars",
  "--mute-audio",
  "--no-first-run",
  "--no-default-browser-check",
  "--no-pings",
  "--disable-extensions",
  "--disable-sync",
  "--disable-default-apps",
  "--disable-component-update",
  "--disable-background-networking",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--disable-ipc-flooding-protection",
  "--disable-hang-monitor",
  "--disable-popup-blocking",
  "--disable-checker-imaging",
  "--disable-image-animation-resync",
  "--disable-partial-raster",
  "--disable-frame-rate-limit",
  "--disable-lcd-text",
  "--disable-features=Translate,BackForwardCache,PaintHolding",
  "--font-render-hinting=none",
  "--force-color-profile=srgb",
  "--autoplay-policy=no-user-gesture-required",
];
export const BROWSER_FLAGS: readonly string[] = FLAGS;

type Pending = { resolve(value: any): void; reject(error: Error): void };

/** A small DevTools Protocol client over a pipe. No port is opened. */
export class Browser {
  version = "";
  #child: ChildProcess;
  #profile: string;
  #id = 0;
  #pending = new Map<number, Pending>();
  #listeners = new Map<string, (method: string, params: any) => void>();
  #closed = false;

  private constructor(child: ChildProcess, profile: string) {
    this.#child = child;
    this.#profile = profile;
    let chunks: Buffer[] = [];
    (child.stdio[4] as Readable).on("data", (data: Buffer) => {
      let end: number;
      while ((end = data.indexOf(0)) >= 0) {
        chunks.push(data.subarray(0, end));
        const message = JSON.parse(Buffer.concat(chunks).toString());
        chunks = [];
        data = data.subarray(end + 1);
        this.#receive(message);
      }
      if (data.length) chunks.push(data);
    });
    (child.stdio[3] as Writable).on("error", () => {});
    child.on("exit", () => this.#fail("The browser exited"));
    child.on("error", (e) => this.#fail(`The browser could not start: ${e.message}`));
  }

  static async launch(options: { executable?: string; args?: string[] } = {}): Promise<Browser> {
    const executable = findBrowser(options.executable);
    const profile = mkdtempSync(join(tmpdir(), "framespare-chrome-"));
    const args = [...FLAGS, ...(options.args ?? []), `--user-data-dir=${profile}`];
    if (process.platform === "linux" && process.getuid?.() === 0) args.push("--no-sandbox");
    const child = spawn(executable, [...args, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true });
    const browser = new Browser(child, profile);
    browser.version = (await browser.send("Browser.getVersion")).product;
    return browser;
  }

  #receive(message: any) {
    if (message.id) {
      const p = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) p?.reject(new FrameSpareError("CDP", message.error.message));
      else p?.resolve(message.result);
    } else if (message.sessionId) this.#listeners.get(message.sessionId)?.(message.method, message.params);
  }

  #fail(reason: string) {
    this.#closed = true;
    for (const p of this.#pending.values()) p.reject(new FrameSpareError("BROWSER_CLOSED", reason));
    this.#pending.clear();
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<any> {
    if (this.#closed) return Promise.reject(new FrameSpareError("BROWSER_CLOSED", "The browser is closed"));
    return new Promise((resolve, reject) => {
      const id = ++this.#id;
      this.#pending.set(id, { resolve, reject });
      (this.#child.stdio[3] as Writable).write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  async newPage(): Promise<Page> {
    // One context per page: no storage, cache or service worker is shared between workers.
    const { browserContextId } = await this.send("Target.createBrowserContext", { disposeOnDetach: true });
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, sessionId, browserContextId);
    this.#listeners.set(sessionId, (method, params) => page.dispatch(method, params));
    await Promise.all([page.send("Page.enable"), page.send("Runtime.enable")]);
    return page;
  }

  async close(): Promise<void> {
    if (!this.#closed) {
      const gone = new Promise((resolve) => this.#child.once("exit", resolve));
      this.send("Browser.close").catch(() => {});
      const timer = setTimeout(() => this.#child.kill(), 3000);
      await gone;
      clearTimeout(timer);
    }
    try {
      rmSync(this.#profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows can hold the profile for a moment longer. It lives in the temp folder.
    }
  }
}

export class Page {
  readonly browser: Browser;
  readonly #session: string;
  readonly #context: string;
  /** Uncaught page errors and console errors, for diagnosis. */
  readonly problems: string[] = [];
  #waiters = new Map<string, (() => void)[]>();

  constructor(browser: Browser, session: string, context: string) {
    this.browser = browser;
    this.#session = session;
    this.#context = context;
  }

  dispatch(method: string, params: any) {
    if (method === "Runtime.exceptionThrown") this.#note(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    else if (method === "Runtime.consoleAPICalled" && params.type === "error") this.#note(params.args.map((a: any) => a.value ?? a.description).join(" "));
    const waiting = this.#waiters.get(method);
    if (waiting) {
      this.#waiters.delete(method);
      for (const w of waiting) w();
    }
  }
  #note(text: string) {
    if (this.problems.length < 20) this.problems.push(String(text).slice(0, 600));
  }

  send(method: string, params: object = {}): Promise<any> {
    return this.browser.send(method, params, this.#session);
  }

  waitFor(event: string): Promise<void> {
    return new Promise((resolve) => this.#waiters.set(event, [...(this.#waiters.get(event) ?? []), resolve]));
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new FrameSpareError("PAGE_ERROR", exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  setViewport(width: number, height: number, scale = 1): Promise<void> {
    return this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
  }

  async goto(url: string, timeoutMs = 60000): Promise<void> {
    const loaded = this.waitFor("Page.loadEventFired");
    const { errorText } = await this.send("Page.navigate", { url });
    if (errorText) throw new FrameSpareError("NAVIGATION", `Could not open ${url}: ${errorText}`);
    let timer: NodeJS.Timeout;
    await Promise.race([
      loaded,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new FrameSpareError("NAVIGATION", `${url} did not finish loading in ${timeoutMs} ms`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  async screenshot({ transparent = false, format = "png" as "png" | "jpeg" } = {}): Promise<Buffer> {
    if (transparent) await this.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    const { data } = await this.send("Page.captureScreenshot", format === "png" ? { format, optimizeForSpeed: true } : { format, quality: 100 });
    return Buffer.from(data, "base64");
  }

  async close(): Promise<void> {
    await this.browser.send("Target.disposeBrowserContext", { browserContextId: this.#context }).catch(() => {});
  }
}
