import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** JSON with sorted keys, so equal values always produce equal text. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export class FrameSpareError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "FrameSpareError";
    this.code = code;
  }
}

/** Runs a program to completion and returns stdout. Never goes through a shell. */
export function run(file: string, args: string[], options: { cwd?: string } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err = (err + d).slice(-4000)));
    child.on("error", (e) => reject(new FrameSpareError("SPAWN_FAILED", `Could not run ${file}: ${e.message}`)));
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(out).toString())
        : reject(new FrameSpareError("COMMAND_FAILED", `${file} exited with ${code}\n${err.trim()}`)),
    );
  });
}

const NOT_INPUT = new Set(["node_modules", ".git", ".framespare", ".hyperframes"]);

/** Path, size and mtime of every file that could be an input of a project. */
export function treeStamps(root: string): Map<string, string> {
  const stamps = new Map<string, string>();
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (NOT_INPUT.has(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else
        try {
          const s = statSync(path);
          stamps.set(path, `${s.size}:${s.mtimeMs}`);
        } catch {
          stamps.set(path, "unreadable");
        }
    }
  };
  visit(root);
  return stamps;
}

export function changedStamps(before: Map<string, string>, root: string): string[] {
  const now = treeStamps(root);
  return [...before].filter(([path, stamp]) => now.get(path) !== stamp).map(([path]) => path);
}

export interface Rational {
  num: number;
  den: number;
}

export function parseFps(value: string | number | Rational): Rational {
  if (typeof value === "object") return value;
  const text = String(value);
  const known: Record<string, Rational> = {
    "23.976": { num: 24000, den: 1001 },
    "29.97": { num: 30000, den: 1001 },
    "59.94": { num: 60000, den: 1001 },
  };
  if (known[text]) return known[text];
  const parts = text.split("/").map(Number);
  const num = parts[0] ?? NaN;
  const den = parts[1] ?? 1;
  if (!(num > 0) || !(den > 0) || !Number.isInteger(den)) throw new FrameSpareError("BAD_FPS", `Invalid frame rate: ${text}`);
  if (Number.isInteger(num)) return { num, den };
  return { num: Math.round(num * 1000), den: den * 1000 };
}

/** [3,4,5,9] becomes [[3,6],[9,10]]; ends are exclusive. */
export function toRanges(frames: number[]): [number, number][] {
  const ranges: [number, number][] = [];
  for (const f of frames) {
    const last = ranges.at(-1);
    if (last && last[1] === f) last[1] = f + 1;
    else ranges.push([f, f + 1]);
  }
  return ranges;
}
