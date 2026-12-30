/**
 * FrameSpare page runtime. Injected before any page script.
 *
 * It answers one question: "what would the browser paint at frame n?", as a SHA-256 over every
 * input of the paint step (visible boxes, computed styles, text and its geometry, image, font and
 * canvas content). Anything it cannot observe is reported as `volatile`, and a volatile frame is
 * never reused. docs/correctness.md lists what is covered and what is not.
 */
(() => {
  if (window.__framespare) return;

  // Natives, taken before the page can patch them.
  const N = {
    gcs: window.getComputedStyle.bind(window),
    fetch: window.fetch.bind(window),
    raf: window.requestAnimationFrame.bind(window),
    setTimeout: window.setTimeout.bind(window),
    clearTimeout: window.clearTimeout.bind(window),
    now: performance.now.bind(performance),
    Image: window.Image,
    TextEncoder: window.TextEncoder,
    getContext: HTMLCanvasElement.prototype.getContext,
    subtle: crypto.subtle,
    error: console.error.bind(console),
  };
  const cfg = { preserveWebgl: false, settleTimeoutMs: 30000, memo: true, seedRandom: false, ...(window.__framespareConfig || {}) };
  const enc = new N.TextEncoder();

  /* ---------------------------------------------------------------- instrumentation */

  const canvasInfo = new WeakMap();
  const instrument = (proto) => {
    const original = proto.getContext;
    proto.getContext = function (type, attrs) {
      const gl = type === "webgl" || type === "webgl2" || type === "experimental-webgl";
      if (gl && cfg.preserveWebgl) attrs = { ...attrs, preserveDrawingBuffer: true };
      const ctx = original.call(this, type, attrs);
      if (ctx && !canvasInfo.has(this)) canvasInfo.set(this, { type, gl, ctx });
      return ctx;
    };
  };
  instrument(HTMLCanvasElement.prototype);
  if (HTMLCanvasElement.prototype.transferControlToOffscreen) {
    const original = HTMLCanvasElement.prototype.transferControlToOffscreen;
    HTMLCanvasElement.prototype.transferControlToOffscreen = function () {
      canvasInfo.set(this, { type: "offscreen" });
      return original.call(this);
    };
  }
  const closedRoots = new WeakMap();
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    const root = attach.call(this, init);
    closedRoots.set(this, root);
    return root;
  };
  // A FontFace made in script does not expose its source, so remember it here.
  const fontSource = new WeakMap();
  if (window.FontFace) {
    window.FontFace = new Proxy(window.FontFace, {
      construct(target, args, newTarget) {
        const face = Reflect.construct(target, args, newTarget);
        const src = args[1];
        fontSource.set(face, typeof src === "string" ? src : src && (src.buffer ? src.slice().buffer : src.slice(0)));
        return face;
      },
    });
  }
  let paintWorklet = false;
  if (window.CSS && CSS.paintWorklet && CSS.paintWorklet.addModule) {
    const add = CSS.paintWorklet.addModule.bind(CSS.paintWorklet);
    CSS.paintWorklet.addModule = (...a) => ((paintWorklet = true), add(...a));
  }

  // Optional virtual clock: Date, performance.now() and requestAnimationFrame follow the frame being
  // rendered, so that a page driven by them becomes a function of the frame number.
  let clock = null;
  // Optional repeatable randomness: the numbers drawn for a frame depend only on its number.
  let seed = 0x9e3779b9;
  if (cfg.seedRandom)
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  if (cfg.virtualClock) {
    clock = { ms: 0, queue: new Map(), id: 0 };
    const epoch = Date.UTC(2020, 0, 1);
    const RealDate = Date;
    window.Date = class extends RealDate {
      constructor(...a) {
        a.length ? super(...a) : super(epoch + clock.ms);
      }
      static now() {
        return epoch + clock.ms;
      }
    };
    performance.now = () => clock.ms;
    window.requestAnimationFrame = (f) => (clock.queue.set(++clock.id, f), clock.id);
    window.cancelAnimationFrame = (id) => void clock.queue.delete(id);
    clock.tick = () => {
      const due = [...clock.queue.values()];
      clock.queue.clear();
      for (const f of due) f(clock.ms);
    };
  }
  /**
   * Waits for work of the page. On a virtual clock, callbacks of requestAnimationFrame otherwise run once per
   * seek, after it, and a page that waits for one before it is ready would wait forever. So real animation
   * frames run them until the work is done. The time they are given stays that of the frame.
   * HyperFrames is left out: it always has a virtual clock, and is played with one such callback round per frame.
   */
  const withFrames = async (work) => {
    if (!clock || contract === contracts.hyperframes) return work();
    let waiting = true;
    const pump = () => {
      if (!waiting) return;
      clock.tick();
      N.raf(pump);
    };
    N.raf(pump);
    try {
      return await work();
    } finally {
      waiting = false;
    }
  };

  /* ---------------------------------------------------------------- hashing */

  const hex = (buf) => {
    const b = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16);
    return s;
  };
  const sha = async (data) => hex(await N.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));

  /* ---------------------------------------------------------------- resources */

  const resources = new Map(); // url -> {hash, volatile?} | Promise
  const cssImages = new Map(); // url -> Image, held so the decoded bitmap stays alive

  const ascii = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
  const isAnimated = (b) => {
    if (ascii(b, 0, 3) === "GIF") {
      let frames = 0;
      for (let i = 0; i + 9 < b.length; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && ++frames > 1) return true;
      return false;
    }
    if (ascii(b, 1, 3) === "PNG") return ascii(b, 0, Math.min(b.length, 4096)).includes("acTL");
    if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return ascii(b, 12, 4) === "VP8X" && (b[20] & 2) !== 0;
    if (ascii(b, 4, 8) === "ftypavis") return true;
    const head = new TextDecoder().decode(b.subarray(0, 1024));
    if (/<svg|<\?xml/i.test(head)) return /<animate|<set[\s>]|@keyframes|<script/i.test(new TextDecoder().decode(b));
    return false;
  };
  const loadResource = async (url) => {
    try {
      const res = await N.fetch(url);
      if (!res.ok) return { hash: "http" + res.status };
      const bytes = new Uint8Array(await res.arrayBuffer());
      return { hash: await sha(bytes), animated: isAnimated(bytes) };
    } catch {
      return { hash: "unreadable", volatile: "cannot read bytes of " + url.slice(0, 200) };
    }
  };
  /** Returns the known resource, or registers it to be awaited before the frame is hashed. */
  const resource = (url, pending) => {
    const hit = resources.get(url);
    if (hit) {
      if (hit.then) pending.push(hit);
      return hit;
    }
    const p = loadResource(url).then((r) => (resources.set(url, r), r));
    resources.set(url, p);
    pending.push(p);
    return p;
  };

  /* ---------------------------------------------------------------- styles */

  // Used values that depend on layout or are commonly animated inline. They are read again for every
  // element at every frame, so the memo below never has to predict them.
  const FRESH = new Set(
    ("width height inline-size block-size top right bottom left inset-block-start inset-block-end inset-inline-start " +
      "inset-inline-end margin-top margin-right margin-bottom margin-left margin-block-start margin-block-end " +
      "margin-inline-start margin-inline-end padding-top padding-right padding-bottom padding-left padding-block-start " +
      "padding-block-end padding-inline-start padding-inline-end transform transform-origin transform-style translate rotate " +
      "scale perspective-origin grid-template-columns grid-template-rows opacity filter clip-path visibility z-index " +
      "will-change stroke-dashoffset stroke-dasharray").split(" "),
  );
  // Inline declarations that can only influence properties in FRESH.
  const ISOLATED = new Set(
    ("width height top right bottom left inset margin margin-top margin-right margin-bottom margin-left transform " +
      "transform-origin translate rotate scale opacity filter clip-path visibility z-index will-change stroke-dashoffset " +
      "stroke-dasharray").split(" "),
  );
  let STABLE_PROPS = null;
  let FRESH_PROPS = null;
  const URL_RE = /url\((?:"((?:[^"\\]|\\.)*)"|([^)]*))\)/g;

  const splitInline = (text) => {
    if (!text) return ["", ""];
    if (/["'\\]|url\(|\/\*/.test(text)) return [text, text];
    let isolated = "";
    let rest = "";
    for (const decl of text.split(";")) {
      const at = decl.indexOf(":");
      if (at < 0) continue;
      if (ISOLATED.has(decl.slice(0, at).trim())) isolated += decl + ";";
      else rest += decl + ";";
    }
    return [isolated, rest];
  };

  const styleIds = new Map(); // serialized style -> record, so equal styles share one digest
  let styleSeq = 0;
  const describeStyle = (cs) => {
    let text = "";
    for (const p of STABLE_PROPS) text += cs.getPropertyValue(p) + "\u0001";
    let rec = styleIds.get(text);
    if (!rec) {
      const urls = [];
      const refs = [];
      const clean = text.replace(URL_RE, (_, a, b) => {
        const url = (a ?? b).replace(/\\(.)/g, "$1");
        const own = localFragment(url);
        if (own !== null) refs.push(own);
        else urls.push(url);
        return "url()";
      });
      rec = { seq: styleSeq++, text: clean, urls, refs, digest: null, family: cs.getPropertyValue("font-family"), animatedPaint: /(^|[\u0001\s,])(paint|element|random)\(/.test(clean) };
      if (styleIds.size > 5000) styleIds.clear();
      styleIds.set(text, rec);
    }
    return rec;
  };
  const localFragment = (url) => {
    if (url[0] === "#") return decodeURIComponent(url.slice(1));
    const at = url.indexOf("#");
    if (at < 0) return null;
    return url.slice(0, at) === location.href.split("#")[0] ? decodeURIComponent(url.slice(at + 1)) : null;
  };
  const readFresh = (cs, frame) => {
    let text = "";
    for (const p of FRESH_PROPS) text += cs.getPropertyValue(p) + "\u0001";
    if (text.includes("url(")) {
      text = text.replace(URL_RE, (_, a, b) => {
        const url = a ?? b;
        const own = localFragment(url);
        if (own !== null) frame.reference(own);
        else frame.url(url);
        return "url()";
      });
    }
    return text;
  };

  /* ---------------------------------------------------------------- document-wide style epoch */

  // Two frames share an epoch when no selector can match differently between them: same stylesheets,
  // same element tree, same ids, classes and any attribute that a selector mentions.
  const epochs = new Map();
  let epochSeq = 0;
  let epochSheet = -1;
  let sheetText = null;
  let css = {};
  let fontRules = [];
  const readSheets = (roots) => {
    let text = "";
    const rules = [];
    const visit = (sheet) => {
      if (sheet.disabled) return void (text += "disabled;");
      text += (sheet.media && sheet.media.mediaText) + "{";
      let list = null;
      try {
        list = sheet.cssRules;
      } catch {
        text += "foreign:" + sheet.href;
      }
      if (list)
        for (const rule of list) {
          text += rule.cssText + "\n";
          if (rule.styleSheet) visit(rule.styleSheet);
          if (rule instanceof CSSFontFaceRule) rules.push(rule);
        }
      text += "}";
    };
    for (const root of roots) {
      for (const s of root.styleSheets) visit(s);
      if (root.adoptedStyleSheets) for (const s of root.adoptedStyleSheets) visit(s);
    }
    if (text !== sheetText) {
      sheetText = text;
      fontRules = rules;
      const attrs = new Set(["lang", "dir", "hidden", "open", "disabled", "type"]);
      for (const m of text.matchAll(/\[\s*(?:[\w-]*\|)?([\w-]+)/g)) attrs.add(m[1].toLowerCase());
      css = {
        id: css.id === undefined ? 0 : css.id + 1,
        attrs: [...attrs],
        noMemo: attrs.has("style") || /@container|\bcq(w|h|i|b|min|max)\b|\d(cqw|cqh|cqi|cqb|cqmin|cqmax)\b|\bif\(|style\(/.test(text),
        empty: /:empty|:blank|:only-|:has\(/.test(text),
        counters: /counters?\(|-quote/.test(text),
        firstLine: /::?first-(line|letter)/.test(text),
        random: /\brandom(-item)?\(/.test(text),
        state: /:state\(/.test(text),
      };
    }
  };

  const shadowOf = (el) => el.shadowRoot || closedRoots.get(el) || null;

  /* ---------------------------------------------------------------- the walk */

  const SKIP = new Set(["SCRIPT", "STYLE", "LINK", "META", "TITLE", "HEAD", "TEMPLATE", "NOSCRIPT", "BASE", "AUDIO", "SOURCE", "TRACK", "PARAM"]);
  const FORM = new Set(["INPUT", "TEXTAREA", "SELECT", "PROGRESS", "METER", "OPTION", "BUTTON"]);
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const memo = new WeakMap();
  const chains = new Map();
  let chainSeq = 0; // never reset: an id must not come to mean a second chain after a clear
  const chainId = (key) => {
    let id = chains.get(key);
    if (id === undefined) {
      if (chains.size > 50000) chains.clear();
      chains.set(key, (id = ++chainSeq));
    }
    return id;
  };
  const range = document.createRange();
  let scratch = null;

  const r = (x) => (Object.is(x, -0) ? 0 : x);
  const rectText = (b) => r(b.x) + "," + r(b.y) + "," + r(b.width) + "," + r(b.height);

  function structure(root) {
    // One string for the element tree as selectors see it. Hidden elements count: they are siblings too.
    let s = "";
    const roots = [];
    const visit = (scope) => {
      roots.push(scope);
      const tw = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      for (let el = scope.nodeType === 1 ? scope : tw.nextNode(); el; el = tw.nextNode()) {
        s += el.tagName + "#" + el.id + "." + (el.getAttribute("class") || "");
        for (const a of css.attrs || []) {
          const v = el.getAttribute(a);
          if (v !== null) s += "[" + a + "=" + v + "]";
        }
        if (css.empty) s += el.firstChild ? "+" : "-";
        if (el.checked) s += ":checked";
        if (css.state && el.tagName.includes("-")) s += Math.random();
        s += "/" + el.childElementCount + "|"; // preorder plus child counts determines the tree
        const shadow = shadowOf(el);
        if (shadow) {
          s += "<shadow>";
          visit(shadow);
          s += "</shadow>";
        }
      }
    };
    visit(root);
    return { s, roots };
  }

  function collect(frameNumber) {
    const pending = [];
    const volatile = new Set();
    const out = [];
    const slots = []; // [index in out, resource]
    const families = new Set();
    const references = new Set();
    const queue = [];

    const doc = document.documentElement;
    if (!STABLE_PROPS) {
      // Custom properties reach pixels only through the properties that use them.
      const all = [...N.gcs(doc)].filter((p) => !p.startsWith("--"));
      STABLE_PROPS = all.filter((p) => !FRESH.has(p));
      FRESH_PROPS = all.filter((p) => FRESH.has(p));
    }

    let struct = structure(document);
    readSheets(struct.roots);
    if (css.id !== epochSheet) {
      // Attribute names that selectors mention may have changed, so describe the tree again.
      epochs.clear();
      epochSheet = css.id;
      struct = structure(document);
    }
    const active = document.activeElement;
    const epochKey = struct.s + "\u0002" + location.hash + "\u0002" + (active && active !== document.body ? active.tagName + active.id : "");
    let epoch = epochs.get(epochKey);
    if (epoch === undefined) {
      if (epochs.size > 200) epochs.clear();
      epochs.set(epochKey, (epoch = ++epochSeq));
    }

    const animations = new Map();
    for (const a of document.getAnimations()) {
      const effect = a.effect;
      if (!effect || !effect.target) continue;
      const t = effect.getComputedTiming();
      let key = JSON.stringify(effect.getKeyframes());
      key += "@" + t.progress + "/" + t.currentIteration + "/" + effect.composite + (effect.pseudoElement || "");
      animations.set(effect.target, (animations.get(effect.target) || "") + key);
    }

    const frame = {
      url(url) {
        slots.push([out.length, resource(new URL(url, document.baseURI).href.split("#")[0], pending), url.split("#")[1] || ""]);
        out.push("");
        warmImage(url, pending);
      },
      reference(id) {
        if (!references.has(id)) {
          references.add(id);
          queue.push(id);
        }
      },
    };

    const useStyle = (rec) => {
      out.push(rec.seq); // replaced by the digest below
      slots.push([out.length - 1, rec]);
      for (const u of rec.urls) frame.url(u);
      for (const ref of rec.refs) frame.reference(ref);
      if (rec.animatedPaint) volatile.add("CSS paint(), element() or random()");
      families.add(rec.family);
    };

    const styleOf = (el, parentChain, wantRecord) => {
      const inline = splitInline(el.getAttribute("style"));
      let own = inline[1];
      if (el.namespaceURI !== HTML_NS) {
        for (const a of el.attributes) if (a.name !== "style" && a.name !== "class") own += "\u0003" + a.name + "=" + a.value;
      } else if (el.attributes.length) {
        for (const a of el.attributes) {
          const n = a.name;
          if (n !== "style" && n !== "class" && n !== "id" && !n.startsWith("data-")) own += "\u0003" + n + "=" + a.value;
        }
        // attr() can read any attribute, data-* included.
        if (sheetText.includes("attr(")) for (const a of el.attributes) own += "\u0003" + a.name + "=" + a.value;
      }
      const anim = animations.get(el) || "";
      const chain = chainId(parentChain + "\u0002" + own + "\u0002" + anim);
      let m = memo.get(el);
      if (!m) memo.set(el, (m = { cs: N.gcs(el) }));
      if (!cfg.memo || css.noMemo || m.epoch !== epoch || m.chain !== chain) {
        m.epoch = epoch;
        m.chain = chain;
        m.rec = null;
        m.pseudo = null;
      }
      if (wantRecord && !m.rec) m.rec = describeStyle(m.cs);
      return { m, chain, isolated: inline[0], anim };
    };

    const pseudos = (el, m) => {
      if (!m.pseudo) {
        m.pseudo = [];
        const names = ["::before", "::after"];
        if (m.cs.getPropertyValue("display").includes("list-item")) names.push("::marker");
        if (css.firstLine) names.push("::first-line", "::first-letter");
        if (el.matches("dialog,[popover]")) names.push("::backdrop");
        if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") names.push("::placeholder");
        for (const name of names) {
          const cs = N.gcs(el, name);
          if ((name === "::before" || name === "::after") && /^(none|normal)$/.test(cs.getPropertyValue("content"))) continue;
          m.pseudo.push([name, cs, describeStyle(cs)]);
        }
      }
      for (const [name, cs, rec] of m.pseudo) {
        out.push(name);
        useStyle(rec);
        out.push(readFresh(cs, frame));
      }
    };

    const canvasPixels = (source, w, h) => {
      if (!w || !h) return "empty";
      if (!scratch) scratch = document.createElement("canvas");
      if (scratch.width !== w || scratch.height !== h) {
        scratch.width = w;
        scratch.height = h;
      }
      const g = N.getContext.call(scratch, "2d", { willReadFrequently: true });
      g.globalCompositeOperation = "copy";
      g.drawImage(source, 0, 0, w, h);
      const p = sha(g.getImageData(0, 0, w, h).data).then((hash) => ({ hash }));
      return p;
    };
    const pushAsync = (p) => {
      const box = {};
      pending.push(p.then((v) => Object.assign(box, v)));
      slots.push([out.length, box]);
      out.push("");
    };

    const replaced = (el) => {
      const tag = el.tagName.toUpperCase();
      if (tag === "IMG") {
        out.push(el.complete ? "ok" : "loading", el.naturalWidth, el.naturalHeight);
        if (el.currentSrc || el.src) {
          slots.push([out.length, resource(el.currentSrc || el.src, pending), (el.currentSrc || el.src).split("#")[1] || ""]);
          out.push("");
        }
        if (!el.complete) volatile.add("image still loading: " + String(el.currentSrc || el.src).slice(0, 120));
      } else if (tag === "CANVAS") {
        const info = canvasInfo.get(el);
        out.push(el.width, el.height, info ? info.type : "none");
        if (!info) return;
        if (info.type === "webgpu") volatile.add("WebGPU canvas");
        else if (info.type === "offscreen") volatile.add("canvas drawn from a worker or OffscreenCanvas");
        else if (info.gl && !(info.ctx.getContextAttributes() || {}).preserveDrawingBuffer)
          volatile.add("WebGL canvas without preserveDrawingBuffer (set it, or pass --preserve-webgl)");
        else {
          try {
            const p = canvasPixels(el, el.width, el.height);
            typeof p === "string" ? out.push(p) : pushAsync(p);
          } catch {
            volatile.add("canvas is tainted by cross-origin content");
          }
        }
      } else if (tag === "VIDEO") {
        out.push(el.videoWidth, el.videoHeight, el.controls);
        if (el.poster) frame.url(el.poster);
        if (el.controls) volatile.add("<video controls>");
        if (el.readyState >= 2 && !el.seeking && el.paused) {
          try {
            pushAsync(canvasPixels(el, el.videoWidth, el.videoHeight));
          } catch {
            volatile.add("video is cross-origin");
          }
        } else if (el.currentSrc || el.src) volatile.add("<video> is playing or not seeked to a decoded frame");
      } else if (tag === "IFRAME" || tag === "EMBED" || tag === "OBJECT" || tag === "FENCEDFRAME" || tag === "MARQUEE") {
        volatile.add("<" + tag.toLowerCase() + ">");
      } else if (FORM.has(tag)) {
        out.push(el.value, el.checked, el.selectedIndex, el.indeterminate, el.max, el.placeholder, el.type);
      }
    };

    const text = (node) => {
      const data = node.data;
      if (!data) return;
      range.selectNodeContents(node);
      const rects = range.getClientRects();
      if (!rects.length) return;
      let s = "T" + data + "\u0003";
      for (const b of rects) s += rectText(b) + ";";
      out.push(s);
    };

    const children = (el, chain, depth) => {
      const shadow = shadowOf(el);
      let list;
      if (shadow) list = shadow.childNodes;
      else if (el.tagName === "SLOT" && el.assignedNodes) {
        const assigned = el.assignedNodes({ flatten: true });
        list = assigned.length ? assigned : el.childNodes;
      } else list = el.childNodes;
      return list;
    };

    // `deep` records an element that is not painted itself but is referenced by a painted one
    // (gradients, masks, clip paths, filters, <use> targets), so no visibility pruning applies.
    const visit = (el, parentChain, depth, deep) => {
      if (SKIP.has(el.tagName)) return;
      const { m, chain, isolated, anim } = styleOf(el, parentChain, false);
      const cs = m.cs;
      if (!deep) {
        if (cs.getPropertyValue("display") === "none") return;
        // A group at zero opacity paints nothing, whatever it contains.
        if (cs.getPropertyValue("opacity") === "0") return;
      }
      const hidden = !deep && cs.getPropertyValue("visibility") !== "visible";
      if (!hidden) {
        if (!m.rec) m.rec = describeStyle(cs);
        out.push("E" + depth, el.tagName);
        useStyle(m.rec);
        const fresh = readFresh(cs, frame);
        out.push(fresh);
        if (isolated) out.push(isolated.includes("url(") ? isolated.replace(URL_RE, "url()") : isolated);
        if (anim) out.push(anim);
        out.push(rectText(el.getBoundingClientRect()));
        if (el.scrollTop || el.scrollLeft) out.push("scroll" + el.scrollTop + "," + el.scrollLeft);
        const display = m.rec.text;
        if (cs.getPropertyValue("display") === "inline" && el.namespaceURI === HTML_NS) for (const b of el.getClientRects()) out.push(rectText(b));
        else if (display.includes("list-item")) out.push("li" + [...(el.parentNode.children || [])].indexOf(el), el.value ?? "", el.parentNode.start ?? "", el.parentNode.reversed ?? "");
        pseudos(el, m);
        if (el.namespaceURI !== HTML_NS) {
          for (const a of el.attributes) {
            const n = a.name;
            if (n === "class" || n === "id" || n === "style" || n.startsWith("data-") || n.startsWith("aria-")) continue;
            if (n === "href" || n === "xlink:href") {
              const own = localFragment(a.value);
              if (own !== null) frame.reference(own);
              else if (el.tagName !== "a") frame.url(a.value);
            } else out.push(n + "=" + a.value);
          }
          if (el.tagName === "svg" && el.querySelector("animate,animateTransform,animateMotion,set")) out.push("smil" + el.getCurrentTime());
          if (el.tagName === "foreignObject") out.push("fo");
        } else if (el.tagName === "IMG" || el.tagName === "CANVAS" || el.tagName === "VIDEO" || FORM.has(el.tagName) || /^(IFRAME|EMBED|OBJECT|FENCEDFRAME|MARQUEE)$/.test(el.tagName)) {
          replaced(el);
        } else if (el.isContentEditable && el === document.activeElement) volatile.add("focused editable element (blinking caret)");
        if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el === document.activeElement) volatile.add("focused text field (blinking caret)");
      }
      for (const node of children(el)) {
        if (node.nodeType === 1) visit(node, chain, depth + 1, deep);
        else if (node.nodeType === 3 && !hidden) text(node);
      }
    };

    // Generated counters and quotes depend on earlier elements, painted or not. Record every element that
    // takes part, with its place in the tree.
    const counters = (el, path) => {
      if (SKIP.has(el.tagName)) return;
      const { m } = styleOf(el, "counters", false);
      if (m.cs.getPropertyValue("display") === "none") return;
      let s = "";
      for (const [name, cs] of [["", m.cs], ["::before", N.gcs(el, "::before")], ["::after", N.gcs(el, "::after")]]) {
        const content = name && cs.getPropertyValue("content");
        if (content === "none" || content === "normal") continue;
        const own = ["counter-reset", "counter-increment", "counter-set"].map((p) => cs.getPropertyValue(p)).join();
        if (own !== "none,none,none" || /counters?\(|-quote/.test(content)) s += name + own + content;
      }
      if (s) out.push("counter" + path + s);
      let i = 0;
      for (const node of children(el)) if (node.nodeType === 1) counters(node, path + "/" + i++);
    };

    visit(doc, "root", 0, false);

    while (queue.length) {
      const id = queue.shift();
      let target = document.getElementById(id);
      for (let i = 1; !target && i < struct.roots.length; i++) target = struct.roots[i].getElementById && struct.roots[i].getElementById(id);
      out.push("ref");
      if (!target) out.push("missing");
      else {
        let ancestors = "";
        for (let p = target.parentElement; p; p = p.parentElement) ancestors += (p.getAttribute("style") || "") + (animations.get(p) || "") + "\u0003";
        visit(target, "ref" + ancestors, 0, true);
      }
    }

    if (css.counters) counters(doc, "");
    if (css.random) volatile.add("CSS random()");
    if (paintWorklet) volatile.add("CSS paint worklet");
    if (document.activeViewTransition) volatile.add("view transition in progress");
    if (window.CSS && CSS.highlights && CSS.highlights.size) volatile.add("CSS custom highlights");
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) volatile.add("text selection");
    if (document.designMode === "on") volatile.add("designMode");

    // Fonts: only the faces this frame's families can select, by content.
    const wanted = [...families].join(",").toLowerCase();
    if (document.fonts.size) {
      for (const face of document.fonts) {
        if (face.status !== "loaded") continue;
        const family = face.family.replace(/^["']|["']$/g, "").toLowerCase();
        if (!wanted.includes(family)) continue;
        out.push("font", family, face.style, face.weight, face.stretch, face.unicodeRange, face.featureSettings, face.variationSettings, face.ascentOverride, face.descentOverride, face.lineGapOverride, face.sizeAdjust);
        const src = fontSource.get(face);
        if (src === undefined) {
          let rules = fontRules.filter((f) => f.style.getPropertyValue("font-family").replace(/^["']|["']$/g, "").toLowerCase() === family);
          const exact = rules.filter((f) => (f.style.getPropertyValue("unicode-range") || "U+0-10FFFF").replace(/\s/g, "").toLowerCase() === face.unicodeRange.replace(/\s/g, "").toLowerCase());
          if (exact.length) rules = exact;
          if (!rules.length) volatile.add("font face with unknown source: " + family);
          for (const rule of rules) fontUrls(rule.style.getPropertyValue("src"), rule.parentStyleSheet && rule.parentStyleSheet.href);
        } else if (typeof src === "string") fontUrls(src, null);
        else pushAsync(sha(src).then((hash) => ({ hash })));
      }
    }
    function fontUrls(src, base) {
      out.push(src.replace(URL_RE, "url()"));
      for (const m of src.matchAll(URL_RE)) {
        slots.push([out.length, resource(new URL(m[1] ?? m[2], base || document.baseURI).href, pending), ""]);
        out.push("");
      }
    }

    return { out, slots, pending, volatile, elements: struct.s.length };
  }

  function warmImage(url, pending) {
    // CSS images load asynchronously and nothing in the DOM says when they are ready. Decode each new
    // one and let two frames pass, so that the screenshot cannot run ahead of it.
    const href = new URL(url, document.baseURI).href;
    if (cssImages.has(href)) {
      const p = cssImages.get(href).ready;
      if (p) pending.push(p);
      return;
    }
    const img = new N.Image();
    img.src = href;
    const entry = { img, ready: null };
    entry.ready = img
      .decode()
      .catch(() => {})
      .then(() => new Promise((done) => N.raf(() => N.raf(done))))
      .then(() => {
        entry.ready = null;
      });
    cssImages.set(href, entry);
    pending.push(entry.ready);
  }

  /* ---------------------------------------------------------------- settle and fingerprint */

  const decoded = new WeakMap();
  const withTimeout = (p, what) => {
    let timer;
    return Promise.race([
      p,
      new Promise((_, no) => {
        timer = N.setTimeout(() => no(new Error("Timed out after " + cfg.settleTimeoutMs + " ms waiting for " + what)), cfg.settleTimeoutMs);
      }),
    ]).finally(() => N.clearTimeout(timer));
  };

  async function settle() {
    for (let i = 0; i < 20; i++) {
      void document.documentElement.offsetHeight; // starts any font load the new text needs
      const waits = [];
      if (document.fonts.status === "loading") waits.push(document.fonts.ready);
      for (const img of document.images) {
        const src = img.currentSrc || img.src;
        if (!src || decoded.get(img) === src) continue;
        if (img.loading === "lazy") img.loading = "eager";
        waits.push(
          img.decode().catch(() => (img.complete ? null : new Promise((ok) => ((img.onloadend = ok), img.addEventListener("load", ok, { once: true }), img.addEventListener("error", ok, { once: true }))))).then(() => decoded.set(img, src)),
        );
      }
      for (const v of document.querySelectorAll("video")) if (v.seeking) waits.push(new Promise((ok) => v.addEventListener("seeked", ok, { once: true })));
      if (!waits.length) return;
      await withTimeout(Promise.all(waits), "fonts, images or video");
    }
  }

  async function fingerprint(n, debug) {
    const c = collect(n);
    if (c.pending.length) await withTimeout(Promise.all(c.pending), "resource bytes");
    const digests = [];
    for (const [at, value, extra] of c.slots) {
      if (value.text !== undefined) {
        if (!value.digest) digests.push(value);
        continue;
      }
      const res = value.then ? await value : value;
      if (res.volatile) c.volatile.add(res.volatile);
      if (res.animated) c.volatile.add("animated image (plays on wall-clock time)");
      c.out[at] = res.hash + (extra ? "#" + extra : "");
    }
    for (const rec of digests) if (!rec.digest) rec.digest = await sha(rec.text);
    for (const [at, value] of c.slots) if (value.text !== undefined) c.out[at] = value.digest;
    const env = [innerWidth, innerHeight, devicePixelRatio, document.compatMode, scrollX, scrollY, visualViewport ? visualViewport.scale : 1].join();
    const text = env + "\u0000" + c.out.join("\u0000");
    const result = { h: await sha(text), v: [...c.volatile] };
    if (debug) result.record = c.out;
    return result;
  }

  /* ---------------------------------------------------------------- page contracts */

  const px = (v) => (v ? parseFloat(v) : undefined);
  /**
   * Chrome draws a frame slightly differently depending on the frames it drew before: elements that were
   * animated keep their old subpixel offset, and layers with will-change keep their first raster scale.
   * No computed style shows it. Rebuilding every layout object makes it forget. Changing the display type of
   * the root does that at once and, unlike display:none, keeps animations, transitions, focus and scrolling.
   */
  const forgetHistory = () => {
    const root = document.documentElement;
    const { style } = root;
    const had = root.hasAttribute("style");
    const [value, priority] = [style.getPropertyValue("display"), style.getPropertyPriority("display")];
    style.setProperty("display", N.gcs(root).display === "flow-root" ? "grid" : "flow-root", "important");
    void root.offsetHeight;
    if (value) style.setProperty("display", value, priority);
    else style.removeProperty("display");
    if (!had) root.removeAttribute("style");
    void root.offsetHeight;
  };
  const freezeAnimations = (ms) => {
    for (const a of document.getAnimations()) {
      if (a.playState !== "paused") a.pause();
      a.currentTime = ms;
    }
  };
  const contracts = {
    framespare: {
      detect: () => !!(window.framespare && typeof window.framespare.seek === "function"),
      async open() {
        const p = window.framespare;
        if (p.ready) await (typeof p.ready === "function" ? p.ready() : p.ready);
        return { width: p.width, height: p.height, fps: p.fps, frames: p.frames, duration: p.duration, audio: p.audio };
      },
      async seek(n, t) {
        if (window.framespare.css) freezeAnimations(t * 1000);
        await window.framespare.seek(n, t);
      },
    },
    remotion: {
      detect: () => typeof window.remotion_setFrame === "function",
      open: async () => ({}),
      async seek(n) {
        await remotionReady();
        // Remotion reports a frame as ready one animation frame after the state update, whether or not React has
        // committed it. Setting the same frame again is a no-op only once it is committed, and then the page is
        // ready before the call returns. Repeat until that happens.
        for (let i = 0; ; i++) {
          this.set(n);
          if (window.remotion_renderReady === true) break;
          await remotionReady();
          if (i > 200) throw new Error("React never committed frame " + n);
          await new Promise(channelTick);
        }
        // Let passive effects run. They may start loading something and block the frame again.
        await new Promise(channelTick);
        await new Promise(channelTick);
        await remotionReady();
        if (window.remotion_renderMediaSources) window.remotion_renderMediaSources.onFrameReady();
      },
      set(n) {
        // Released versions take (frame, composition, attempt). The next one takes a single object.
        const set = window.remotion_setFrame;
        if (set.length === 3) {
          if (window.remotion_setMediaEnabled) window.remotion_setMediaEnabled(true, !!window.remotion_audioEnabled);
          set(n, window.__framespareComposition, 1);
        } else if (set.length === 1) set({ frame: n, videoEnabled: true, audioEnabled: !!window.remotion_audioEnabled, attempt: 1 });
        else throw new Error("This Remotion version seeks in a way FrameSpare does not know");
      },
      // The sound of this frame. `id` is only a React key, and raw samples are sent as a hash.
      async extra() {
        const list = window.remotion_collectAssets ? window.remotion_collectAssets() : [];
        return JSON.stringify(await Promise.all(list.map(async ({ id, audio, ...rest }) => (audio ? { ...rest, audio: await sha(JSON.stringify([...audio])) } : rest))));
      },
    },
    hyperframes: {
      detect: () => !!(window.__hf && typeof window.__hf.seek === "function" && window.__hf.duration > 0),
      async open() {
        const root = document.querySelector("[data-composition-id][data-width]") || document.querySelector("[data-composition-id]");
        return { width: px(root && root.dataset.width), height: px(root && root.dataset.height), fps: px(root && root.dataset.fps), duration: window.__hf.duration };
      },
      async seek(_, t) {
        await window.__hf.seek(t);
        if (window.__hfWaitForSeekCompletion) await window.__hfWaitForSeekCompletion();
      },
    },
    cinetic: {
      detect: () => !!(window.cinetic && typeof window.cinetic.draw === "function" && window.cinetic.canvas),
      async open() {
        const c = window.cinetic;
        await c.ready;
        return { width: c.canvas.width, height: c.canvas.height, fps: c.fps, frames: c.frames };
      },
      seek: (n) => window.cinetic.draw(n, n),
    },
    // Any page animated only by CSS, the Web Animations API or a GSAP global timeline.
    css: {
      detect: () => true,
      open: async () => ({}),
      seek(_, t) {
        if (window.gsap && window.gsap.globalTimeline) {
          window.gsap.ticker.sleep();
          window.gsap.globalTimeline.pause();
          window.gsap.globalTimeline.totalTime(t);
        }
        freezeAnimations(t * 1000);
        for (const svg of document.querySelectorAll("svg")) if (!svg.ownerSVGElement) svg.pauseAnimations(), svg.setCurrentTime(t);
      },
    },
  };
  const remotionReady = async () => {
    const limit = N.now() + cfg.settleTimeoutMs;
    for (;;) {
      if (window.remotion_cancelledError !== undefined) throw new Error("Remotion render cancelled: " + window.remotion_cancelledError);
      if (window.remotion_renderReady === true) return;
      if (N.now() > limit) throw new Error("Timed out waiting for delayRender(): " + Object.values(window.remotion_delayRenderTimeouts || {}).map((h) => h.label).join(", "));
      await new Promise((ok) => channelTick(ok));
    }
  };
  // A task-queue yield that timers cannot throttle.
  const channel = new MessageChannel();
  const waiting = [];
  channel.port1.onmessage = () => waiting.shift()();
  const channelTick = (ok) => {
    waiting.push(ok);
    channel.port2.postMessage(0);
  };

  let contract = null;
  let fps = null;

  window.__framespare = {
    contract: () => {
      for (const name of ["framespare", "remotion", "hyperframes", "cinetic"]) if (contracts[name].detect()) return name;
      return null;
    },
    async open(name) {
      contract = contracts[name];
      const info = await withFrames(() => contract.open());
      await document.fonts.ready;
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      return info;
    },
    setFps(num, den) {
      fps = [num, den];
    },
    // Shows a frame without fingerprinting it, as a conventional renderer would.
    async seek(n) {
      if (clock) clock.ms = (n * fps[1] * 1000) / fps[0];
      seed = Math.imul(n + 1, 0x9e3779b1);
      await withFrames(() => contract.seek(n, (n * fps[1]) / fps[0]));
      if (clock) clock.tick();
      await settle();
    },
    // `capture` prepares the page for a screenshot of this frame.
    async frame(n, { debug = false, capture = false } = {}) {
      await this.seek(n);
      if (capture) forgetHistory();
      const result = await fingerprint(n, debug);
      if (contract.extra) result.x = await contract.extra();
      return result;
    },
    async range(from, to) {
      const list = [];
      for (let n = from; n < to; n++) list.push(await this.frame(n));
      return list;
    },
    setMemo(on) {
      cfg.memo = on;
    },
  };
})();
