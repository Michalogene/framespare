// A process renderer for the tests: a square crosses a field whose colour comes from color.json.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { png } from "../../helpers.ts";

const [data, lie] = process.argv.slice(2);
const colors = JSON.parse(readFileSync(data, "utf8"));
const inputs = (n) => ({ n: n % 40, color: colors[Math.floor(n / 40)] });
const hash = (n) => createHash("sha256").update(JSON.stringify(inputs(n))).digest("hex");
const paint = ({ n, color }) => png(64, 48, (x, y) => (x >= n && x < n + 12 && y >= 18 && y < 30 ? [255, 255, 255] : color));
let captures = 0;
const methods = {
  describe: () => ({ width: 64, height: 48, fps: 30, frames: colors.length * 40, version: "1" }),
  fingerprint: ({ from, to }) => ({ frames: Array.from({ length: to - from }, (_, i) => ({ hash: hash(from + i) })) }),
  // With "lie", captures disagree with the fingerprints that were announced.
  capture: ({ frame }) => ({ hash: lie === "lie" ? `other ${captures++}` : hash(frame), png: paint(inputs(frame)).toString("base64") }),
};
if (lie === "noise") console.log("loading…");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  let reply;
  try {
    reply = lie === "fail" && m.method === "capture" ? { error: "out of paint" } : methods[m.method](m);
  } catch (e) {
    reply = { error: e.message };
  }
  console.log(JSON.stringify({ id: m.id, ...reply }));
});
