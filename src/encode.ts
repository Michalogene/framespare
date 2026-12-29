import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { rmSync, writeFileSync } from "node:fs";
import { extname } from "node:path";
import type { AudioTrack, Codec, EncoderOptions, VideoInfo } from "./types.ts";
import { FrameSpareError, run } from "./util.ts";

const ffmpeg = () => process.env.FRAMESPARE_FFMPEG ?? "ffmpeg";
const ffprobe = () => process.env.FRAMESPARE_FFPROBE ?? "ffprobe";

let version: Promise<string> | undefined;
export const ffmpegVersion = (): Promise<string> =>
  (version ??= run(ffmpeg(), ["-hide_banner", "-version"]).then((t) => t.split(/\r?\n/).slice(0, 3).join(" | ")));

export function resolveEncoder(o: EncoderOptions = {}): Required<EncoderOptions> {
  const codec: Codec = o.codec ?? "h264";
  return { codec, crf: o.crf ?? (codec === "h265" ? 20 : 18), preset: o.preset ?? "medium", threads: o.threads ?? 4 };
}

export const segmentExtension = (codec: Codec): string => (codec.startsWith("prores") ? ".mov" : ".mp4");

/** Whole ticks per frame at every rate, and the same in every segment. */
const timescale = (info: VideoInfo) => info.fps.num * Math.max(1, Math.ceil(12800 / info.fps.num));

export function videoArgs(e: Required<EncoderOptions>, info: VideoInfo, continuous = false): string[] {
  const format = { h264: "yuv420p", h265: "yuv420p", prores: "yuv422p10le", prores4444: "yuva444p10le" }[e.codec];
  const args = ["-vf", `scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=${format}`];
  if (e.codec === "h264") {
    args.push("-c:v", "libx264", "-preset", e.preset, "-crf", String(e.crf), "-threads", String(e.threads));
    args.push("-x264-params", `open-gop=0${continuous ? "" : ":keyint=infinite:min-keyint=1:scenecut=0"}`);
  } else if (e.codec === "h265") {
    args.push("-c:v", "libx265", "-preset", e.preset, "-crf", String(e.crf), "-tag:v", "hvc1");
    args.push("-x265-params", `log-level=error:open-gop=0:pools=${e.threads}:frame-threads=1${continuous ? "" : ":keyint=-1:scenecut=0"}`);
  } else {
    args.push("-c:v", "prores_ks", "-profile:v", e.codec === "prores" ? "3" : "4", "-vendor", "apl0", "-threads", String(e.threads));
  }
  args.push("-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv");
  args.push("-video_track_timescale", String(timescale(info)), "-fflags", "+bitexact", "-flags:v", "+bitexact", "-map_metadata", "-1");
  return args;
}

/** Feeds PNG or JPEG frames to one FFmpeg process, which starts with the first frame. */
export class FrameEncoder {
  readonly path: string;
  readonly #args: (input: string) => string[];
  #child: ChildProcess | null = null;
  #stderr = "";
  #done: Promise<void> = Promise.resolve();
  #failed: Error | null = null;

