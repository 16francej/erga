// The talk's own edits (<meta name="erga-api" content="api.js">): add, delete and place a stop, change the order of
// the stops, and put an image on the canvas or in a stop. The editor's controls on the page call them (talk.js), Erga
// calls add_image when a person drops an image on the canvas (talk.js says where: window.ergaDrop), and agents do
// (call_edit). Stops are numbered from 1, in the page's order, which is the talk's order: each is a
// <section class="stop"> in the canvas, placed by the left, top and width of its style (px), and turned by its rotate.
// Keep every <section> in the canvas a stop: a stop's number is its place among them.
//
// apply() is pure: it reads the page's HTML and answers operations on it. It imports no other file.

/** A stop's width when its style gives none (index.html's style), a stop's shape, and the least and the most width. */
const WIDTH = 960,
  RATIO = 16 / 9,
  LEAST = 40,
  MOST = 20000;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const sel = (n) => `.canvas > section:nth-of-type(${n})`;
const num = (v) => typeof v == "number" && Number.isFinite(v);
const round = (v) => Math.round(v);

/** A style's declarations, in order: [name, value]. A ";" in a string or in brackets (a data: address) ends nothing. */
function declarations(style) {
  const out = [];
  let depth = 0,
    quote = "",
    from = 0;
  const push = (to) => {
    const d = style.slice(from, to),
      i = d.indexOf(":");
    if (i > 0 && d.slice(i + 1).trim()) out.push([d.slice(0, i).trim(), d.slice(i + 1).trim()]);
    from = to + 1;
  };
  for (let i = 0; i < style.length; i++) {
    const c = style[i];
    if (quote) quote = c == quote ? "" : quote;
    else if (c == '"' || c == "'") quote = c;
    else if (c == "(") depth++;
    else if (c == ")") depth = Math.max(0, depth - 1);
    else if (c == ";" && !depth) push(i);
  }
  push(style.length);
  return out;
}
/** `style` with the declarations of `set` (a null takes one out); the others stay as they are, in their order. */
function restyle(style, set) {
  const all = declarations(style);
  for (const [name, value] of Object.entries(set)) {
    const at = all.findIndex((d) => d[0].toLowerCase() == name);
    if (value == null) {
      if (at >= 0) all.splice(at, 1);
    } else if (at >= 0) all[at][1] = value;
    else all.push([name, value]);
  }
  return all.map(([name, value]) => `${name}: ${value}`).join("; ");
}

/**
 * The page's stops, as written, in order: each one's style, and its box in px and degrees. A tag that is only text
 * is no stop: one in an HTML comment, or in a style or a script (index.html's own style names the tag).
 */
function stopsOf(html) {
  const stops = [],
    page = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, "");
  for (const m of page.matchAll(/<section\b[^>]*>/gi)) {
    const attr = (name) => {
      const a = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(m[0]);
      return a ? (a[1] ?? a[2]) : "";
    };
    if (!/(?:^|\s)stop(?:\s|$)/.test(attr("class"))) continue;
    const style = attr("style")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&"),
      of = Object.fromEntries(declarations(style).map(([k, v]) => [k.toLowerCase(), v])),
      px = (v, d) => (Number.isFinite(Number.parseFloat(v)) ? Number.parseFloat(v) : d),
      w = px(of.width, WIDTH);
    stops.push({ style, x: px(of.left, 0), y: px(of.top, 0), w, h: w / RATIO, r: px(of.rotate, 0) });
  }
  return stops;
}

/** (x, y) turned by `deg`, as CSS rotate() turns it. */
function turn(x, y, deg) {
  const a = (deg * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}
const middle = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
/** Whether box b lies inside box a: b is smaller, and its middle is in a (in a's own axes). As edit.js's inside. */
function inside(a, b) {
  const d = turn(middle(b).x - middle(a).x, middle(b).y - middle(a).y, -a.r);
  return b.w < a.w && Math.abs(d.x) < a.w / 2 && Math.abs(d.y) < a.h / 2;
}

/** A free place for a new stop `w` wide near stop `a`: beside it first, then further out. */
function freeSpot(stops, a, w) {
  const h = w / RATIO,
    c = middle(a),
    reach = Math.max(a.w, w);
  const hits = (x, y) =>
    stops.some((s) => {
      // (A turned stop takes a little more room. A small stop inside another is in the other's room already.)
      const pad = 90 + (s.r ? s.w * 0.08 : 0);
      return s.w > 400 && x < s.x + s.w + pad && x + w > s.x - pad && y < s.y + s.h + pad && y + h > s.y - pad;
    });
  const ways = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
  ];
  for (let k = 1; k < 8; k++)
    for (const [dx, dy] of ways) {
      const x = c.x + dx * k * (reach / 2 + w / 2 + 300) - w / 2,
        y = c.y + dy * k * (reach / RATIO / 2 + h / 2 + 240) - h / 2;
      if (!hits(x, y)) return { x, y };
    }
  return { x: a.x + reach + 300, y: a.y };
}

