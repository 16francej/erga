// place.js: hands on a box: what it touches, and how it falls into line with the others while a hand moves or resizes it.
//
// Import it from a page's editor script:
//
//   import { snapMove, resize, handlePoints } from "/erga/place.js";
//
// Every Erga server gives this file out at that address. A plain server does too, if it holds this folder as "erga".
// The address always gives the newest version. A page that needs to change this file, or to keep one version of it,
// copies the file into its own folder and imports the copy. The file imports nothing.
//
// Pure geometry, with no page and no pointer. A box is { x, y, w, h } in any unit (px of a canvas, percent of a
// slide). The page's editor reads the pointer, moves its own elements and draws what comes out. A guide line is
// { x, y1, y2 } (upright) or { y, x1, x2 } (level). `reach` is how near an edge must be to a line to go to it: a
// number, or { x, y } where the two directions have different units; 0 is no pull. `others` are the boxes that stay:
// an edge goes to an edge, a middle to a middle. (For the margins and the middle of a surface, give its inner box as
// one of the others.)
//
//   center(box), inside(box, point, pad), overlap(a, b), bounds(boxes), away(points, point)
//   snapMove(others, from, dx, dy, reach)                           a move: { dx, dy, guides }
//   stretch(others, fixed, to, { reach, min, ratio })               from a fixed corner to a held one: { rect, guides }
//   resize(others, from, handle, dx, dy, { reach, min, ratio })     a handle moved by (dx, dy): { rect, guides }
//   handlePoints(box, handles)                                      where each handle sits: [{ handle, x, y }]
//
// A handle is "n", "ne", "e", "se", "s", "sw", "w" or "nw". Its middle is on the box's outline, never beside it.
// erga.css has the look of a selection, the same in every editor: .erga-outline (the outline), .erga-handle with
// data-handle (a handle, placed by its left and top), and .erga-guide (a guide line).

export const center = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
export const inside = (r, p, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
export const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** How far a point is from a line through `pts` (each an [x, y]). */
export function away(pts, p) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1],
      [bx, by] = pts[i],
      dx = bx - ax,
      dy = by - ay;
    const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy));
  }
  return best;
}
/** The rectangle around all of `rects`; null for none. */
export function bounds(rects) {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x)),
    y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/**
 * The nearest of the others' edges and middles to each of `lines` (a low edge, a middle, a high edge; null: not that
 * one), within `reach`: how far to move (d), where the line is (at), and the other (o). An edge goes to an edge, a
 * middle to a middle.
 */
export function nearest(others, lines, axis, reach) {
  let best = null;
  for (const o of others) {
    if (!o.w || !o.h) continue;
    const lo = axis == "x" ? o.x : o.y,
      len = axis == "x" ? o.w : o.h;
    const theirs = [lo, lo + len / 2, lo + len];
    lines.forEach((mine, i) => {
      if (mine == null) return;
      theirs.forEach((t, k) => {
        if ((i == 1) != (k == 1)) return;
        const d = t - mine;
        if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: t, o };
      });
    });
  }
  return best;
}
/** A reach as { x, y }: a number is the same both ways. */
const both = (reach) => (typeof reach == "object" && reach ? { x: +reach.x || 0, y: +reach.y || 0 } : { x: +reach || 0, y: +reach || 0 });
/** The guide lines for a rectangle that fell into line: each from the other's far edge to its own. */
export function guidesFor(moving, sx, sy) {
  const g = [];
  if (sx) g.push({ x: sx.at, y1: Math.min(sx.o.y, moving.y), y2: Math.max(sx.o.y + sx.o.h, moving.y + moving.h) });
  if (sy) g.push({ y: sy.at, x1: Math.min(sy.o.x, moving.x), x2: Math.max(sy.o.x + sy.o.w, moving.x + moving.w) });
  return g;
}
/** A move of the rectangle `from` by (dx, dy), pulled into line with the others: the move to make, and its guides. */
export function snapMove(others, from, dx, dy, reach) {
  const m = { x: from.x + dx, y: from.y + dy, w: from.w, h: from.h },
    near = both(reach);
  const sx = near.x > 0 ? nearest(others, [m.x, m.x + m.w / 2, m.x + m.w], "x", near.x) : null,
    sy = near.y > 0 ? nearest(others, [m.y, m.y + m.h / 2, m.y + m.h], "y", near.y) : null;
  m.x += sx?.d ?? 0;
  m.y += sy?.d ?? 0;
  return { dx: dx + (sx?.d ?? 0), dy: dy + (sy?.d ?? 0), guides: guidesFor(m, sx, sy) };
}
/**
 * The rectangle from a fixed corner to a corner that a hand holds at `to`, pulled into line with the others. `min`:
 * its least size (a number, or { w, h }). `ratio`: a width over a height to keep (an image), which wins over the lines.
 */
