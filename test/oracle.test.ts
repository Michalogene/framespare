/**
 * The property everything else rests on: equal fingerprints mean equal pixels.
 *
 * Each case changes one thing about a page that uses many paint features, then compares the fingerprint
 * and the real screenshot of several frames with the unchanged page.
 *   - pixels differ and fingerprints agree: a stale frame would ship. Always a failure.
 *   - pixels agree and fingerprints differ: wasted work. A failure only for cases marked `precise`.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PageSource } from "../src/index.ts";
import type { FrameWorker } from "../src/index.ts";
import { sha256 } from "../src/util.ts";
import { font, kitchen, png, tempDir } from "./helpers.ts";

const FRAMES = [0, 23];
type Look = { hash: string; pixels: string }[];
const look = async (w: FrameWorker): Promise<Look> => {
  const list: Look = [];
  for (const n of FRAMES) {
    const c = await w.capture(n);
    assert.deepEqual(c.fingerprint.volatile, [], "the fixture must be fully observable");
    list.push({ hash: c.fingerprint.hash, pixels: sha256(c.image) });
  }
  return list;
};

const tmp = tempDir();
after(() => tmp[Symbol.dispose]());
const css = (text: string) => `const s=document.createElement("style");s.textContent=${JSON.stringify(text)};document.head.append(s)`;

// Each must change pixels in at least one frame, and the fingerprint wherever it does.
const visible: Record<string, string> = {
  "text content": `$("ul").children[0].firstChild.data="uno"`,
  "text, same length and width": `$("ul").children[0].firstChild.data="eno"`,
  "class toggled": `$("badge").classList.remove("badge")`,
  "inline color": `$("hp").remove();$("t").style.color="#f00"`,
  "custom property": `document.documentElement.style.setProperty("--accent","#f00")`,
  "custom property in a rule": css(":root{--accent:#0f0}"),
  "rule through insertRule": `$("main").sheet.insertRule(".cell{border:1px solid red}",$("main").sheet.cssRules.length)`,
  "rule edited in place": `for(const r of $("main").sheet.cssRules)if(r.selectorText===".blend")r.style.background="#0a3"`,
  "adopted stylesheet": `const s=new CSSStyleSheet();s.replaceSync("li{letter-spacing:1px}");document.adoptedStyleSheets=[s]`,
  "keyframes edited": css("@keyframes spin{to{transform:rotate(180deg) scale(.5)}}"),
  "animation duration": css(".spin{animation-duration:3s}"),
  "animation easing": css(".spin{animation-timing-function:ease-in}"),
  "pseudo-element content": css('.badge::before{content:"old "}'),
  "pseudo-element color": css(".badge::after{color:#f0f}"),
  "new pseudo-element": css('#c7::before{content:"";position:absolute;inset:auto 0 0 0;height:4px;background:red}'),
  "counter changed by a hidden element": `$("hp").classList.remove("count")`,
  "first-letter": css(".first::first-letter{color:#f00}"),
  "list marker type": `$("ul").style.listStyleType="square"`,
  "nth-child after inserting a sibling": `$("ul").prepend(document.createElement("li"))`,
  "z-order": `$("clip").style.position="relative";$("clip").style.zIndex=2`,
  "blend mode": css(".blend{mix-blend-mode:difference}"),
  "backdrop filter": css(".glass{backdrop-filter:blur(1px) invert(1)}"),
  "box shadow": css("#c1{box-shadow:inset 0 0 9px #f00}"),
  "tiny transform": `$("c1").style.transform="translateX(0.37px)"`,
  "perspective": css(".persp{perspective:60px}"),
  "transform origin": `$("flip").style.transformOrigin="0 0"`,
  "layout shift from a grid gap": css(":root{--gap:9px}"),
  "root font size": css("body{font-size:15px}"),
  "direction": `document.documentElement.dir="rtl"`,
  "canvas 2d content": `kit.canvasText="3d"`,
  "canvas 2d motion": `kit.speed=2`,
  "canvas 2d size": `$("cv").width=30`,
  "webgl content": `kit.glColor=.9`,
  "shadow DOM text": `kit.shadow.getElementById("sh").textContent="other"`,
  "shadow DOM style": `kit.shadow.querySelector("style").textContent="em{color:#f00}"`,
  "input value": `$("in").value="other"`,
  "scroll position": `$("scroller").scrollTop=9`,
  "svg path data": `$("path").setAttribute("d","M5 40 Q30 5 60 40 T115 20")`,
  "svg polygon points": `$("poly").setAttribute("points","90,55 110,55 100,65")`,
  "svg viewBox": `$("svg").setAttribute("viewBox","0 0 130 90")`,
  "svg text": `$("stx").textContent="gvs"`,
  "referenced gradient stop": `$("st").setAttribute("stop-color","#ff0")`,
  "referenced gradient stop from CSS": css("#st{stop-color:#0ff}"),
  "referenced clip path": `$("cpc").setAttribute("r",".3")`,
  "referenced filter": `$("blur").setAttribute("stdDeviation","3")`,
  "referenced <use> target": `$("symr").setAttribute("fill","#f0f")`,
  "referenced <use> target from CSS": css("#symr{fill:#0f0}"),
  "image src": `$("img").src="b.png"`,
  "css background url": `$("pic").style.backgroundImage="url(b.png)"`,
  "background from a data url": `$("pic").style.backgroundImage='url("data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2220%22 height=%2220%22><rect width=%2220%22 height=%2210%22 fill=%22red%22/></svg>")'`,
  "script font face over the same family": `const f=new FontFace("Demo","url(other.woff2)");document.fonts.add(f)`,
  "script font face from bytes": `fetch("other.woff2").then(r=>r.arrayBuffer()).then(b=>{const f=new FontFace("Demo",b);document.fonts.add(f);return f.load()})`,
  "hidden scene shown": `$("hiddenScene").style.visibility="visible"`,
  "faded group shown": `$("fade").style.opacity="0.4"`,
  "element removed": `$("glass").remove()`,
  "element reordered": `$("grid").append($("c1"))`,
  "page zoom": `document.body.style.zoom="1.02"`,
  "web animation": `$("ul").animate({opacity:[1,.2]},{duration:1500,fill:"both"})`,
  "web animation of an inherited property": `$("ul").animate({color:["#fff","#f00"]},{duration:1500,fill:"both"})`,
  "web animation on a pseudo-element": `$("badge").animate({color:["#fff","#f00"]},{duration:1500,fill:"both",pseudoElement:"::before"})`,
};

// These change the page but no pixel, and must not cost a render.
const precise: Record<string, string> = {
  "nothing": ``,
  "text in a hidden scene": `$("hp").textContent="changed while hidden"`,
  "image in a hidden scene": `$("himg").src="a.png"`,
  "text in a fully transparent group": `$("fp").textContent="changed"`,
  "unused custom property": css(":root{--unused:2}"),
  "unused rule": css(".nothing-has-this-class{color:red}"),
  "renamed class with the same style": `for(const r of $("main").sheet.cssRules)if(r.selectorText===".glass")r.selectorText=".frost";$("glass").className="frost"`,
  "data attribute": `$("c1").dataset.note="x"`,
  "same image under another url": `$("img").src="a.png?v=2"`,
  "unused font face": `for(const r of [...$("main").sheet.cssRules])if(r.cssText.includes("Unused"))r.style.setProperty("src","url(other.woff2)")`,
};

const mutation = new AsyncLocalStorage<string>();
let source: PageSource;
let base: Look;
before(async () => {
  kitchen(tmp.dir);
  cpSync(font("space-grotesk"), join(tmp.dir, "other.woff2"));
  source = await PageSource.open({ target: tmp.dir }, {
    prepare: async (page) => {
      const script = mutation.getStore();
      if (script) await page.evaluate(`(async()=>{${script.startsWith("fetch") ? "await " : ""}${script}})()`);
    },
  });
  const w = await source.openWorker();
  base = await look(w);
  await w.close();
});
after(() => source?.close());

/** Applies a mutation to a new page before its first frame, exactly as an edit to the project would. */
const mutated = async (script: string): Promise<Look> => {
  const w = await mutation.run(script, () => source.openWorker());
  try {
    return await look(w);
  } finally {
    await w.close();
  }
};

