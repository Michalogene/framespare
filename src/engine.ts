import { randomUUID } from "node:crypto";
import { availableParallelism, freemem } from "node:os";
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { Cache, type StoredFile } from "./cache.ts";
import { FrameEncoder, ffmpegVersion, inspectVideo, joinSegments, resolveEncoder, segmentExtension } from "./encode.ts";
import { limitsFor, segmentFrames, type Segment } from "./segment.ts";
import type { ExecutionMode, FrameFingerprint, FrameSource, FrameWorker, RenderOptions, RenderPlan, RenderReport, SegmentReport } from "./types.ts";
import { FrameSpareError, canonical, sha256, sha256File, toRanges } from "./util.ts";

/** Bump when a change to the engine alters the frames or the bytes of a segment. */
const ENGINE_SCHEMA = 1;

/** A frame came out differently when it was reached another way. */
class ImpureError extends Error {
  readonly frame: number;
  /** What the first pass saw, if it was complete. */
  frames: FrameFingerprint[] | null = null;
  constructor(frame: number) {
    super(`Frame ${frame} depends on the frames rendered before it`);
    this.frame = frame;
  }
}

const RANDOM = "Math.random() or a live clock (--seed-random and --virtual-clock make them repeatable)";

/** The same picture as the frame before, so it is not captured again. */
const repeats = (frames: FrameFingerprint[], s: Segment, n: number): boolean =>
  n > s.from && frames[n]!.hash === frames[n - 1]!.hash && !frames[n]!.volatile.length && !frames[n - 1]!.volatile.length;

interface Timeline {
  mode: ExecutionMode;
  hashes: string[];
}

interface Analysis {
  mode: ExecutionMode;
  frames: FrameFingerprint[];
  segments: (Segment & { key: string; volatile: boolean })[];
  previous: Timeline | null;
  notes: string[];
  /** Randomness is on the page. Frames that come out differently are expected, and are not stored. */
  random: boolean;
}

export function defaultWorkers(info: { width: number; height: number }): number {
  // A page costs roughly 250 MB plus its surfaces. Leave most of the free memory to the rest of the machine.
  const perWorker = 450e6 + info.width * info.height * 4 * 12;
  const byMemory = Math.floor((freemem() * 0.7) / perWorker);
  return Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2), byMemory));
}

export class Engine {
  readonly source: FrameSource;
  readonly options: RenderOptions;
  readonly cache: Cache;
  readonly workerCount: number;
  #workers: FrameWorker[] = [];
  #encoder;
  #timelineId: string;

  constructor(source: FrameSource, options: RenderOptions) {
    this.source = source;
    this.options = options;
    this.cache = new Cache(resolve(options.cacheDir ?? ".framespare"));
    this.workerCount = Math.max(1, Math.min(options.workers ?? defaultWorkers(source.info), source.info.frames));
    this.#encoder = resolveEncoder(options.encoder);
    if (source.transparent && this.#encoder.codec !== "prores4444")
      throw new FrameSpareError("BAD_OPTIONS", "Transparent output needs the prores4444 codec");
    const { width, height } = source.info;
    if (!this.#encoder.codec.startsWith("prores") && (width % 2 || height % 2))
      throw new FrameSpareError("BAD_OPTIONS", `${this.#encoder.codec} needs even dimensions, got ${width}x${height}`);
    this.#timelineId = sha256(canonical({ id: source.id, width, height, fps: source.info.fps })).slice(0, 24);
  }

  async #worker(i: number, repeatable = false): Promise<FrameWorker> {
    return (this.#workers[i] ??= await this.source.openWorker({ repeatable }));
  }

  async #closeWorkers(): Promise<void> {
    await Promise.all(this.#workers.splice(0).map((w) => w?.close()));
  }

  #progress(phase: "analyze" | "render" | "assemble", done: number, total: number): void {
    this.options.onProgress?.({ phase, done, total });
  }

  /* ---------------------------------------------------------------- analysis */

  async #fingerprints(mode: ExecutionMode, repeatable = false): Promise<FrameFingerprint[]> {
    const total = this.source.info.frames;
    const result = new Array<FrameFingerprint>(total);
    const count = mode === "ordered" ? 1 : Math.min(this.workerCount, Math.ceil(total / 8));
    const batch = 12;
    let done = 0;
    if (mode === "ordered") await this.#closeWorkers(); // no history from anything done before
    await Promise.all(
      Array.from({ length: count }, async (_, w) => {
        const worker = await this.#worker(w, repeatable);
        const from = Math.floor((total * w) / count);
        const to = Math.floor((total * (w + 1)) / count);
        for (let at = from; at < to; at += batch) {
          const end = Math.min(to, at + batch);
          (await worker.fingerprint(at, end)).forEach((f, i) => (result[at + i] = f));
          this.#progress("analyze", (done += end - at), total);
        }
      }),
    );
    if (mode === "pure") {
      // Purity check 1: reach the first frame of the next worker's range by playing up to it.
      const same = (n: number, f: FrameFingerprint | undefined) => {
        const planned = result[n]!;
        if (f && !f.volatile.length && !planned.volatile.length && f.hash !== planned.hash) throw Object.assign(new ImpureError(n), { frames: result });
      };
      await Promise.all(
        Array.from({ length: count }, async (_, w) => {
          const worker = await this.#worker(w);
          const next = Math.floor((total * (w + 1)) / count);
          if (next < total) same(next, (await worker.fingerprint(next, next + 1))[0]);
          // Purity check 2: jump backwards through the range.
          const from = Math.floor((total * w) / count);
          for (const n of [0.8, 0.45, 0.1].map((x) => Math.floor(from + (next - from) * x))) same(n, (await worker.fingerprint(n, n + 1))[0]);
        }),
      );
    }
    return result;
  }

