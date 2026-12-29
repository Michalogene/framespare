import { deflateSync } from "node:zlib";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));

export function tempDir(): { dir: string; [Symbol.dispose](): void } {
  const dir = mkdtempSync(join(tmpdir(), "framespare-test-"));
  return { dir, [Symbol.dispose]: () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
export function png(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixel(x, y).forEach((v, i) => (raw[y * (width * 3 + 1) + 1 + x * 3 + i] = v));
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export const font = (family: "inter" | "space-grotesk", weight = 400) =>
  fileURLToPath(new URL(`../node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`, import.meta.url));

/** Copies the kitchen-sink page into `dir` with its generated assets. */
export function kitchen(dir: string): void {
  mkdirSync(dir, { recursive: true });
  cpSync(fixture("kitchen"), dir, { recursive: true });
  cpSync(font("inter"), join(dir, "font.woff2"));
  cpSync(font("inter", 700), join(dir, "unused.woff2"));
  writeFileSync(join(dir, "a.png"), png(36, 36, (x, y) => [x * 7, y * 7, 128]));
  writeFileSync(join(dir, "b.png"), png(20, 20, (x) => [x * 12, 40, 90]));
  writeFileSync(join(dir, "bg.png"), png(20, 20, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? [250, 200, 40] : [30, 90, 200]));
  writeFileSync(join(dir, "mask.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18"/></svg>');
  if (!existsSync(join(dir, "font.woff2"))) throw new Error("run npm install first");
}

export interface Scene {
  text: string;
  color: string;
  frames: number;
  speed?: number;
  image?: string;
}
export interface TimelineProject {
  scenes: Scene[];
  /** Frames during which neighbours crossfade. */
  fade?: number;
  css?: string;
  /** Extra script. Runs once; may define window.extra(n). */
  script?: string;
  body?: string;
  audio?: { src: string; start?: number; volume?: number }[];
}
export const scenes = (): Scene[] => [
  { text: "Alpha", color: "#48f", frames: 34 },
  { text: "Bravo", color: "#fa4", frames: 41 },
  { text: "Charlie", color: "#4c8", frames: 38 },
  { text: "Delta", color: "#e5a", frames: 37 },
];

/** Writes a small multi-scene film with crossfades as one HTML file. */
export function writeTimeline(dir: string, p: TimelineProject): void {
  mkdirSync(dir, { recursive: true });
  const fade = p.fade ?? 6;
  writeFileSync(
    join(dir, "index.html"),
    `<!doctype html><meta charset=utf-8><style>body{margin:0;background:#101522;color:#fff;font:600 26px Arial}
section{position:absolute;inset:0;visibility:hidden}h1{margin:14px;font-size:26px}i{position:absolute;top:80px;width:60px;height:60px;border-radius:10px}img{position:absolute;right:8px;top:8px}
${p.css ?? ""}</style>${p.scenes.map((s) => `<section><h1>${s.text}</h1><i style="background:${s.color}"></i>${s.image ? `<img src="${s.image}">` : ""}</section>`).join("\n")}
${p.body ?? ""}<script>
const lengths=${JSON.stringify(p.scenes.map((s) => [s.frames, s.speed ?? 3]))},fade=${fade},els=[...document.querySelectorAll("section")];
let at=0;const starts=lengths.map(([l])=>{const s=at;at+=l-fade;return s});
window.framespare={width:320,height:180,fps:30,frames:at+fade,audio:${JSON.stringify(p.audio ?? [])},seek(n){
els.forEach((el,i)=>{const k=n-starts[i],[l,v]=lengths[i];const on=k>=0&&k<l;el.style.visibility=on?"visible":"hidden";
el.style.opacity=on&&i&&k<fade?(k+1)/(fade+1):1;// Titles settle after an entrance, which is where Chrome keeps traces of earlier frames.
const e=Math.max(0,12-k);el.children[0].style.transform="translate("+e*1.3+"px,"+e*2.7+"px) rotate("+e+"deg)";
el.children[1].style.transform="translateX("+k*v+"px) rotate("+k*2+"deg)"});
if(window.extra)return window.extra(n)}};
${p.script ?? ""}</script>`,
  );
}

/** Seeded, so that a failure can be repeated. */
export function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
