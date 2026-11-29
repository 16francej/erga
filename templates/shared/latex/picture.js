// The LaTeX page's picture, for typeset.js: where each block is on it, and how a part of it is drawn. pdfTeX makes
// a PDF (engine.js), and PDF.js draws it: each part of the page is a canvas, drawn when it comes near the window,
// from a picture of the pdfTeX page that it is on. A reader's page also has the words over the picture (to find,
// select, copy and hear) and the links.
//
//   place(measure, master, res, j, name, before)   the layout that typeset.js keeps for a result of engine.typeset:
//                                                  { W, H, cuts, n, w, ink, src, texts, draw, close }
//   layout.draw(piece, y0, y1)                     shows the part y0 to y1 of the picture in a block's own element
//
// All places are in LaTeX's points, down the column of joined pages (tex.js, layoutOf).

import { SCREEN, headingOf } from "./tex.js";

/** TeX's points for one of a PDF's: pdfTeX's log has the first, PDF.js the second (72.27 and 72 to an inch). */
const PT_PER_BP = 72.27 / 72;
/** The height of one of pdfTeX's pages (tex.js, screenLook). */
const PAGE = SCREEN.pageHeight * 2;

const STYLE = `
.tex-slice { position: relative; overflow: hidden; }
.tex-slice.wide { overflow-x: auto; overscroll-behavior-x: contain; pointer-events: auto; }
.tex-in { position: relative; overflow: hidden; container-type: inline-size; }
.tex-in canvas { display: block; width: 100%; height: 100%; }
.tex-text { position: absolute; inset: 0; line-height: 1; -webkit-text-size-adjust: none; text-size-adjust: none; forced-color-adjust: none; }
.tex-text span { position: absolute; color: transparent; white-space: pre; transform-origin: 0 0; cursor: text; }
.tex-text a { position: absolute; border-radius: 2px; }
.tex-text a:focus-visible { outline: 2px solid var(--erga-caret, #3b7cf0); outline-offset: 1px; }
.tex-text ::selection { color: transparent; background: var(--erga-selection, rgba(59, 124, 240, 0.3)); }
@media print { .tex-in { background: none !important; } .tex-in canvas { filter: none !important; } }
`;

// A part is drawn when it is near the window (one and a half windows above and below). The root is the document
// itself: for the window alone, a browser leaves the margin out in a frame of another site (Erga's frame for a page).
// And the margin counts in a pane that scrolls by itself too (scrollMargin, where the browser has it).
const near = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      e.target.texNear = e.isIntersecting;
      if (e.isIntersecting) void paint(e.target);
    }
  },
  { root: document, rootMargin: "150% 0px", scrollMargin: "150% 0px" }
);

// A part with no size is not drawn (the reader's page while someone edits): it is drawn when it gets a size.
const sized = new ResizeObserver((entries) => {
  for (const e of entries) if (e.target.texNear) void paint(e.target);
});

const measure = document.createElement("canvas").getContext("2d");
const div = (cls) => Object.assign(document.createElement("div"), { className: cls });
/** Whether the page's ink is a light one: a dark theme. */
const light = (ink) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(ink || "");
  return !!m && 0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16) > 128;
};

/** The picture of pdfTeX's page `n`, on the device's own grid of pixels down the whole column; the last few are kept. */
function raster(pic, n) {
  let hit = pic.rasters.get(n);
  if (hit) pic.rasters.delete(n);
  else
    hit = (async () => {
      const pg = pic.pages[n],
        S = pic.S,
        y0 = Math.floor(pg.top * S);
      const cv = document.createElement("canvas");
      cv.width = Math.ceil((pic.W + pic.pageWide[n]) * S);
      cv.height = Math.max(1, Math.ceil((pg.top + pg.height) * S) - y0);
      const page = await pic.doc.getPage(n + 1);
      await page.render({
        canvasContext: cv.getContext("2d"),
        viewport: page.getViewport({ scale: S * PT_PER_BP }),
        transform: [1, 0, 0, 1, 0, pg.top * S - y0],
        annotationMode: 0,
        background: "rgba(0,0,0,0)",
      }).promise;
      page.cleanup();
      return { cv, y0 };
    })();
  pic.rasters.set(n, hit);
  for (const k of pic.rasters.keys()) {
    if (pic.rasters.size <= 3) break;
    pic.rasters.delete(k);
  }
  return hit;
}