const STOP = { type: "integer", minimum: 1, description: "The stop's number, from 1, in the talk's order." };
const PX = (what) => ({ type: "number", description: what });

export default {
  name: "talk",
  description: "The talk's stops: add, delete, order, place; an image on the canvas or in a stop.",
  edits: [
    {
      name: "add_stop",
      description: "Adds a stop after another, with a title and a line of text, in a free place near it.",
      input: {
        type: "object",
        properties: {
          after: { type: "integer", minimum: 0, description: "The stop it comes after in the talk's order; 0 for the start." },
          title: { type: "string", description: "Its heading (else a placeholder)." },
          text: { type: "string", description: "Its line of text, plain (else a placeholder)." },
          x: PX("Its left edge on the canvas in px (else: a free place near the stop before it)."),
          y: PX("Its top edge on the canvas in px."),
          width: PX("Its width in px (default 960). Its height is 9/16 of it. A small stop inside another is a zoom-in."),
        },
        required: ["after"],
      },
    },
    {
      name: "delete_stop",
      description: "Deletes a stop.",
      input: { type: "object", properties: { stop: STOP }, required: ["stop"] },
    },
    {
      name: "move_stop",
      description: "Moves a stop to another place in the talk's order. The path on the canvas follows.",
      input: {
        type: "object",
        properties: { stop: STOP, to: { ...STOP, description: "Its number after the move." } },
        required: ["stop", "to"],
      },
    },
    {
      name: "place_stop",
      description: "Places a stop on the canvas: its left, top, width and turn. Give only what changes.",
      input: {
        type: "object",
        properties: {
          stop: STOP,
          x: PX("Its left edge on the canvas in px."),
          y: PX("Its top edge on the canvas in px."),
          width: PX("Its width in px: how far the camera zooms. Its text scales with it."),
          rotate: PX("Its turn in degrees (0: none). The camera turns to meet it."),
          carry: { type: "boolean", description: "true: the smaller stops inside it keep their place in it." },
        },
        required: ["stop"],
      },
    },
    {
      name: "add_image",
      description: "Puts an image on the canvas, or in a stop, which it then moves and scales with.",
      input: {
        type: "object",
        properties: {
          stop: { type: "integer", minimum: 0, description: "The stop it belongs to, from 1 in the talk's order; 0: the canvas itself." },
          x: PX("Its left edge: on the canvas in px; in a stop, in % of the stop's width."),
          y: PX("Its top edge: on the canvas in px; in a stop, in % of the stop's height."),
          width: PX("Its width: on the canvas in px (default 480); in a stop, in % of the stop's width (default 25)."),
          file: {
            type: "object",
            description: "The image: its address from the page (images/…), its name, and its size in px if known.",
            properties: { src: { type: "string" }, name: { type: "string" }, width: { type: "number" }, height: { type: "number" } },
            required: ["src"],
          },
          index: {
            type: "integer",
            minimum: 0,
            description: "One of several images at once: which (from 0). Each sits a little further down and right.",
          },
        },
        required: ["stop", "x", "y", "file"],
      },
    },
  ],
  apply(html, edit, input) {
    const stops = stopsOf(html),
      count = stops.length,
      i = input ?? {};
    const no = (n) =>
      !Number.isInteger(n) || n < 1 || n > count
        ? count
          ? `There's no stop ${n}: the talk has stops 1 to ${count}.`
          : "The talk has no stops."
        : null;
    if (edit == "add_stop") {
      const { after, title, text, x, y, width } = i;
      if (!Number.isInteger(after) || after < 0 || after > count)
        return {
          refused: count ? `after is a stop's number, 1 to ${count}, or 0 for the start.` : "after is 0: the talk has no stops yet.",
        };
      if ([x, y, width].some((v) => v != null && !num(v))) return { refused: "x, y and width are numbers of px." };
      if ((x == null) != (y == null)) return { refused: "Give x and y together, or neither: then the stop takes a free place." };
      if (width != null && !(width >= LEAST && width <= MOST)) return { refused: `width is ${LEAST} to ${MOST} px.` };
      const w = width ?? WIDTH,
        near = stops[Math.max(0, after - 1)],
        at = num(x) && num(y) ? { x, y } : near ? freeSpot(stops, near, w) : { x: 0, y: 0 };
      const says = (s, d) => esc((typeof s == "string" && s.trim()) || d);
      const html = `<section class="stop" style="left: ${round(at.x)}px; top: ${round(at.y)}px; width: ${round(w)}px">\n  <h2>${says(title, "New stop")}</h2>\n  <p>${says(text, "Type here.")}</p>\n</section>`;
      if (!count) return [{ op: "insert", html, into: ".canvas" }];
      return [after == 0 ? { op: "insert", html, before: sel(1) } : { op: "insert", html, after: sel(after) }];
    }
    if (edit == "delete_stop") {
      const n = i.stop;
      if (no(n)) return { refused: no(n) };
      if (count == 1) return { refused: "A talk keeps at least one stop." };
      // The caret goes to the stop before (the first: the one after).
      return [
        { op: "remove", el: sel(n) },
        { op: "caret", el: sel(n > 1 ? n - 1 : 2) },
      ];
    }
    if (edit == "move_stop") {
      const { stop: n, to } = i;
      if (no(n) || no(to)) return { refused: no(n) || no(to) };
      if (n == to) return { refused: `Stop ${n} is at place ${to} already.` };
      // (The caret goes to the end of the stop's first text: with no word on it, Erga selects that text.)
      return [
        to > n ? { op: "move", el: sel(n), after: sel(to) } : { op: "move", el: sel(n), before: sel(to) },
        { op: "caret", el: sel(n) },
      ];
    }
    if (edit == "place_stop") {
      const { stop: n, x, y, width, rotate, carry } = i;
      if (no(n)) return { refused: no(n) };
      if ([x, y, width, rotate].some((v) => v != null && !num(v)))
        return { refused: "x, y and width are numbers of px; rotate is a number of degrees." };
      if (width != null && !(width >= LEAST && width <= MOST)) return { refused: `width is ${LEAST} to ${MOST} px.` };
      if ([x, y, width, rotate].every((v) => v == null)) return { refused: "Give what changes: x, y, width or rotate." };
      const was = stops[n - 1],
        w = width ?? was.w,
        now = { x: x ?? was.x, y: y ?? was.y, w, h: w / RATIO, r: rotate ?? was.r };
      const style = (s, b) =>
        restyle(s.style, {
          left: `${round(b.x)}px`,
          top: `${round(b.y)}px`,
          width: `${round(b.w)}px`,
          rotate: Math.round(b.r * 10) ? `${Math.round(b.r * 10) / 10}deg` : null,
        });
      const ops = [{ op: "attr", el: sel(n), name: "style", value: style(was, now) }];
      if (carry === true) {
        // What was at a point of the stop stays at that point of it: each smaller stop inside it moves, scales and turns with it.
        const k = now.w / was.w,
          dr = now.r - was.r,
          m0 = middle(was),
          m1 = middle(now);
        stops.forEach((s, j) => {
          if (j == n - 1 || !inside(was, s)) return;
          const d = turn(k * (middle(s).x - m0.x), k * (middle(s).y - m0.y), dr),
            // (A stop inside it stays a stop: no smaller than the smallest, however small the stop it is in.)
            sw = Math.min(MOST, Math.max(LEAST, s.w * k));
          ops.push({
            op: "attr",
            el: sel(j + 1),
            name: "style",
            value: style(s, { x: m1.x + d.x - sw / 2, y: m1.y + d.y - sw / RATIO / 2, w: sw, r: s.r + dr }),
          });
        });
      }
      return [...ops, { op: "caret", el: sel(n) }];
    }
    if (edit == "add_image") {
      const { stop: n = 0, x, y, file, index = 0 } = i;
      if (!Number.isInteger(n) || n < 0 || n > count) return { refused: `stop is a stop's number, 1 to ${count}, or 0 for the canvas.` };
      if (!num(x) || !num(y))
        return { refused: n ? "x and y are numbers: % of the stop's width and height." : "x and y are numbers of px." };
      if (!file || typeof file.src != "string" || !file.src) return { refused: "file.src is the image's address from the page." };
      const width = num(i.width) && i.width > 0 ? i.width : n ? 25 : 480,
        unit = n ? "%" : "px",
        step = (n ? 2.5 : 24) * (Number.isInteger(index) && index > 0 ? index : 0),
        at = (v) => `${Math.round((v + step) * 10) / 10}${unit}`;
      const size =
        num(file.width) && num(file.height) && file.width > 0 && file.height > 0
          ? ` width="${Math.round(file.width)}" height="${Math.round(file.height)}"`
          : "";
      const img = `<img src="${esc(file.src)}"${size} alt="${esc(file.name ?? "")}" style="position: absolute; left: ${at(x)}; top: ${at(y)}; width: ${Math.round(width * 10) / 10}${unit}; height: auto; border-radius: 6px">`;
      return [{ op: "insert", html: img, into: n ? sel(n) : ".canvas" }];
    }
    return { refused: `The talk has no edit "${edit}".` };
  },
};
