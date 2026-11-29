// layout.js: the page's layout, for typeset.js: the engine's picture in the page, and each block's part of it.
//
// All that knows the picture's kind (an SVG from Typst) is here. typeset.js knows a layout only as:
//   W, H        the picture's size, in the engine's points
//   cuts        where each block's part starts (cuts[i] to cuts[i + 1] is the block i)
//   n           its number: one more for each new picture
//   w, ink      the width and ink that it was typeset for
//   src, texts  the source that it is a layout of, and each block's text
//   draw(el, y0, y1)   fills the element `el` with the part of the picture from y0 to y1
// An engine with another kind of picture gives a `place` of its own, with the same arguments and the same answer.

/** Links in a picture from an engine go only to the web, to mail, or to a place in the page. */
function safeLinks(root) {
  for (const a of root.querySelectorAll("a")) {
    for (const name of ["href", "xlink:href"]) {
      const to = a.getAttribute(name);
      if (to != null && !/^(?:https?:|mailto:|#)/i.test(to.trim())) a.setAttribute(name, "#");
    }
    if (a.getAttribute("target") == "_blank") a.setAttribute("rel", "noopener noreferrer");
  }
}

/**
 * The engine's picture (`res`: { svg, map, marked }) goes into `master` (by way of `measure`), and each block of the source `j`
 * ({ src, blocks, o }) gets its part of it. Answers the layout: the picture's size (W, H), where each block's part
 * starts (cuts), how to draw a part of it (draw), and what it is a layout of (src, texts, w, ink). `name`
 * names the picture for a screen reader; `before` is the layout before this one. null when the picture has no page.
 */
export function place(measure, master, res, j, name, before) {
  // (The picture is measured in a box that is always laid out: the page's own pane is not, while only the source shows.)
  measure.innerHTML = res.svg;
  const doc = measure.querySelector("svg"),
    sheets = doc ? [...doc.querySelectorAll("g.typst-page")] : [];
  if (!doc || !sheets.length) return null;
  safeLinks(measure);
  doc.removeAttribute("width");
  doc.removeAttribute("height");
  doc.setAttribute("role", "document");
  doc.setAttribute("aria-label", name);
  const W = Number(doc.getAttribute("data-width")) || doc.viewBox.baseVal.width || j.o.w,
    H = Number(doc.getAttribute("data-height")) || doc.viewBox.baseVal.height || 0,
    n = j.blocks.length;
  const moved = (el) => /translate\(\s*[-\d.]+[ ,]+([-\d.]+)/.exec(el.getAttribute("transform") || "");
  // (A screen has one page. A source that still makes more has them one under the other: each one's place.)
  const offsets = sheets.map((g) => Number(moved(g)?.[1]) || 0);
  // The page's top parts (a line of text, an equation, a table, a list), each with a name and its place: a block
  // shows the parts that are in its own part of the page. (Not the whole page for each block: a long paper has
  // hundreds of blocks.)
  const kids = [];
  sheets.forEach((sheet, s) =>
    [...(sheet.querySelector(":scope > g.typst-group") || sheet).children].forEach((el, k) => {
      let box = null;
      try {
        box = el.getBBox();
      } catch {}
      if (!box || !(box.height > 0 || box.width > 0)) return;
      const at = moved(el);
      // (A part that is not simply moved to its place counts for the whole page.)
      const plain = at || !el.hasAttribute("transform");
      // (A flat part, as a rule across the page, counts with a point above and below it.)
      const y = offsets[s] + (at ? Number(at[1]) : 0) + box.y - (box.height > 0 ? 0 : 1),
        h = box.height > 0 ? box.height : 2;
      el.id = `ts-k${s}-${k}`;
      kids.push({ id: el.id, dy: offsets[s], top: plain ? y : -Infinity, bottom: plain ? y + h : Infinity });
    })
  );
  const ys = [];
  for (const [i, y, sheet = 1] of res.map || []) ys[i] = (offsets[sheet - 1] || 0) + y;
  // A cut is midway between a block and the ink above it (never more than 6 above the block; with no ink near, a
  // little above the block, less between two items of a list). A block with no place on the page (a rule) has no
  // height.
  const cuts = new Array(n + 1).fill(H);
  for (let i = n - 1; i >= 0 && res.marked; i--) {
    if (ys[i] == null) {
      cuts[i] = cuts[i + 1];
      continue;
    }
    let above = -Infinity;
    for (const k of kids) if (k.bottom <= ys[i] + 0.5 && k.bottom > above) above = k.bottom;
    const tight = j.blocks[i].item && j.blocks[i - 1]?.item;
    const cut = above > ys[i] - 12 ? Math.max(ys[i] - 6, (above + ys[i]) / 2) : ys[i] - (tight ? 3.4 : 4.5);
    cuts[i] = Math.min(cuts[i + 1], Math.max(0, cut));
  }
  // The first block with a place starts at the page's top (without marks: the whole page is the first block).
  const top = res.marked ? ys.findIndex((y) => y != null) : 0;
  for (let i = 0; i <= Math.max(0, top); i++) cuts[i] = 0;
  master.replaceChildren(doc);
  const number = (before?.n || 0) + 1;
  /** The part of the picture from y0 to y1, in `el`: only the top parts that are there, by their names. */
  const draw = (el, y0, y1) => {
    const range = `${number}|${y0}|${y1}`;
    if (el.dataset.range == range) return;
    el.dataset.range = range;
    const uses = kids.map((c) =>
      c.bottom > y0 + 0.01 && c.top < y1 - 0.01 ? `<use href="#${c.id}"${c.dy ? ` transform="translate(0 ${c.dy})"` : ""}/>` : ""
    );
    el.innerHTML = `<svg viewBox="0 ${y0} ${W} ${y1 - y0}" aria-hidden="true">${uses.join("")}</svg>`;
  };
  return { W, H, cuts, draw, n: number, w: j.o.w, ink: j.o.ink, src: j.src, texts: j.blocks.map((b) => j.src.slice(b.from, b.to)) };
}

/**
 * Each block's part of the last page that the engine made: [top, bottom], for the blocks' texts now (`cur`) of the
 * source `src`. While the file is ahead of that page (a
 * key ago, or source that doesn't compile yet), the blocks before and after the change keep their parts, and the
 * changed block shows what was between them.
 */
export function partsOf(layout, cur, src) {
  if (!layout) return cur.map(() => [0, 0]);
  const c = layout.cuts,
    old = layout.texts,
    n = old.length,
    m = cur.length;
  let p = 0,
    s = 0;
  if (layout.src != src) {
    while (p < n && p < m && old[p] == cur[p]) p++;
    while (s < n - p && s < m - p && old[n - 1 - s] == cur[m - 1 - s]) s++;
  } else p = m;
  return cur.map((_, i) =>
    i < p ? [c[i], c[i + 1]] : i >= m - s ? [c[i - m + n], c[i - m + n + 1]] : i == p ? [c[p], c[n - s]] : [c[n - s], c[n - s]]
  );
}
