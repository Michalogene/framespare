import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { machine, systemFontsDigest } from "../environment.ts";
import type { FrameSource, FrameWorker, VideoInfo } from "../types.ts";
import { FrameSpareError, parseFps } from "../util.ts";

export interface ProcessSourceOptions {
  /** Program and arguments, run without a shell. */
  command: string[];
  cwd?: string;
  id?: string;
}

/**
 * A renderer written in any language, driven over stdin and stdout with one JSON object per line.
 * docs/integrations.md specifies the protocol.
 */
export async function openProcess(options: ProcessSourceOptions): Promise<FrameSource> {
  const [file, ...args] = options.command;
  if (!file) throw new FrameSpareError("BAD_OPTIONS", "No command given");
  const start = () => {
    const child = spawn(file, args, { cwd: options.cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let log = "";
    let id = 0;
    let dead: Error | null = null;
    const pending = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
    const fail = (message: string) => {
      if (dead) return;
      dead = new FrameSpareError("PROCESS", `${message}\n${log.trim()}`);
      // It may have broken the protocol and still be running.
      child.kill();
      for (const p of pending.values()) p.reject(dead);
      pending.clear();
    };
    child.stderr.on("data", (d) => (log = (log + d).slice(-4000)));
    child.stdin.on("error", () => {});
    child.on("error", (e) => fail(`Could not run ${file}: ${e.message}`));
    child.on("close", (code) => fail(`${file} exited with ${code}`));
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        return fail(`${file} wrote something other than JSON to stdout: ${line.slice(0, 200)}`);
      }
      const p = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) p?.reject(new FrameSpareError("PROCESS", String(message.error)));
      else p?.resolve(message);
    });
    return {
      call(method: string, params: object = {}): Promise<any> {
        if (dead) return Promise.reject(dead);
        return new Promise((resolve, reject) => {
          pending.set(++id, { resolve, reject });
          child.stdin.write(`${JSON.stringify({ id, method, ...params })}\n`);
        });
      },
      async stop() {
        if (dead) return;
        const closed = new Promise((ok) => child.once("close", ok));
        child.stdin.end();
        const timer = setTimeout(() => child.kill(), 3000);
        await closed;
        clearTimeout(timer);
      },
    };
  };
  const probe = start();
  let described: any;
  try {
    described = await probe.call("describe");
  } finally {
    await probe.stop();
  }
  if (typeof described.version !== "string") throw new FrameSpareError("PROCESS", "`describe` must return a `version` string that changes whenever the renderer itself does");
  const info: VideoInfo = { width: described.width, height: described.height, frames: described.frames, fps: parseFps(described.fps) };
  return {
    id: options.id ?? options.command.join(" "),
    info,
    environment: { renderer: "process", version: described.version, machine: machine(), systemFonts: systemFontsDigest() },
    async openWorker(): Promise<FrameWorker> {
      const p = start();
      const read = (f: any) => {
        if (typeof f?.hash !== "string" || !f.hash) throw new FrameSpareError("PROCESS", "A fingerprint needs a non-empty `hash` string");
        return { hash: f.hash as string, volatile: (f.volatile ?? []) as string[] };
      };
      return {
        async fingerprint(from, to) {
          const { frames } = await p.call("fingerprint", { from, to });
          if (!Array.isArray(frames) || frames.length !== to - from) throw new FrameSpareError("PROCESS", `fingerprint must return ${to - from} frames`);
          return frames.map(read);
        },
        async capture(frame) {
          const r = await p.call("capture", { frame });
          return { fingerprint: read(r), image: Buffer.from(r.png, "base64") };
        },
        close: () => p.stop(),
      };
    },
    close: async () => {},
  };
}