const batch = (title: string, cases: Record<string, string>, check: (name: string, seen: Look) => void) =>
  test(title, { timeout: 300_000 }, async (t) => {
    const queue = Object.entries(cases);
    const results: [string, Look | Error][] = [];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let c = queue.shift(); c; c = queue.shift()) results.push([c[0], await mutated(c[1]).catch((e: Error) => e)]);
      }),
    );
    for (const [name, seen] of results)
      await t.test(name, () => {
        if (seen instanceof Error) throw seen;
        check(name, seen);
      });
  });

batch("a visible change is never missed", visible, (_, seen) => {
  assert.ok(seen.some((s, i) => s.pixels !== base[i]!.pixels), "the case must change at least one pixel to mean anything");
  seen.forEach((s, i) => {
    if (s.pixels !== base[i]!.pixels) assert.notEqual(s.hash, base[i]!.hash, `frame ${FRAMES[i]}: pixels changed but the fingerprint did not`);
  });
});

batch("an invisible change costs nothing", precise, (_, seen) => {
  seen.forEach((s, i) => {
    assert.equal(s.pixels, base[i]!.pixels, "the case must not change pixels");
    assert.equal(s.hash, base[i]!.hash, `frame ${FRAMES[i]} would be rendered again for nothing`);
  });
});

test("changed file contents under the same url are seen", { timeout: 120_000 }, async () => {
  const swaps: [string, () => void][] = [
    ["image", () => writeFileSync(join(tmp.dir, "a.png"), png(36, 36, (x, y) => [y * 7, x * 7, 10]))],
    ["css background", () => writeFileSync(join(tmp.dir, "bg.png"), png(20, 20, () => [9, 200, 9]))],
    ["svg mask", () => writeFileSync(join(tmp.dir, "mask.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="20" height="40"/></svg>')],
    ["font", () => cpSync(font("space-grotesk"), join(tmp.dir, "font.woff2"))],
  ];
  for (const [name, swap] of swaps) {
    kitchen(tmp.dir);
    swap();
    const seen = await mutated("");
    seen.forEach((s, i) => {
      assert.notEqual(s.pixels, base[i]!.pixels, `${name}: must change pixels`);
      assert.notEqual(s.hash, base[i]!.hash, `${name}: stale`);
    });
  }
  kitchen(tmp.dir);
});

test("the style memo never changes a fingerprint", async () => {
  const w = await source.openWorker();
  const order = [0, 1, 2, 30, 31, 5, 59, 0];
  const warm = [];
  for (const n of order) warm.push((await w.fingerprint(n, n + 1))[0]!.hash);
  await w.close();
  for (const [i, n] of order.entries()) assert.equal(warm[i], (await source.record(n, false)).hash, `frame ${n}`);
});
