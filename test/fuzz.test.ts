/** Random edits to a random film. After each one, the incremental file must equal a render from nothing. */
import { test } from "node:test";
import { Film } from "./film.ts";
import { rng, scenes, type Scene } from "./helpers.ts";

const seed = Number(process.env.FRAMESPARE_SEED ?? 20261226);
const edits = Number(process.env.FRAMESPARE_EDITS ?? 14);

test(`${edits} random edits, seed ${seed}`, { timeout: 600_000 }, async (t) => {
  using film = new Film();
  const random = rng(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const color = () => `hsl(${pick(360)} 80% 60%)`;
  const s: Scene[] = scenes();
  let fade = 6;
  let css = "";
  film.write({ scenes: s, fade });
  await film.render();
  const kinds: [string, () => void][] = [
    ["retitle", () => (s[pick(s.length)]!.text = `Title ${pick(1000)}`)],
    ["recolor", () => (s[pick(s.length)]!.color = color())],
    ["retime", () => (s[pick(s.length)]!.frames = 16 + pick(40))],
    ["change speed", () => (s[pick(s.length)]!.speed = 1 + random() * 5)],
    ["insert", () => s.splice(pick(s.length + 1), 0, { text: `New ${pick(1000)}`, color: color(), frames: 16 + pick(30) })],
    ["delete", () => s.length > 2 && s.splice(pick(s.length), 1)],
    ["swap", () => { const i = pick(s.length - 1); [s[i], s[i + 1]] = [s[i + 1]!, s[i]!]; }],
    ["change fades", () => (fade = pick(10))],
    ["global style", () => (css = `h1{letter-spacing:${pick(5)}px}`)],
    ["style of one scene", () => (css += `section:nth-of-type(${1 + pick(s.length)}) i{border-radius:${pick(30)}px}`)],
  ];
  for (let i = 0; i < edits; i++) {
    const [name, apply] = kinds[pick(kinds.length)]!;
    apply();
    film.write({ scenes: s, fade, css });
    const r = await film.check();
    t.diagnostic(`${name}: ${r.frames.reused} of ${r.frames.total} frames reused`);
  }
});