  async #analyze(): Promise<Analysis> {
    const requested = this.options.mode ?? "auto";
    const previous = this.cache.readTimeline<Timeline>(this.#timelineId);
    const notes: string[] = [];
    let mode: ExecutionMode = requested === "auto" ? (previous?.mode ?? "pure") : requested;
    if (requested === "auto" && mode === "ordered") notes.push("Frames of this project were found to depend on earlier frames, so it is analyzed in order. Pass --mode pure to test again.");
    try {
      return await this.#cut({ mode, frames: await this.#fingerprints(mode), previous, notes, random: false });
    } catch (e) {
      if (!(e instanceof ImpureError) || requested === "pure") throw this.#explain(e);
      return this.#recover(e, previous, notes);
    }
  }

  /** Frames did not come out the same twice. Finds out whether that is randomness or history. */
  async #recover(e: ImpureError, previous: Timeline | null, notes: string[]): Promise<Analysis> {
    await this.#closeWorkers();
    if (e.frames) {
      // With randomness and clocks tied to the frame number, does each frame stand on its own?
      const repeatable = await this.#fingerprints("pure", true).catch((x) => {
        if (x instanceof ImpureError) return null;
        throw x;
      });
      await this.#closeWorkers();
      if (repeatable) {
        // Then frames can be drawn in any order, and those that randomness reaches are never stored.
        const frames = e.frames.map((f, n) => (f.hash === repeatable[n]!.hash ? f : { ...f, volatile: [...f.volatile, RANDOM] }));
        if (frames.some((f) => f.volatile.includes(RANDOM))) return this.#cut({ mode: "pure", frames, previous, notes, random: true });
      }
    }
    notes = [...notes, await this.#impurity(e)];
    return this.#cut({ mode: "ordered", frames: await this.#fingerprints("ordered"), previous, notes, random: false });
  }

  async #impurity(e: ImpureError): Promise<string> {
    const detail = await this.source.explainHistory?.(e.frame).catch(() => null);
    return `${e.message}. Falling back to in-order rendering.${detail ? ` ${detail}` : ""}`;
  }

  #explain(e: unknown): unknown {
    return e instanceof ImpureError ? new FrameSpareError("IMPURE", `${e.message}, but mode "pure" was requested`) : e;
  }

  async #cut(a: Omit<Analysis, "segments">): Promise<Analysis> {
    const { frames } = a;
    const context = sha256(
      canonical({
        schema: ENGINE_SCHEMA,
        environment: this.source.environment,
        size: [this.source.info.width, this.source.info.height],
        fps: this.source.info.fps,
        encoder: this.#encoder,
        ffmpeg: await ffmpegVersion(),
      }),
    );
    const hashes = frames.map((f) => f.hash);
    const segments = segmentFrames(hashes, limitsFor(this.source.info.fps.num / this.source.info.fps.den, this.options.segmentSeconds)).map((s) => ({
      ...s,
      key: sha256(`${context}\n${hashes.slice(s.from, s.to).join("\n")}`),
      volatile: frames.slice(s.from, s.to).some((f) => f.volatile.length > 0),
    }));
    return { ...a, segments };
  }

  /** Looks up every segment. Equal segments in one timeline (loops, repeated holds) share an entry. */
  async #lookup(a: Analysis): Promise<{ stored: Map<string, StoredFile>; missing: Analysis["segments"] }> {
    const stored = new Map<string, StoredFile>();
    const missing: Analysis["segments"] = [];
    const queued = new Set<string>();
    for (const s of a.segments) {
      if (s.volatile) {
        missing.push(s);
        continue;
      }
      if (stored.has(s.key) || queued.has(s.key)) continue;
      const hit = (this.options.cache ?? "use") === "use" ? await this.cache.get("segments", s.key) : null;
      if (hit && hit.meta.frames === s.to - s.from) stored.set(s.key, hit);
      else {
        queued.add(s.key);
        missing.push(s);
      }
    }
    return { stored, missing };
  }

  #plan(a: Analysis, stored: Map<string, StoredFile>, missing: Analysis["segments"]): RenderPlan {
    const total = a.frames.length;
    const toRender = missing.reduce((n, s) => n + s.to - s.from, 0);
    const toCapture = missing.reduce((n, s) => n + a.frames.slice(s.from, s.to).filter((_, i) => !repeats(a.frames, s, s.from + i)).length, 0);
    const known = a.previous && new Set(a.previous.hashes);
    const reasons = new Map<string, number[]>();
    a.frames.forEach((f, n) => f.volatile.forEach((r) => reasons.set(r, [...(reasons.get(r) ?? []), n])));
    const rendering = new Set(missing);
    const seen = new Set<string>();
    const segments = a.segments.map((s): SegmentReport => {
      const status = s.volatile ? "uncacheable" : rendering.has(s) ? "rendered" : seen.has(s.key) ? "repeated" : "reused";
      seen.add(s.key);
      return { from: s.from, to: s.to, key: s.key, status };
    });
    const repeated = segments.filter((s) => s.status === "repeated").reduce((n, s) => n + s.to - s.from, 0);
    const notes = [...a.notes];
    if (total > 1 && a.frames.every((f) => f.hash === a.frames[0]!.hash)) notes.push("Every frame paints the same. If this video should move, the page is ignoring the frame it is asked for.");
    return {
      info: this.source.info,
      mode: a.mode,
      frames: { total, reused: total - toRender - repeated, repeated, toRender, toCapture },
      renderRanges: toRanges(missing.flatMap((s) => Array.from({ length: s.to - s.from }, (_, i) => s.from + i)).sort((x, y) => x - y)),
      changedRanges: known && toRanges(a.frames.flatMap((f, n) => (known.has(f.hash) && !f.volatile.length ? [] : [n]))),
      segments,
      uncacheable: [...reasons].map(([reason, frames]) => ({ reason, ranges: toRanges(frames) })),
      notes,
    };
  }

  /** Works out what a render would do, without rendering. */
  async plan(): Promise<RenderPlan> {
    try {
      const a = await this.#analyze();
      const { stored, missing } = await this.#lookup(a);
      return this.#plan(a, stored, missing);
    } finally {
      await this.#closeWorkers();
    }
  }

  /* ---------------------------------------------------------------- rendering */

  /**
   * Draws the missing segments. Workers hand frames to one encoder per segment and never wait for it to
   * finish, and several workers share a segment when there are fewer segments than workers.
   */
  async #renderMissing(a: Analysis, missing: Analysis["segments"], temporary: string[]): Promise<{ files: Map<Segment, StoredFile>; captured: number }> {
    if (a.mode === "ordered") await this.#closeWorkers(); // Replay with the same history as the analysis.
    const workers = a.mode === "ordered" ? 1 : this.workerCount;
    const total = missing.reduce((n, s) => n + s.to - s.from, 0);
    const files = new Map<Segment, StoredFile>();
    const unstable: number[] = [];
    let captured = 0;
    let done = 0;
    let failed: unknown;
    /** Images that were captured and not yet handed to an encoder. */
    let waiting = 0;
    let encoding = 0;
    let changed = Promise.withResolvers<void>();
    const notify = () => {
      changed.resolve();
      changed = Promise.withResolvers();
    };
    const fail = (e: unknown) => {
      failed ??= e;
      notify();
    };
    const jobs = missing.map((s) => ({ s, next: s.from, active: 0, stable: !s.volatile, images: new Map<number, Buffer>(), finished: null as Promise<void> | null }));
    type Job = (typeof jobs)[number];

    const encode = async (job: Job): Promise<void> => {
      const { s } = job;
      const path = this.cache.temp(segmentExtension(this.#encoder.codec));
      const encoder = new FrameEncoder(path, this.source.info, this.#encoder);
      try {
        let image: Buffer | undefined;
        for (let n = s.from; n < s.to; n++) {
          if (!repeats(a.frames, s, n)) {
            while (!job.images.has(n) && !failed) await changed.promise;
            if (failed) return await encoder.abort();
            image = job.images.get(n);
            job.images.delete(n);
          }
          await encoder.write(image!);
          if (!repeats(a.frames, s, n)) {
            waiting--;
            notify();
          }
          this.#progress("render", ++done, total);
        }
        await encoder.finish();
        const facts = await inspectVideo(path, this.source.info);
        if (facts.frames !== s.to - s.from) throw new FrameSpareError("ENCODER", `Segment has ${facts.frames} frames, expected ${s.to - s.from}`);
        const meta = { frames: facts.frames, configuration: facts.configuration };
        const keep = job.stable && (this.options.cache ?? "use") !== "off";
        if (!keep) temporary.push(path);
        files.set(s, keep ? await this.cache.put("segments", s.key, path, meta) : { path, sha256: "", meta });
        if (!job.stable && !s.volatile) {
          s.volatile = true;
          unstable.push(...Array.from({ length: s.to - s.from }, (_, i) => s.from + i));
        }
      } catch (e) {
        await encoder.abort();
        fail(e);
      } finally {
        encoding--;
        notify();
      }
    };

    /** The next frame of the segment that the fewest workers are busy with. Null: wait. Undefined: nothing left. */
    const take = (): { job: Job; n: number } | null | undefined => {
      const open = jobs.filter((j) => j.next < j.s.to);
      if (!open.length) return undefined;
      if (waiting >= workers * 4) return null;
      const ready = open.filter((j) => j.finished || encoding < workers * 2);
      const job = ready.reduce<Job | null>((best, j) => (best && best.active <= j.active ? best : j), null);
      if (!job) return null;
      if (!job.finished) {
        encoding++;
        job.finished = encode(job);
      }
      return takeFrom(job);
    };
    const work = async (i: number) => {
      try {
        const worker = a.mode === "ordered" ? inOrder(await this.#worker(i)) : await this.#worker(i);
        let mine: Job | null = null;
        while (!failed) {
          // Stay with a segment while it lasts. Neighbouring frames are the cheapest to reach.
          const got: { job: Job; n: number } | null | undefined = mine && mine.active === 0 && mine.next < mine.s.to && waiting < workers * 4 ? takeFrom(mine) : take();
          if (got === undefined) return;
          if (got === null) {
            await changed.promise;
            continue;
          }
          const { job, n }: { job: Job; n: number } = got;
          mine = job;
          job.active++;
          waiting++;
          const shot = await worker.capture(n);
          job.active--;
          captured++;
          const planned = a.frames[n]!;
          if (shot.fingerprint.hash !== planned.hash && !planned.volatile.length) {
            if (a.mode === "pure" && !a.random) throw Object.assign(new ImpureError(n), { frames: a.frames });
            job.stable = false;
          }
          job.images.set(n, shot.image);
          notify();
        }
      } catch (e) {
        fail(e);
      }
    };
    const takeFrom = (job: Job) => {
      const n = job.next++;
      while (job.next < job.s.to && repeats(a.frames, job.s, job.next)) job.next++;
      return { job, n };
    };
    await Promise.all(Array.from({ length: Math.min(workers, total) }, (_, i) => work(i)));
    await Promise.all(jobs.map((j) => j.finished));
    if (failed) throw failed;
    if (unstable.length) {
      const list = toRanges(unstable.sort((x, y) => x - y));
      a.notes.push(`Frames ${list.map(([f, t]) => `${f}-${t - 1}`).join(", ")} did not come out the same twice and were not cached. Look for Math.random(), Date or a live timer.`);
    }
    return { files, captured };
  }

  async render(): Promise<RenderReport> {
    const started = performance.now();
    const output = resolve(this.options.output);
    const temporary: string[] = [];
    try {
      let a = await this.#analyze();
      let analyzed = performance.now();
      let { stored, missing } = await this.#lookup(a);
      let plan = this.#plan(a, stored, missing);
      let result: { files: Map<Segment, StoredFile>; captured: number };
      try {
        result = await this.#renderMissing(a, missing, temporary);
      } catch (e) {
        if (!(e instanceof ImpureError) || this.options.mode === "pure") throw this.#explain(e);
        a = await this.#recover(e, a.previous, a.notes);
        analyzed = performance.now();
        ({ stored, missing } = await this.#lookup(a));
        plan = this.#plan(a, stored, missing);
        result = await this.#renderMissing(a, missing, temporary);
      }
      const rendered = performance.now();
      await this.#closeWorkers();

      const changed = this.source.changedInputs?.() ?? [];
      if (changed.length) {
        // Pages read some inputs before the edit and some after it. Nothing from this run can be trusted.
        for (const s of missing) this.cache.drop("segments", s.key);
        throw new FrameSpareError("INPUT_CHANGED", `Inputs changed while rendering, so the result was discarded: ${changed.join(", ")}`);
      }

      const byKey = new Map([...result.files].map(([s, f]) => [(s as Analysis["segments"][number]).key, f]));
      const parts = a.segments.map((s) => result.files.get(s) ?? stored.get(s.key) ?? byKey.get(s.key)!);
      if (new Set(parts.map((p) => p.meta.configuration)).size > 1)
        throw new FrameSpareError("INCOMPATIBLE_SEGMENTS", "Segments have different decoder configurations. Run again with --cache refresh.");

      const audioPlan = (await this.source.audio?.(a.frames)) ?? null;
      let audio: RenderReport["audio"] = "none";
      let audioPath: string | null = null;
      if (audioPlan) {
        const key = sha256(canonical({ schema: ENGINE_SCHEMA, audio: audioPlan.key, ffmpeg: await ffmpegVersion(), frames: this.source.info.frames, fps: this.source.info.fps }));
        const hit = (this.options.cache ?? "use") === "use" ? await this.cache.get("audio", key) : null;
        if (hit) {
          audioPath = hit.path;
          audio = "reused";
        } else {
          const temp = this.cache.temp(".m4a");
          await audioPlan.render(temp);
          audio = "rendered";
          if (this.options.cache === "off") temporary.push((audioPath = temp));
          else audioPath = (await this.cache.put("audio", key, temp, {})).path;
        }
      }

      this.#progress("assemble", 0, 1);
      mkdirSync(dirname(output), { recursive: true });
      const partial = join(dirname(output), `.${basename(output, extname(output))}.${randomUUID()}.partial${extname(output)}`);
      try {
        await joinSegments(parts.map((p) => ({ path: p.path, frames: p.meta.frames as number })), audioPath, partial, this.cache.temp(".txt"), this.source.info);
        const facts = await inspectVideo(partial, this.source.info);
        if (facts.frames !== this.source.info.frames)
          throw new FrameSpareError("BAD_VIDEO", `The assembled video has ${facts.frames} frames, expected ${this.source.info.frames}`);
        renameSync(partial, output);
      } finally {
        rmSync(partial, { force: true });
      }
      this.#progress("assemble", 1, 1);
      if (this.options.cache !== "off") this.cache.writeTimeline(this.#timelineId, { mode: a.mode, hashes: a.frames.map((f) => f.hash) } satisfies Timeline);

      const finished = performance.now();
      const statuses = new Map(a.segments.map((s) => [s.from, s.volatile]));
      return {
        ...plan,
        notes: [...new Set([...plan.notes, ...a.notes])],
        segments: plan.segments.map((s) => (statuses.get(s.from) ? { ...s, status: "uncacheable" as const } : s)),
        output,
        sha256: await sha256File(output),
        bytes: statSync(output).size,
        workers: a.mode === "ordered" ? 1 : this.workerCount,
        capturedFrames: result.captured,
        audio,
        milliseconds: {
          analyze: Math.round(analyzed - started),
          render: Math.round(rendered - analyzed),
          assemble: Math.round(finished - rendered),
          total: Math.round(finished - started),
        },
      };
    } finally {
      await this.#closeWorkers();
      for (const path of temporary) if (existsSync(path)) rmSync(path, { force: true });
    }
  }
}

/** Visits every frame before the one that is captured, so that the page has the history it had in the analysis. */
function inOrder(worker: FrameWorker): Pick<FrameWorker, "capture"> {
  let last = -1;
  return {
    async capture(n) {
      if (n > last + 1) await worker.fingerprint(last + 1, n);
      last = n;
      return worker.capture(n);
    },
  };
}

export const render = (source: FrameSource, options: RenderOptions): Promise<RenderReport> => new Engine(source, options).render();
export const plan = (source: FrameSource, options: Omit<RenderOptions, "output"> & { output?: string }): Promise<RenderPlan> =>
  new Engine(source, { output: "", ...options }).plan();
