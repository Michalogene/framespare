import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { sha256File } from "./util.ts";

export interface StoredFile {
  path: string;
  sha256: string;
  meta: Record<string, unknown>;
}

/** Bump when the meaning of a key changes. */
const LAYOUT = "v1";

/**
 * Content-addressed files on disk. An entry is a data file plus a JSON sidecar written last, so an
 * interrupted write is never visible. Every read checks the SHA-256 again.
 */
export class Cache {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  #base(kind: string, key: string): string {
    return join(this.dir, LAYOUT, kind, key.slice(0, 2), key);
  }

  /** A scratch path on the same volume, so that storing it is an atomic rename. */
  temp(extension: string): string {
    const dir = join(this.dir, "tmp");
    mkdirSync(dir, { recursive: true });
    return join(dir, `${process.pid}-${randomUUID()}${extension}`);
  }

  has(kind: string, key: string): boolean {
    return existsSync(`${this.#base(kind, key)}.json`);
  }

  async get(kind: string, key: string): Promise<StoredFile | null> {
    const base = this.#base(kind, key);
    try {
      const side = JSON.parse(readFileSync(`${base}.json`, "utf8")) as { extension: string; sha256: string; meta: Record<string, unknown> };
      const path = base + side.extension;
      if ((await sha256File(path)) !== side.sha256) {
        this.drop(kind, key);
        return null;
      }
      const now = new Date();
      utimesSync(path, now, now);
      return { path, sha256: side.sha256, meta: side.meta };
    } catch {
      return null;
    }
  }

  async put(kind: string, key: string, tempPath: string, meta: Record<string, unknown>): Promise<StoredFile> {
    const base = this.#base(kind, key);
    const extension = extname(tempPath);
    const sha256 = await sha256File(tempPath);
    mkdirSync(dirname(base), { recursive: true });
    renameSync(tempPath, base + extension);
    writeAtomic(`${base}.json`, JSON.stringify({ extension, sha256, meta }));
    return { path: base + extension, sha256, meta };
  }

  drop(kind: string, key: string): void {
    const base = this.#base(kind, key);
    rmSync(`${base}.json`, { force: true });
    const dir = dirname(base);
    if (existsSync(dir)) for (const name of readdirSync(dir)) if (name.startsWith(key)) rmSync(join(dir, name), { force: true });
  }

  readTimeline<T>(id: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, LAYOUT, "timelines", `${id}.json`), "utf8")) as T;
    } catch {
      return null;
    }
  }
  writeTimeline(id: string, value: unknown): void {
    writeAtomic(join(this.dir, LAYOUT, "timelines", `${id}.json`), JSON.stringify(value));
  }

  #entries() {
    const list: { kind: string; key: string; bytes: number; used: number }[] = [];
    for (const kind of ["segments", "audio"]) {
      const root = join(this.dir, LAYOUT, kind);
      if (!existsSync(root)) continue;
      for (const shard of readdirSync(root))
        for (const name of readdirSync(join(root, shard)).filter((n) => !n.endsWith(".json"))) {
          const s = statSync(join(root, shard, name));
          list.push({ kind, key: name.slice(0, name.indexOf(".")), bytes: s.size, used: s.mtimeMs });
        }
    }
    return list;
  }

  stats(): { dir: string; entries: number; bytes: number } {
    const entries = this.#entries();
    return { dir: this.dir, entries: entries.length, bytes: entries.reduce((n, e) => n + e.bytes, 0) };
  }

  /** Removes the least recently used entries until the cache fits. */
  prune(maxBytes: number): { removed: number; freed: number } {
    const entries = this.#entries().sort((a, b) => a.used - b.used);
    let total = entries.reduce((n, e) => n + e.bytes, 0);
    let removed = 0;
    let freed = 0;
    for (const e of entries) {
      if (total <= maxBytes) break;
      this.drop(e.kind, e.key);
      total -= e.bytes;
      freed += e.bytes;
      removed++;
    }
    return { removed, freed };
  }
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}
