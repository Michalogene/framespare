// The film is a function of the frame number. Every scene keeps its own clock, so moving a scene does not change it.
const film = await fetch("film.json").then((r) => r.json());
const { fps, fade } = film;
const stage = document.getElementById("stage");

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const out = (x) => 1 - (1 - clamp(x)) ** 4;
const back = (x) => ((x = clamp(x) - 1), 1 + 2.4 * x ** 3 + 1.4 * x ** 2);
const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const el = (parent, tag, cls = "", text = "") => {
  const e = parent.appendChild(document.createElement(tag));
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};
const ns = "http://www.w3.org/2000/svg";
const svgEl = (parent, tag, attrs = {}) => {
  const e = parent.appendChild(document.createElementNS(ns, tag));
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};
const px = (n) => `${n.toFixed(3)}px`;

/** Letters that rise into place one after the other. */
function letters(parent, tag, text) {
  const spans = [...text].map((c) => c);
  const e = el(parent, tag);
  const parts = spans.map((c) => el(e, "span", "", c));
  return (t, delay = 0) =>
    parts.forEach((p, i) => {
      const k = out((t - delay - i * 0.028) / 0.75);
      p.style.opacity = k.toFixed(4);
      p.style.transform = `translateY(${px((1 - k) * 90)}) rotate(${((1 - k) * 9).toFixed(3)}deg)`;
    });
}
function note(parent, text, cls = "note") {
  const e = el(parent, "div", cls, text ?? "");
  return (t, delay) => {
    const k = out((t - delay) / 0.8);
    e.style.opacity = k.toFixed(4);
    e.style.transform = `translateX(${px((1 - k) * -40)})`;
  };
}

