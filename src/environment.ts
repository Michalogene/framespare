import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { join } from "node:path";
import { sha256 } from "./util.ts";

/** Changes when a font is installed, removed or updated on this machine. */
export function systemFontsDigest(): string {
  const home = homedir();
  const dirs = {
    win32: [join(process.env.WINDIR ?? "C:/Windows", "Fonts"), join(process.env.LOCALAPPDATA ?? home, "Microsoft/Windows/Fonts")],
    darwin: ["/System/Library/Fonts", "/Library/Fonts", join(home, "Library/Fonts")],
  }[platform() as string] ?? ["/usr/share/fonts", "/usr/local/share/fonts", join(home, ".fonts"), join(home, ".local/share/fonts"), "/etc/fonts"];
  const lines: string[] = [];
  const visit = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) visit(path);
      else
        try {
          const s = statSync(path);
          lines.push(`${path}:${s.size}:${s.mtimeMs}`);
        } catch {
          lines.push(`${path}:unreadable`);
        }
    }
  };
  dirs.forEach(visit);
  return sha256(lines.sort().join("\n"));
}

export const machine = () => ({ platform: platform(), arch: arch(), release: release() });

/** The in-page runtime. Its own text is part of the cache key, so changing how frames are hashed drops old entries. */
export const pageRuntime = readFileSync(new URL("./page/runtime.js", import.meta.url), "utf8");
export const pageRuntimeDigest = sha256(pageRuntime);
