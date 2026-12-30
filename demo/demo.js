// The demo film. Every number and every coloured cell comes from data.json, which demo/build.mjs
// writes from measured benchmark results.
const data = await fetch("data.json").then((r) => r.json());
const stage = document.getElementById("stage");
const fps = 30;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const out = (x) => 1 - (1 - clamp(x)) ** 4;
const inOut = (x) => ((x = clamp(x)), x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2);
const el = (parent, tag, cls = "", html = "") => {
  const e = parent.appendChild(document.createElement(tag));
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
};
const n = (x) => Math.round(x).toLocaleString("en-US");
const clock = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.floor(s % 60)).padStart(2, "0")} s` : `${s.toFixed(1)} s`);
const enter = (e, t, at) => {
  const k = out((t - at) / 0.7);
  e.style.opacity = k.toFixed(4);
  e.style.transform = `translateY(${((1 - k) * 36).toFixed(3)}px)`;
};
const KEPT = "#4d5a49", DRAWN = "#ff6a2b", IDLE = "#23261f";
const { full, edit, ripple, first } = data;
const statusOf = (map) => {
  const cells = [];
  for (const [from, to, status] of map) for (let i = from; i < to; i++) cells.push(status === "rendered" || status === "uncacheable");
  return cells;
};
const canvas = (parent, x, y, w, h) => {
  const c = el(parent, "canvas");
  c.width = w;
  c.height = h;
  c.style.left = `${x}px`;
  c.style.top = `${y}px`;
  return c.getContext("2d");
};

const scenes = [
  // One line of the project changes.
  [5.5, (s) => {
    const h = el(s, "h1", "", "One line changes in a one-minute 4K film."), code = el(s, "div", "code");
    return (t) => {
      enter(h, t, 0.1);
      enter(code, t, 0.8);
      const k = clamp((t - 2.2) / 1.1), from = "72", to = "96";
      const value = k < 0.5 ? from.slice(0, 2 - Math.floor(k * 4.99)) : to.slice(0, Math.floor((k - 0.5) * 4.01));
      code.innerHTML = `{ "kind": "number", "value": 98.6,\n  "title": "forecast accuracy at <em>${k <= 0 ? from : value}</em> hours" }`;
    };
  }],
  // Every frame is checked. The changed ones light up.
  [8, (s) => {
    const cells = statusOf(edit.map), changed = cells.map(() => false);
    for (const [a, b] of edit.changed) changed.fill(true, a, b);
    const h = el(s, "h2", "", `FrameSpare checks all ${n(edit.total)} frames in ${clock(edit.phases.analyze / 1000)}`);
    const p = el(s, "p");
    const g = canvas(s, 120, 400, 1680, 560), cols = 75, rows = Math.ceil(edit.total / cols), w = 1680 / cols, r = 560 / rows;
    const count = changed.filter(Boolean).length;
    return (t) => {
      enter(h, t, 0.1);
      enter(p, t, 0.4);
      const seen = inOut((t - 0.7) / 3) * edit.total, reveal = clamp((t - 4.3) / 0.8);
      p.innerHTML = reveal <= 0 ? "It runs the project and hashes what each frame would paint. Nothing is drawn yet." : `<b>${n(count)}</b> would look different, crossfades included. With their segments, <b>${n(edit.frames)}</b> frames need drawing.`;
      g.clearRect(0, 0, 1680, 560);
      for (let i = 0; i < edit.total; i++) {
        const x = (i % cols) * w, y = Math.floor(i / cols) * r;
        g.fillStyle = i < seen ? (reveal && cells[i] ? DRAWN : KEPT) : IDLE;
        g.globalAlpha = reveal && cells[i] && !changed[i] ? 0.45 : 1;
        g.fillRect(x, y, w - 3, r - 3);
      }
      g.globalAlpha = 1;
    };
  }],
  // Both renders on one clock.
  [11, (s) => {
    const speed = full.seconds / 7.2;
    const h = el(s, "h2", "", "Same edit, same machine, same settings"), p = el(s, "p", "", `Median of three rounds, played ${Math.round(speed)} times faster. The full renderer is our own baseline.`);
    const lane = (top, name) => {
      const l = el(s, "div", "lane");
      l.style.top = `${top}px`;
      const head = el(l, "div", "name", `<span>${name}</span>`), time = el(head, "span", "clock"), track = el(l, "div", "track");
      return { l, time, track };
    };
    const a = lane(400, "Conventional full render"), b = lane(690, "FrameSpare");
    const bar = el(a.track, "i");
    bar.style.background = DRAWN;
    const g = canvas(b.track, 0, 0, 1680, 74), cells = edit.map;
    const drawnFrames = edit.map.filter((m) => m[2] !== "reused").reduce((sum, m) => sum + m[1] - m[0], 0);
    return (t) => {
      enter(h, t, 0.1);
      enter(p, t, 0.3);
      enter(a.l, t, 0.5);
      enter(b.l, t, 0.6);
      const now = Math.max(0, t - 1.4) * speed;
      a.time.textContent = clock(Math.min(now, full.seconds));
      b.time.textContent = clock(Math.min(now, edit.seconds));
      a.time.style.color = now >= full.seconds ? "#f3f1e7" : "#9b9c8f";
      b.time.style.color = now >= edit.seconds ? "#f3f1e7" : "#9b9c8f";
      bar.style.width = `${(clamp(now / full.seconds) * 100).toFixed(3)}%`;
      g.clearRect(0, 0, 1680, 74);
      const scale = 1680 / edit.total, analysed = clamp((now * 1000) / edit.phases.analyze);
      let left = clamp((now * 1000 - edit.phases.analyze) / Math.max(1, edit.phases.render)) * drawnFrames;
      for (const [from, to, status] of cells) {
        if (status === "reused") {
          g.fillStyle = KEPT;
          g.fillRect(from * scale, 0, Math.max(0, Math.min(to, analysed * edit.total) - from) * scale - 2, 74);
        } else {
          const part = Math.min(left, to - from);
          left -= part;
          g.fillStyle = DRAWN;
          if (part > 0) g.fillRect(from * scale, 0, part * scale - 2, 74);
        }
      }
    };
  }],
  // The result.
  [6.5, (s) => {
    const h = el(s, "h2", "", edit.identical ? "Byte-identical to a render from nothing" : "The changed frame, before and after");
    const box = el(s, "div", "shots");
    const a = el(box, "div", "", `<img src="before.png"><span>Before</span>`), b = el(box, "div", "", `<img src="after.png"><span>After, from the incremental render</span>`);
    const hash = el(s, "div", "hash", edit.identical ? `SHA-256 of the incremental render <b>${edit.sha256.slice(0, 40)}…</b><br>SHA-256 of a render from nothing&nbsp;&nbsp; <b>${edit.sha256.slice(0, 40)}…</b>` : "");
    return (t) => {
      enter(h, t, 0.1);
      enter(a, t, 0.5);
      enter(b, t, 0.8);
      enter(hash, t, 1.7);
    };
  }],
  // Time inserted near the start.
  [8.5, (s) => {
    const h = el(s, "h2", "", "Insert time, and the rest is recognised"), p = el(s, "p");
    p.innerHTML = `The second scene gets 2 seconds longer. Every later frame changes place, and <b>${n(ripple.total - ripple.frames)}</b> of ${n(ripple.total)} are reused.`;
    const g = canvas(s, 120, 430, 1680, 480), scale = 1680 / ripple.total;
    const shift = ripple.total - first.total;
    const hits = ripple.map.filter((m) => m[2] !== "reused"), insert = hits[0][0];
    return (t) => {
      enter(h, t, 0.1);
      enter(p, t, 0.4);
      const k = inOut((t - 2.4) / 1.6), show = clamp((t - 4) / 0.6), lines = clamp((t - 1) / 0.8);
      g.clearRect(0, 0, 1680, 480);
      g.globalAlpha = lines;
      g.fillStyle = "#9b9c8f";
      g.font = "500 30px Display";
      g.fillText("Before", 0, 32);
      g.fillText("After", 0, 292);
      for (const [from, to] of first.map) {
        g.fillStyle = KEPT;
        g.fillRect(from * scale, 54, (to - from) * scale - 2, 110);
      }
      for (const [from, to, status] of ripple.map) {
        const kept = status === "reused", moved = kept && from > insert ? (1 - k) * shift : 0;
        g.fillStyle = kept ? KEPT : DRAWN;
        g.globalAlpha = kept ? lines : show;
        g.fillRect((from - moved) * scale, 314, (to - from) * scale - 2, 110);
      }
      g.globalAlpha = 1;
    };
  }],
  // The claim, and the cases that gain nothing.
  [10, (s) => {
    const h = el(s, "h2", "", "Small edits gain. The rest does not."), box = el(s, "div", "rows");
    const most = Math.max(...data.rows.map((r) => r.share));
    const rows = data.rows.map((r) => {
      const row = el(box, "div", "row", `<span>${r.label}</span>`), bar = el(row, "div", "bar");
      return { row, i: el(bar, "i"), text: el(bar, "span", "", r.text), r };
    });
    const p = el(s, "p", "fine", "Render time as a share of a conventional full render: our own renderer, with the same browser, workers and CRF. One film on one Windows laptop. Remotion and HyperFrames were not measured at 4K.");
    return (t) => {
      enter(h, t, 0.1);
      rows.forEach(({ row, i, r }, k) => {
        enter(row, t, 0.4 + k * 0.14);
        i.style.width = `${((r.share / most) * 480 * out((t - 0.7 - k * 0.14) / 1.4)).toFixed(2)}px`;
      });
      enter(p, t, 1.8);
    };
  }],
  [5, (s) => {
    const h = el(s, "h1", "", "FrameSpare"), p = el(s, "p", "", "Incremental rendering for video made with code. Version 0.1.1, tested on Windows 11. macOS and Linux are untested."), c = el(s, "div", "cmd", "framespare render film/ -o film.mp4");
    s.style.paddingTop = "380px";
    return (t) => (enter(h, t, 0.1), enter(p, t, 0.5), enter(c, t, 1));
  }],
];

let at = 0;
const list = scenes.map(([seconds, make]) => {
  const root = el(stage, "section"), draw = make(root), from = at, frames = Math.round(seconds * fps);
  at += frames;
  return (f) => {
    const k = f - from, on = k >= 0 && k < frames;
    root.style.display = on ? "" : "none";
    if (!on) return;
    root.style.opacity = clamp((frames - k) / 9).toFixed(4);
    draw(k / fps);
  };
});
await document.fonts.load("500 30px Display");
window.framespare = { width: 1920, height: 1080, fps, frames: at, ready: document.fonts.ready, seek: (f) => list.forEach((show) => show(f)) };