const kinds = {
  title(page, s) {
    page.style.paddingTop = "370px";
    const h = letters(page, "h1", s.title), n = note(page, s.note);
    return (t) => (h(t, 0.25), n(t, 1.1));
  },
  chart(page, s) {
    const h = letters(page, "h2", s.title), n = note(page, s.note);
    const seed = s.title.length;
    const box = el(page, "div", "bars");
    const values = Array.from({ length: 48 }, (_, i) => 0.3 + 0.32 * Math.sin(i / 5 + seed) + 0.3 * noise(i + seed * 50));
    const bars = values.map((_, i) => {
      const b = el(box, "i");
      b.style.background = `linear-gradient(${s.accent}, ${s.accent2})`;
      b.style.opacity = 0.55 + 0.45 * (i / 48);
      return b;
    });
    const svg = svgEl(page, "svg", { width: 1920, height: 1080 });
    const line = svgEl(svg, "path", { fill: "none", stroke: "#fff", "stroke-width": 5, "stroke-linecap": "round", "stroke-linejoin": "round" });
    return (t) => {
      h(t, 0.2);
      n(t, 0.7);
      const heights = values.map((v, i) => clamp(v + 0.03 * Math.sin(t * 2 + i / 3), 0.04, 1) * back((t - 0.6 - i * 0.025) / 0.9));
      bars.forEach((b, i) => (b.style.height = px(Math.max(2, heights[i] * 560))));
      const shown = heights.slice(0, Math.max(2, Math.ceil(clamp((t - 1.2) / 2) * 48)));
      line.setAttribute("d", shown.map((v, i) => `${i ? "L" : "M"}${(158 + i * 34.15).toFixed(2)} ${(880 - v * 560).toFixed(2)}`).join(""));
      line.style.opacity = clamp((t - 1.2) * 3);
    };
  },
  cards(page, s) {
    const h = letters(page, "h2", s.title);
    page.style.perspective = "1700px";
    const deck = el(page, "div", "deck");
    const cards = s.items.map((name, i) => {
      const c = el(deck, "div", "card", name);
      const b = el(c, "b"), u = el(c, "u");
      u.style.background = `linear-gradient(90deg, ${s.accent}, ${s.accent2})`;
      return { c, b, u, value: Math.round(20 + noise(i + name.length * 9) * 960) };
    });
    return (t) => {
      h(t, 0.2);
      deck.style.transform = `rotateX(${(26 - 20 * out(t / 3)).toFixed(3)}deg) rotateY(${(Math.sin(t * 0.7) * 7).toFixed(3)}deg)`;
      cards.forEach(({ c, b, u, value }, i) => {
        const k = back((t - 0.5 - i * 0.09) / 0.9), g = out((t - 0.9 - i * 0.09) / 1.8);
        c.style.opacity = clamp((t - 0.5 - i * 0.09) * 4);
        c.style.transform = `translate3d(0, ${px((1 - k) * 260)}, ${px(Math.sin(t * 1.4 + i) * 34)})`;
        b.textContent = String(Math.round(value * g));
        u.style.transform = `scaleX(${(g * (0.35 + 0.65 * noise(i + 3))).toFixed(4)})`;
      });
    };
  },
  number(page, s) {
    const big = el(page, "div", "big");
    big.style.background = `linear-gradient(120deg, ${s.accent}, ${s.accent2})`;
    big.style.webkitBackgroundClip = "text";
    big.style.color = "transparent";
    const h = letters(page, "h2", s.title), n = note(page, s.note);
    return (t) => {
      big.textContent = `${(s.value * out((t - 0.2) / 2.4)).toFixed(1)}%`;
      big.style.transform = `translateX(${px(-20 + t * 9)})`;
      h(t, 0.8);
      n(t, 1.6);
    };
  },
  globe(page, s) {
    const canvas = el(page, "canvas");
    canvas.width = canvas.height = 1000;
    canvas.style.cssText = "position:absolute;right:40px;top:40px";
    const g = canvas.getContext("2d");
    const points = Array.from({ length: 1500 }, (_, i) => {
      const y = 1 - (2 * (i + 0.5)) / 1500, r = Math.sqrt(1 - y * y), a = i * 2.399963;
      return [Math.cos(a) * r, y, Math.sin(a) * r, noise(i)];
    });
    const box = el(page, "div");
    box.style.cssText = "position:absolute;left:140px;top:420px;width:760px;zoom:.86";
    const h = letters(box, "h1", s.title), n = note(box, s.note);
    return (t) => {
      h(t, 0.25);
      n(t, 1);
      const turn = t * 0.35, size = 430 * out(t / 1.6);
      g.clearRect(0, 0, 1000, 1000);
      for (const [x, y, z, k] of points) {
        const X = x * Math.cos(turn) + z * Math.sin(turn), Z = z * Math.cos(turn) - x * Math.sin(turn);
        const near = (Z + 1) / 2, pulse = k > 0.93 ? 1 + 1.6 * Math.abs(Math.sin(t * 2 + k * 90)) : 1;
        g.globalAlpha = 0.12 + 0.88 * near ** 2;
        g.fillStyle = k > 0.93 ? "#fff" : k > 0.5 ? s.accent : s.accent2;
        g.beginPath();
        g.arc(500 + X * size, 500 + y * size, (1.4 + 3.2 * near) * pulse, 0, 7);
        g.fill();
      }
    };
  },
  routes(page, s) {
    const svg = svgEl(page, "svg", { width: 1920, height: 1080 });
    const routes = Array.from({ length: 16 }, (_, i) => {
      const x = 760 + noise(i) * 420, y = 330 + noise(i + 40) * 620, X = 1340 + noise(i + 80) * 480, Y = 160 + noise(i + 120) * 760;
      const path = svgEl(svg, "path", { d: `M${x} ${y}Q${(x + X) / 2} ${Math.min(y, Y) - 190} ${X} ${Y}`, fill: "none", stroke: i % 3 ? s.accent : "#fff", "stroke-width": 3 + noise(i) * 3, "stroke-linecap": "round", pathLength: 1, "stroke-dasharray": "1 2" });
      return { path, a: svgEl(svg, "circle", { cx: x, cy: y, fill: s.accent2 }), b: svgEl(svg, "circle", { cx: X, cy: Y, fill: "#fff" }) };
    });
    const box = el(page, "div");
    box.style.width = "900px";
    const h = letters(box, "h2", s.title), n = note(box, s.note);
    return (t) => {
      h(t, 0.2);
      n(t, 1.2);
      routes.forEach(({ path, a, b }, i) => {
        const k = out((t - 0.4 - i * 0.11) / 1.7);
        path.style.strokeDashoffset = (1 - k).toFixed(4);
        path.style.opacity = k ? 0.85 : 0;
        a.setAttribute("r", (10 * out((t - 0.3 - i * 0.11) / 0.4) + 3 * Math.sin(t * 3 + i)).toFixed(3).replace("-", ""));
        b.setAttribute("r", (13 * back((t - 1.6 - i * 0.11) / 0.5)).toFixed(3).replace("-", ""));
      });
    };
  },
};

let at = 0;
const scenes = film.scenes.map((s) => {
  const root = el(stage, "section");
  const glows = [s.accent2, s.accent, s.accent2].map((color, i) => {
    const g = el(root, "div", "glow");
    g.style.background = `radial-gradient(closest-side, ${color}${i === 1 ? "38" : "70"}, transparent)`;
    return g;
  });
  const grid = el(root, "div", "grid");
  const page = el(root, "div", "page");
  const draw = kinds[s.kind](page, s);
  if (s.kind !== "title") el(root, "div", "tag", "Meridian");
  const frames = Math.round(s.seconds * fps), from = at;
  at += frames - fade;
  return {
    from, frames,
    show(k, first) {
      const visible = k >= 0 && k < frames;
      root.style.display = visible ? "" : "none";
      if (!visible) return;
      const t = k / fps;
      root.style.opacity = first ? 1 : clamp((k + 1) / (fade + 1)).toFixed(4);
      glows.forEach((g, i) => (g.style.transform = `translate(${px(-300 + i * 620 + Math.sin(t * 0.5 + i * 2) * 170)}, ${px(-420 + (i % 2) * 520 + Math.cos(t * 0.43 + i) * 150)})`));
      grid.style.transform = `translate(${px(-t * 14)}, ${px(t * 9)})`;
      draw(t);
    },
  };
});

window.framespare = {
  width: 1920, height: 1080, fps, frames: at + fade, audio: [{ src: film.audio ?? "bed.m4a", volume: film.volume ?? 0.8 }],
  ready: document.fonts.ready,
  seek: (n) => scenes.forEach((s, i) => s.show(n - s.from, i === 0)),
};
