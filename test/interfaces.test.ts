// The ways in: a renderer in another process, the command line, and MCP.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openProcess, render } from "../src/index.ts";
import { fixture, tempDir, writeTimeline, scenes } from "./helpers.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const renderer = join(fixture("process"), "renderer.mjs");
const red = [200, 30, 30], green = [30, 160, 60], blue = [40, 60, 200];

function run(args: string[], input?: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args]);
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

test("process renderer: only the edited part is captured, and the file equals a clean render", async () => {
  using tmp = tempDir();
  const data = join(tmp.dir, "colors.json");
  const go = async (colors: number[][], mode?: string, extra = {}) => {
    writeFileSync(data, JSON.stringify(colors));
    const source = await openProcess({ command: [process.execPath, renderer, data, mode ?? ""], id: "p" });
    return render(source, { output: join(tmp.dir, "out.mp4"), cacheDir: join(tmp.dir, "cache"), workers: 2, ...extra });
  };
  await go([red, green, blue]);
  const edited = await go([red, blue, blue]);
  assert.deepEqual(edited.changedRanges, []); // Every one of these frames was already in the third scene.
  const recolored = await go([red, [9, 99, 199], blue]);
  assert.deepEqual(recolored.changedRanges, [[40, 80]]);
  assert.ok(recolored.frames.reused > 0 && recolored.frames.toRender < 100);
  const clean = await go([red, [9, 99, 199], blue], "", { cache: "off", output: join(tmp.dir, "clean.mp4") });
  assert.equal(recolored.sha256, clean.sha256);

  const lied = await go([green, red, green], "lie");
  assert.equal(lied.frames.reused, 0);
  assert.equal((await go([green, red, green], "lie")).frames.reused, 0, "frames that contradict their fingerprints were stored");
  await assert.rejects(go([[1, 2, 3]], "fail"), /out of paint/);
  await assert.rejects(go([[1, 2, 3]], "noise"), /something other than JSON/);
});

test("command line: JSON output and exit codes", async () => {
  using tmp = tempDir();
  const project = join(tmp.dir, "p");
  writeTimeline(project, { scenes: scenes().slice(0, 2) });
  const common = ["--json", "--cache-dir", join(tmp.dir, "cache"), "--workers", "2"];
  const output = join(tmp.dir, "out.mp4");
  const first = await run(["render", project, "-o", output, ...common]);
  assert.equal(first.code, 0, first.err);
  assert.equal(JSON.parse(first.out).frames.total, 69);
  const [plan, verify, missing, wrong, ignored, unknown] = await Promise.all([
    run(["plan", project, ...common]),
    run(["verify", project, "-o", join(tmp.dir, "v.mp4"), ...common]),
    run(["plan", join(tmp.dir, "none.html"), ...common]),
    run(["plan", project, ...common, "--fps", "-3"]),
    run(["plan", project, ...common, "--composition", "Film", "--adapter", "page"]),
    run(["render", project, "--frobnicate"]),
  ]);
  assert.equal(JSON.parse(plan.out).frames.toRender, 0);
  assert.equal(verify.code, 0, verify.err);
  assert.deepEqual([JSON.parse(verify.out).identical, JSON.parse(verify.out).sameBytes], [true, true]);
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.out).error.code, "NOT_FOUND");
  assert.equal(wrong.code, 2);
  assert.match(JSON.parse(ignored.out).error.message, /no option composition/);
  assert.equal(unknown.code, 2);
});

test("MCP: lists its tools, plans, renders, and reports errors as results", async () => {
  using tmp = tempDir();
  const project = join(tmp.dir, "p");
  writeTimeline(project, { scenes: scenes().slice(0, 2) });
  const output = join(tmp.dir, "out.mp4");
  const common = { target: project, cacheDir: join(tmp.dir, "cache"), workers: 2 };
  const calls: [string, object][] = [
    ["initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }],
    ["tools/list", {}],
    ["tools/call", { name: "render", arguments: { ...common, output } }],
    ["tools/call", { name: "plan", arguments: common }],
    ["tools/call", { name: "render", arguments: { target: project } }],
    ["tools/call", { name: "plan", arguments: { ...common, colour: "red" } }],
    ["nope", {}],
  ];
  const input = calls.map(([method, params], id) => JSON.stringify({ jsonrpc: "2.0", id, method, params })).join("\n") + '\n{"jsonrpc":"2.0","method":"notifications/initialized"}\nnot json\n';
  const { out, code } = await run(["mcp"], input);
  assert.equal(code, 0);
  const lines = out.trim().split("\n").map((l) => JSON.parse(l));
  const reply = (id: number | null) => lines.find((l) => l.id === id);
  assert.equal(lines.length, calls.length + 1);
  assert.equal(reply(0).result.serverInfo.name, "framespare");
  assert.deepEqual(reply(1).result.tools.map((t: { name: string }) => t.name), ["plan", "render", "verify", "cache_stats"]);
  assert.equal(reply(2).result.structuredContent.frames.toRender, 69);
  assert.ok(existsSync(output));
  assert.equal(reply(3).result.structuredContent.frames.reused, 69);
  assert.match(reply(4).result.content[0].text, /Missing argument: output, cacheDir/);
  assert.match(reply(5).result.content[0].text, /no option colour/);
  assert.equal(reply(6).error.code, -32601);
  assert.equal(reply(null).error.code, -32700);
});