  constructor(path: string, info: VideoInfo, encoder: Required<EncoderOptions>, continuous = false) {
    this.path = path;
    this.#args = (input) => [
      "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", `${info.fps.num}/${info.fps.den}`, "-c:v", input, ...(continuous ? [] : ["-threads", "2"]), "-i", "-",
      "-an", ...videoArgs(encoder, info, continuous), path,
    ];
  }

  #start(image: Buffer): ChildProcess {
    const child = spawn(ffmpeg(), this.#args(image[0] === 0xff ? "mjpeg" : "png"), { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
    child.stderr!.on("data", (d: Buffer) => (this.#stderr = (this.#stderr + d).slice(-4000)));
    child.stdin!.on("error", () => {});
    this.#done = new Promise((resolve, reject) => {
      child.on("error", (e) => reject((this.#failed = new FrameSpareError("ENCODER", `Could not run FFmpeg: ${e.message}`))));
      child.on("close", (code) =>
        code === 0 ? resolve() : reject((this.#failed = new FrameSpareError("ENCODER", `FFmpeg exited with ${code}: ${this.#stderr.trim()}`))),
      );
    });
    this.#done.catch(() => {});
    return child;
  }

  async write(image: Buffer): Promise<void> {
    if (this.#failed) throw this.#failed;
    const child = (this.#child ??= this.#start(image));
    if (!child.stdin!.write(image)) await Promise.race([once(child.stdin!, "drain"), this.#done]);
  }

  async finish(): Promise<void> {
    this.#child?.stdin!.end();
    await this.#done;
  }

  async abort(): Promise<void> {
    this.#child?.kill();
    await this.#done.catch(() => {});
    rmSync(this.path, { force: true });
  }
}

export interface StreamFacts {
  frames: number;
  /** Hash of the decoder configuration. Segments that differ here must not be joined by stream copy. */
  configuration: string;
}

/** Reads packets, without decoding, and checks that they fall on the frame grid with none missing. */
export async function inspectVideo(path: string, info: VideoInfo): Promise<StreamFacts> {
  const json = JSON.parse(
    await run(ffprobe(), ["-v", "error", "-select_streams", "v:0", "-show_data_hash", "sha256", "-show_entries", "stream=extradata_hash,time_base,width,height:packet=pts", "-of", "json", path]),
  );
  const stream = json.streams?.[0];
  if (!stream) throw new FrameSpareError("BAD_VIDEO", `${path} has no video stream`);
  const [num, den] = stream.time_base.split("/").map(Number);
  const pts = (json.packets as { pts: number }[]).map((p) => Number(p.pts)).sort((a, b) => a - b);
  const perFrame = (info.fps.den * den!) / (info.fps.num * num!);
  pts.forEach((p, i) => {
    if (Math.abs(p - i * perFrame) > 1e-6)
      throw new FrameSpareError("BAD_VIDEO", `${path}: frame ${i} is at tick ${p}, expected ${i * perFrame}`);
  });
  return { frames: pts.length, configuration: `${stream.extradata_hash ?? "none"}/${stream.width}x${stream.height}` };
}

/** Joins finished segments by copying packets. Nothing is decoded or encoded again. */
export async function joinSegments(parts: { path: string; frames: number }[], audio: string | null, output: string, listFile: string, info: VideoInfo): Promise<void> {
  const seconds = info.fps.den / info.fps.num;
  const quoted = parts.map((p) => `file '${p.path.replaceAll("\\", "/").replaceAll("'", "'\\''")}'\nduration ${(p.frames * seconds).toFixed(6)}`);
  writeFileSync(listFile, `ffconcat version 1.0\n${quoted.join("\n")}\n`);
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", listFile];
  if (audio) args.push("-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c", "copy");
  else args.push("-map", "0:v:0", "-c", "copy");
  // The concat demuxer adds up durations in microseconds. Snap every timestamp back onto the frame grid.
  const ticks = (timescale(info) / info.fps.num) * info.fps.den;
  args.push("-bsf:v", `setts=pts=round(PTS/${ticks})*${ticks}:dts=round(DTS/${ticks})*${ticks}:duration=${ticks}`);
  args.push("-video_track_timescale", String(timescale(info)), "-map_metadata", "-1", "-fflags", "+bitexact");
  if ([".mp4", ".mov", ".m4v"].includes(extname(output))) args.push("-movflags", "+faststart");
  try {
    await run(ffmpeg(), [...args, output]);
  } finally {
    rmSync(listFile, { force: true });
  }
}

/** Mixes tracks into one AAC file exactly as long as the video. */
export async function mixAudio(tracks: AudioTrack[], seconds: number, output: string): Promise<void> {
  const inputs = tracks.flatMap((t) => ["-i", t.src]);
  const chains = tracks.map((t, i) => {
    const end = t.duration === undefined ? "" : `:duration=${t.duration}`;
    return `[${i}:a]atrim=start=${t.trimStart ?? 0}${end},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,volume=${t.volume ?? 1},adelay=${Math.round((t.start ?? 0) * 1000)}:all=1[a${i}]`;
  });
  const mix = `${tracks.map((_, i) => `[a${i}]`).join("")}amix=inputs=${tracks.length}:normalize=0:duration=longest,apad,atrim=end=${seconds}[out]`;
  await encodeAudio([...inputs, "-filter_complex", [...chains, mix].join(";"), "-map", "[out]"], output);
}

export async function encodeAudio(inputArgs: string[], output: string): Promise<void> {
  await run(ffmpeg(), ["-hide_banner", "-loglevel", "error", "-y", ...inputArgs, "-vn", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact", output]);
}

/** Hash of every decoded frame, for comparing two files by what a viewer sees. */
export async function decodedFrameHashes(path: string): Promise<string[]> {
  const text = await run(ffmpeg(), ["-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:v:0", "-f", "framehash", "-hash", "md5", "-"]);
  return text.split(/\r?\n/).filter((l) => l && !l.startsWith("#")).map((l) => l.split(",").at(-1)!.trim());
}
