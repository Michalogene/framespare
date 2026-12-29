import assert from "node:assert/strict";
import { join } from "node:path";
import { PageSource, render, type RenderOptions, type RenderReport } from "../src/index.ts";
import type { PageSourceOptions } from "../src/index.ts";
import { tempDir, writeTimeline, type TimelineProject } from "./helpers.ts";

/** One project folder with one cache, rendered again after every edit. */
export class Film {
  readonly dir: string;
  readonly #tmp = tempDir();
  constructor() {
    this.dir = join(this.#tmp.dir, "project");
  }
  write(p: TimelineProject): void {
    writeTimeline(this.dir, p);
  }
  async render(options: Partial<RenderOptions> = {}, page: Partial<PageSourceOptions> = {}): Promise<RenderReport> {
    const source = await PageSource.open({ target: this.dir, ...page });
    try {
      return await render(source, { output: join(this.#tmp.dir, "out.mp4"), cacheDir: join(this.#tmp.dir, "cache"), workers: 2, encoder: { preset: "veryfast" }, ...options });
    } finally {
      await source.close();
    }
  }
  /** Renders with the cache and from nothing. The two files must have the same bytes. */
  async check(options: Partial<RenderOptions> = {}, page: Partial<PageSourceOptions> = {}): Promise<RenderReport> {
    const incremental = await this.render(options, page);
    const clean = await this.render({ ...options, cache: "off", output: join(this.#tmp.dir, "clean.mp4") }, page);
    assert.equal(clean.frames.reused, 0);
    assert.equal(incremental.sha256, clean.sha256, "the incremental render differs from a render from nothing");
    return incremental;
  }
  get cacheDir(): string {
    return join(this.#tmp.dir, "cache");
  }
  [Symbol.dispose](): void {
    this.#tmp[Symbol.dispose]();
  }
}
