import { createServer, type Server } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { AddressInfo } from "node:net";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".wasm": "application/wasm",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4",
  ".glb": "model/gltf-binary", ".txt": "text/plain; charset=utf-8",
};

/**
 * Serves a project folder on the loopback interface and remembers the size and mtime of everything it
 * served, so the engine can tell when an input changed while it was rendering.
 */
export class ProjectServer {
  readonly root: string;
  url = "";
  #server: Server;
  #served = new Map<string, string>();

  private constructor(root: string) {
    this.root = resolve(root);
    this.#server = createServer((req, res) => {
      let path: string;
      try {
        path = normalize(join(this.root, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname)));
      } catch {
        return void res.writeHead(400).end();
      }
      if (path !== this.root && !path.startsWith(this.root.endsWith(sep) ? this.root : this.root + sep)) return void res.writeHead(403).end();
      let stat;
      try {
        stat = statSync(path);
        if (stat.isDirectory()) stat = statSync((path = join(path, "index.html")));
      } catch {
        this.#served.set(path, "missing");
        return void res.writeHead(404).end();
      }
      const stamp = `${stat.size}:${stat.mtimeMs}`;
      if (!this.#served.has(path)) this.#served.set(path, stamp);
      const headers: Record<string, string | number> = {
        "content-type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "max-age=3600",
        "accept-ranges": "bytes",
      };
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
      let start = 0;
      let end = stat.size - 1;
      if (range && (range[1] || range[2])) {
        if (range[1]) {
          start = Number(range[1]);
          if (range[2]) end = Math.min(end, Number(range[2]));
        } else start = Math.max(0, stat.size - Number(range[2]));
        if (start > end) return void res.writeHead(416, { "content-range": `bytes */${stat.size}` }).end();
        headers["content-range"] = `bytes ${start}-${end}/${stat.size}`;
      }
      headers["content-length"] = end - start + 1;
      res.writeHead(range && headers["content-range"] ? 206 : 200, headers);
      if (req.method === "HEAD" || stat.size === 0) return void res.end();
      createReadStream(path, { start, end })
        .on("error", () => res.destroy())
        .pipe(res);
    });
  }

  static async start(root: string): Promise<ProjectServer> {
    const server = new ProjectServer(root);
    await new Promise<void>((ok, fail) => server.#server.once("error", fail).listen(0, "127.0.0.1", ok));
    server.url = `http://127.0.0.1:${(server.#server.address() as AddressInfo).port}`;
    return server;
  }

  /** Files that are no longer what the page was given. */
  changedInputs(): string[] {
    return [...this.#served].filter(([path, stamp]) => {
      try {
        const s = statSync(path);
        return stamp !== `${s.size}:${s.mtimeMs}`;
      } catch {
        return stamp !== "missing";
      }
    }).map(([path]) => path);
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((ok) => this.#server.close(ok));
  }
}