export function stretch(others, fixed, to, { reach = 0, min = 24, ratio = 0 } = {}) {
  const r = { x: to.x, y: to.y },
    near = both(reach);
  let guides = [];
  if ((near.x > 0 || near.y > 0) && !ratio) {
    const sx = near.x > 0 ? nearest(others, [r.x, null, null], "x", near.x) : null,
      sy = near.y > 0 ? nearest(others, [r.y, null, null], "y", near.y) : null;
    r.x += sx?.d ?? 0;
    r.y += sy?.d ?? 0;
    guides = guidesFor(
      { x: Math.min(fixed.x, r.x), y: Math.min(fixed.y, r.y), w: Math.abs(r.x - fixed.x), h: Math.abs(r.y - fixed.y) },
      sx,
      sy
    );
  }
  const least = typeof min == "object" ? min : { w: min, h: min };
  let w = Math.max(least.w, Math.abs(r.x - fixed.x)),
    h = Math.max(least.h, Math.abs(r.y - fixed.y));
  if (ratio) {
    w = Math.max(w, h * ratio);
    h = w / ratio;
  }
  return { rect: { x: r.x < fixed.x ? fixed.x - w : fixed.x, y: r.y < fixed.y ? fixed.y - h : fixed.y, w, h }, guides };
}

/**
 * The rectangle `from` with one handle moved by (dx, dy), pulled into line with the others. A corner ("nw") changes
 * both sizes, and its opposite corner stays; a side ("e") changes one size, and its opposite side stays. `min`: the
 * least size (a number, or { w, h }). `ratio`: a width over a height to keep, at a corner.
 */
export function resize(others, from, handle, dx, dy, { reach = 0, min = 24, ratio = 0 } = {}) {
  const west = handle.includes("w"),
    east = handle.includes("e"),
    north = handle.includes("n"),
    south = handle.includes("s"),
    least = typeof min == "object" ? min : { w: min, h: min };
  if ((west || east) && (north || south)) {
    const fixed = { x: west ? from.x + from.w : from.x, y: north ? from.y + from.h : from.y },
      to = { x: (west ? from.x : from.x + from.w) + dx, y: (north ? from.y : from.y + from.h) + dy };
    // (The corner never goes past the one that stays.)
    to.x = west ? Math.min(to.x, fixed.x - least.w) : Math.max(to.x, fixed.x + least.w);
    to.y = north ? Math.min(to.y, fixed.y - least.h) : Math.max(to.y, fixed.y + least.h);
    return stretch(others, fixed, to, { reach, min: least, ratio });
  }
  const near = both(reach),
    rect = { ...from };
  let sx = null,
    sy = null;
  if (west || east) {
    const edge = (west ? from.x : from.x + from.w) + dx;
    sx = near.x > 0 ? nearest(others, [edge, null, null], "x", near.x) : null;
    const at = edge + (sx?.d ?? 0);
    rect.w = Math.max(least.w, west ? from.x + from.w - at : at - from.x);
    if (west) rect.x = from.x + from.w - rect.w;
    if (rect.w == least.w) sx = null;
  } else if (north || south) {
    const edge = (north ? from.y : from.y + from.h) + dy;
    sy = near.y > 0 ? nearest(others, [edge, null, null], "y", near.y) : null;
    const at = edge + (sy?.d ?? 0);
    rect.h = Math.max(least.h, north ? from.y + from.h - at : at - from.y);
    if (north) rect.y = from.y + from.h - rect.h;
    if (rect.h == least.h) sy = null;
  }
  return { rect, guides: guidesFor(rect, sx, sy) };
}
/** Where each handle of a box sits: its middle on the outline, at a corner or in the middle of a side. */
export function handlePoints(r, handles = ["nw", "ne", "se", "sw"]) {
  return handles.map((handle) => ({
    handle,
    x: r.x + (handle.includes("w") ? 0 : handle.includes("e") ? r.w : r.w / 2),
    y: r.y + (handle.includes("n") ? 0 : handle.includes("s") ? r.h : r.h / 2),
  }));
}