/** The words and the links of pdfTeX's page `n`, read one time. */
function wordsOf(pic, n) {
  if (!pic.words.has(n))
    pic.words.set(
      n,
      (async () => {
        const page = await pic.doc.getPage(n + 1);
        const [text, notes] = await Promise.all([page.getTextContent(), page.getAnnotations()]);
        return {
          items: text.items.filter((it) => it.str),
          styles: text.styles,
          links: notes.filter((a) => a.subtype == "Link" && /^https?:|^mailto:/i.test(a.url || "")),
        };
      })()
    );
  return pic.words.get(n);
}

/** The pages of the picture that the part y0 to y1 is on. */
const pagesOf = (pic, y0, y1) =>
  pic.pages.map((pg, n) => (pg.height > 0 && pg.top + pg.height > y0 && pg.top < y1 ? n : -1)).filter((n) => n >= 0);

/**
 * The words of the part `st`, each where the picture has it, and its links: an element that lies over the canvas.
 * Its sizes are shares of the part's width (cqw), so that it follows the canvas when the page's width changes.
 */
async function textOf(st) {
  const { pic, y0, y1 } = st,
    u = 100 / (pic.W + st.wide),
    box = div("tex-text");
  const c = (pt) => `${(pt * u).toFixed(4)}cqw`;
  // (Each line of the page ends its line of text too: a copy of the words has the page's lines.)
  let last = null,
    line = 0;
  const ends = () => last && !last.textContent.endsWith("\n") && (last.textContent += "\n");
  for (const n of pagesOf(pic, y0, y1)) {
    const pg = pic.pages[n],
      { items, styles, links } = await wordsOf(pic, n);
    for (const it of items) {
      const size = Math.hypot(it.transform[2], it.transform[3]) * PT_PER_BP,
        base = pg.top + PAGE - it.transform[5] * PT_PER_BP;
      // (A line is in the part that has its baseline; the last line's baseline can be the part's very foot.)
      if (base < y0 + 0.5 || base >= y1 + 0.5 || !(size > 0)) continue;
      const style = styles[it.fontName] || {},
        family = /mono/.test(style.fontFamily || "") ? "monospace" : /sans/.test(style.fontFamily || "") ? "sans-serif" : "serif";
      if (Math.abs(base - line) > size * 0.7) ends();
      const span = document.createElement("span");
      span.textContent = it.hasEOL ? `${it.str}\n` : it.str;
      [last, line] = [span, base];
      measure.font = `100px ${family}`;
      const w = (measure.measureText(it.str).width / 100) * size;
      span.style.cssText = `left:${c(it.transform[4] * PT_PER_BP)};top:${c(base - y0 - (style.ascent || 0.8) * size)};font-size:${c(size)};font-family:${family};${w > 0 && it.width > 0 ? `transform:scaleX(${((it.width * PT_PER_BP) / w).toFixed(4)})` : ""}`;
      box.append(span);
    }
    for (const a of links) {
      const [x1, b1, x2, b2] = a.rect.map((v) => v * PT_PER_BP),
        y = pg.top + PAGE - b2;
      if (y < y0 - 2 || y >= y1) continue;
      const link = Object.assign(document.createElement("a"), { href: a.url, target: "_blank", rel: "noopener noreferrer" });
      link.setAttribute("aria-label", a.url);
      link.style.cssText = `left:${c(x1)};top:${c(y - y0)};width:${c(x2 - x1)};height:${c(b2 - b1)}`;
      box.append(link);
    }
  }
  ends();
  return box.firstChild ? box : null;
}

/** Draws the part that `el` shows now. What it showed before stays until the new canvas is whole. */
async function paint(el) {
  const st = el.texPart,
    inner = el.firstChild,
    // (The page's own width: a part that is too wide has the same pixels for a point as the others.)
    css = el.getBoundingClientRect().width;
  if (!st || st.done || st.busy || !(css > 0)) return;
  st.busy = true;
  const { pic, y0, y1 } = st;
  const dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
  if (Math.abs((css * dpr) / pic.W - pic.S) > 1e-6) {
    pic.S = (css * dpr) / pic.W;
    pic.rasters.clear();
  }
  const S = pic.S,
    r0 = Math.round(y0 * S),
    cv = document.createElement("canvas");
  cv.width = Math.round((pic.W + st.wide) * S);
  cv.height = Math.max(1, Math.round(y1 * S) - r0);
  cv.setAttribute("aria-hidden", "true");
  let text = null;
  try {
    const ctx = cv.getContext("2d");
    for (const n of pagesOf(pic, y0, y1)) {
      const r = await raster(pic, n);
      // (The page's width changed in the middle: it is drawn anew.)
      if (pic.S != S) {
        st.busy = false;
        return paint(el);
      }
      ctx.drawImage(r.cv, 0, r.y0 - r0);
    }
    if (st.text) text = await textOf(st);
  } catch {
    // (The picture was closed: a newer one has this part.)
    return void (st.busy = false);
  }
  st.busy = false;
  if (el.texPart != st) return;
  st.done = true;
  // In a dark theme the ink is light. A part with a picture from a file keeps its own colours, on a light card.
  if (pic.dark && !st.lit) cv.style.filter = "invert(0.87) hue-rotate(180deg)";
  inner.replaceChildren(cv, ...(text ? [text] : []));
}

