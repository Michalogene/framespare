import type { Rational } from "./util.ts";

/** What one frame would look like, without rendering it. */
export interface FrameFingerprint {
  /** Equal hashes must mean equal pixels. */
  hash: string;
  /** Reasons this frame cannot be proven reproducible. Non-empty means it is never reused. */
  volatile: string[];
  /** Per-frame data for the source itself, such as the audio assets that are active. */
  extra?: string;
}

export interface CapturedFrame {
  /** Recomputed at capture time. The engine compares it with the planned fingerprint. */
  fingerprint: FrameFingerprint;
  /** A PNG or JPEG image. */
  image: Buffer;
}

export interface FrameWorker {
  /** Fingerprints frames `from` (inclusive) to `to` (exclusive), visiting them in order. */
  fingerprint(from: number, to: number): Promise<FrameFingerprint[]>;
  capture(frame: number): Promise<CapturedFrame>;
  close(): Promise<void>;
}

export interface VideoInfo {
  width: number;
  height: number;
  fps: Rational;
  frames: number;
}

export interface AudioTrack {
  /** Absolute path. */
  src: string;
  /** Seconds into the video. */
  start?: number;
  /** Seconds to skip at the head of the file. */
  trimStart?: number;
  duration?: number;
  volume?: number;
}

export interface AudioPlan {
  /** Changes whenever the rendered sound would. */
  key: string;
  /** Writes an audio file that FFmpeg can read. */
  render(outputPath: string): Promise<void>;
}

/** The integration point. Implement it to give another renderer incremental rendering. */
export interface FrameSource {
  /** Stable name of this project, used only to report what changed since the last render. */
  readonly id: string;
  readonly info: VideoInfo;
  /** Everything outside the frame fingerprints that can change pixels. Part of every cache key. */
  readonly environment: Record<string, unknown>;
  readonly transparent?: boolean;
  /**
   * Opens an isolated worker with no history. With `repeatable`, random numbers and clocks should be functions
   * of the frame number; the engine uses it to tell randomness from history. A source without either can ignore it.
   */
  openWorker(options?: { repeatable?: boolean }): Promise<FrameWorker>;
  /** Says what a frame inherits from the frames before it, in words a person can act on. */
  explainHistory?(frame: number): Promise<string | null>;
  audio?(frames: FrameFingerprint[]): Promise<AudioPlan | null>;
  /** Input files that changed since they were first read. */
  changedInputs?(): string[];
  close(): Promise<void>;
}

export type Codec = "h264" | "h265" | "prores" | "prores4444";

export interface EncoderOptions {
  codec?: Codec;
  crf?: number;
  preset?: string;
  /** x264/x265 output depends on the thread count, so it is fixed and part of the cache key. */
  threads?: number;
}

export type CacheMode = "use" | "refresh" | "off";
/** `pure`: any frame can be rendered on its own. `ordered`: frames depend on the ones before them. */
export type ExecutionMode = "pure" | "ordered";

export interface RenderOptions {
  output: string;
  cacheDir?: string;
  cache?: CacheMode;
  encoder?: EncoderOptions;
  workers?: number;
  mode?: "auto" | ExecutionMode;
  /** Average segment length in seconds. Shorter reuses more and compresses less. */
  segmentSeconds?: number;
  onProgress?(event: ProgressEvent): void;
}

export interface ProgressEvent {
  phase: "analyze" | "render" | "assemble";
  done: number;
  total: number;
}

export interface SegmentReport {
  from: number;
  to: number;
  key: string;
  /** `repeated`: the same frames occur elsewhere in this video, and are rendered or read once. */
  status: "reused" | "rendered" | "uncacheable" | "repeated";
}

export interface RenderPlan {
  info: VideoInfo;
  mode: ExecutionMode;
  /** `reused` comes from the cache, `repeated` from another place in the same video. */
  frames: { total: number; reused: number; repeated: number; toRender: number; toCapture: number };
  /** Ranges to render, `[from, to)`. */
  renderRanges: [number, number][];
  /** Frames whose content was not in the previous render. Null when there is no previous render. */
  changedRanges: [number, number][] | null;
  segments: SegmentReport[];
  /** Why frames could not be cached, and which. */
  uncacheable: { reason: string; ranges: [number, number][] }[];
  notes: string[];
}

export interface RenderReport extends RenderPlan {
  output: string;
  sha256: string;
  bytes: number;
  workers: number;
  capturedFrames: number;
  audio: "none" | "reused" | "rendered";
  milliseconds: { analyze: number; render: number; assemble: number; total: number };
}