/** Makes `el` (a .tex-slice) show the part y0 to y1 of `pic`; `text`: with its words over it. */
function show(el, pic, y0, y1, text) {
  let wide = 0,
    lit = false,
    level = 0;
  const { cuts, texts } = pic;
  for (let i = 0; i < texts.length; i++) {
    if (cuts[i + 1] <= y0 + 0.01 || cuts[i] >= y1 - 0.01) continue;
    wide = Math.max(wide, pic.wide[i]);
    lit ||= /\\includegraphics\b/.test(texts[i]);
    level ||= headingOf(texts[i]);
  }
  if (wide <= 2) wide = 0;
  const inner = el.firstChild;
  el.classList.toggle("wide", wide > 0);
  inner.style.width = `${(((pic.W + wide) / pic.W) * 100).toFixed(3)}%`;
  inner.style.aspectRatio = `${pic.W + wide} / ${y1 - y0}`;
  inner.style.background = lit && pic.dark ? "#fff" : "";
  inner.style.borderRadius = lit && pic.dark ? "6px" : "";
  if (text && level) el.setAttribute("role", "heading"), el.setAttribute("aria-level", String(level));
  else el.removeAttribute("role"), el.removeAttribute("aria-level");
  el.texPart = { pic, y0, y1, wide, lit, text, done: false, busy: false };
  near.observe(el);
  sized.observe(el);
  if (el.texNear) void paint(el);
}

const slice = () => {
  const el = div("tex-slice");
  el.append(div("tex-in"));
  return el;
};

/**
 * The layout for `res` (engine.typeset's answer) of the source `j` ({ src, blocks, o }). The whole page goes into
 * `master`, a part for each block that has a place: a reader has it there, with its words. `name` names the page
 * for a screen reader; `before` is the layout before this one, whose picture is closed.
 */
export function place(_measure, master, res, j, name, before) {
  if (!res.doc) return null;
  const texts = j.blocks.map((b) => j.src.slice(b.from, b.to)),
    room = (res.W - 2 * SCREEN.margin) * 2;
  const pic = {
    doc: res.doc,
    pages: res.pages,
    cuts: res.cuts,
    wide: res.wide.map((w) => Math.min(w, room)),
    W: res.W,
    texts,
    dark: light(j.o.ink),
    S: 0,
    rasters: new Map(),
    words: new Map(),
  };
  pic.pageWide = pic.pages.map((pg) =>
    pic.wide.reduce((w, x, i) => (x > 2 && pic.cuts[i + 1] > pg.top && pic.cuts[i] < pg.top + pg.height ? Math.max(w, x) : w), 0)
  );
  before?.close?.();

  let doc = master.querySelector(":scope > .tex-doc");
  if (!doc) {
    doc = div("tex-doc");
    doc.setAttribute("role", "document");
    master.replaceChildren(Object.assign(document.createElement("style"), { textContent: STYLE }), doc);
  }
  doc.setAttribute("aria-label", name);
  const parts = [];
  for (let i = 0; i < texts.length; i++) if (pic.cuts[i + 1] - pic.cuts[i] > 0.5) parts.push([pic.cuts[i], pic.cuts[i + 1]]);
  if (!parts.length && res.height > 0.5) parts.push([0, res.height]);
  while (doc.children.length > parts.length) near.unobserve(doc.lastChild), sized.unobserve(doc.lastChild), doc.lastChild.remove();
  while (doc.children.length < parts.length) doc.append(slice());
  parts.forEach(([y0, y1], k) => show(doc.children[k], pic, y0, y1, true));

  return {
    W: res.W,
    H: res.height,
    cuts: res.cuts,
    n: (before?.n || 0) + 1,
    w: j.o.w,
    ink: j.o.ink,
    src: j.src,
    texts,
    /** Shows the part y0 to y1 of the picture in `piece`, a block's own element. */
    draw(piece, y0, y1) {
      let el = piece.firstElementChild;
      if (!el?.classList.contains("tex-slice")) piece.replaceChildren((el = slice()));
      show(el, pic, y0, y1, false);
    },
    close() {
      pic.rasters.clear();
      pic.words.clear();
      void pic.doc.destroy();
    },
  };
}
