// The deck's own edits (<meta name="erga-api" content="api.js">): slides (add, duplicate, delete, move) and the boxes
// on them (add, place, style, duplicate, delete, an image). The deck's editor calls them for every button and every
// drag (erga/deck/editor.js), Erga calls add_image when a person drops an image on a slide, and agents call them
// (call_edit). So what a person does by hand, an agent can do, and the reverse.
//
// A slide is a <section class="slide"> in <body>, numbered from 1. Each element directly in a slide is a box, numbered
// from 1 in the slide's order (the last one is on top). A text box is
//   <div class="box body" style="left: 6%; top: 30%; width: 88%"><p>Words</p></div>
// with its place in percent of the slide (left and width of its width, top of its height; its height fits its text),
// its text style as a class (title, heading or body; a title's first line is an h1, a heading's an h2), text-align in
// its style, and data-hint for the grey words an empty box shows in the editor. Pure, with no page: it reads the HTML as written and answers Erga's operations.

const ROLES = ["title", "heading", "body"];
const ALIGNS = ["left", "center", "right"];
/** The slide's margins, where a new box starts: percent of its width, and of its height. */
const MX = 6,
  MY = 10;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s) => esc(s).replace(/"/g, "&quot;");
const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const slideSel = (n) => `body > section:nth-of-type(${n})`;
const boxSel = (n, k) => `${slideSel(n)} > *:nth-child(${k})`;

/** The deck as written: each slide's place in the HTML, and its boxes (tag, open tag, place). Comments and scripts don't count. */
function read(html) {
  const re = /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?<\/\1\s*>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  // The <body> tag itself: not those words in a comment or a style before it. (A piece of HTML with no <body>: all of it.)
  let start = 0;
  for (let m; (m = re.exec(html)); )
    if (m[3]?.toLowerCase() == "body" && !m[2]) {
      start = re.lastIndex;
      break;
    }
  re.lastIndex = start;
  const slides = [];
  let depth = 0,
    slide = null,
    box = null;
  for (let m; (m = re.exec(html)); ) {
    if (!m[3]) continue;
    const tag = m[3].toLowerCase(),
      alone = VOID.has(tag) || /\/\s*$/.test(m[4]);
    if (m[2]) {
      if (--depth < 0) break;
      if (depth == 0 && slide) (slide.to = re.lastIndex), (slide = null);
      else if (depth == 1 && box) (box.to = re.lastIndex), (box = null);
      continue;
    }
    if (depth == 0 && tag == "section") slides.push((slide = { from: m.index, to: re.lastIndex, boxes: [] }));
    else if (depth == 1 && slide) {
      slide.boxes.push((box = { tag, open: m[0], from: m.index, to: re.lastIndex }));
      if (alone) box = null;
    }
    if (!alone) depth++;
  }
  return slides;
}

/** An attribute of an open tag, as written (null: it has none). */
function attrOf(open, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(open);
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3])
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
/** A style attribute as its declarations, in order. */
function styleOf(text) {
  const out = new Map();
  for (const d of String(text ?? "").split(";")) {
    const i = d.indexOf(":");
    if (i > 0 && d.slice(i + 1).trim()) out.set(d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim());
  }
  return out;
}
const styleText = (map) => [...map].map(([k, v]) => `${k}: ${v}`).join("; ");
const pct = (v) => `${r1(v)}%`;
const num = (v) => (typeof v == "number" && Number.isFinite(v) ? v : null);

/**
 * A text box's HTML. Its text is plain: each line a paragraph. A title's first line is a heading (h1), and a
 * heading's an h2: a document is named after its first h1, and a reader's tools find the headings.
 */
function textBox({ role, x, y, w, align, hint, text }) {
  const style = `left: ${pct(x)}; top: ${pct(y)}; width: ${pct(w)}` + (align && align != "left" ? `; text-align: ${align}` : "");
  const lines = String(text ?? "").split("\n"),
    first = role == "title" ? "h1" : role == "heading" ? "h2" : "p";
  return (
    `<div class="box ${role}"${hint ? ` data-hint="${escAttr(hint)}"` : ""} style="${style}">` +
    lines.map((l, i) => `<${i ? "p" : first}>${esc(l)}</${i ? "p" : first}>`).join("") +
    `</div>`
  );
}
/** A new slide's HTML: a title slide (a title and a line, in the middle), a slide with a heading and text, or an empty one. */
function slideHtml(layout, title, text) {
  const wide = 100 - 2 * MX;
  const boxes =
    layout == "title"
      ? [
          textBox({ role: "title", x: MX, y: 32, w: wide, align: "center", hint: "Title", text: title }),
          textBox({ role: "body", x: MX, y: 52, w: wide, align: "center", hint: "Subtitle", text }),
        ]
      : layout == "blank"
        ? []
        : [
            textBox({ role: "heading", x: MX, y: MY, w: wide, hint: "Title", text: title }),
            textBox({ role: "body", x: MX, y: 30, w: wide, hint: "Text", text }),
          ];
  return `<section class="slide">\n${boxes.map((b) => `  ${b}\n`).join("")}</section>`;
}

const SLIDE = { type: "integer", minimum: 1, description: "The slide's number, from 1, in the deck's order." };
const BOX = {
  type: "integer",
  minimum: 1,
  description: "The box's number on its slide, from 1, in the slide's order (the last is on top).",
};
const X = { type: "number", description: "Its left edge, in percent of the slide's width (the margin is 6)." };
const Y = { type: "number", description: "Its top edge, in percent of the slide's height (the margin is 10)." };
const W = {
  type: "number",
  description: "Its width, in percent of the slide's width (text: 8 to 100; a picture may be narrower). Its height fits its content.",
};
const ROLE = { type: "string", enum: ROLES, description: "Its text style: title, heading or body. The page's styles say how each looks." };
const ALIGN = { type: "string", enum: ALIGNS, description: "How its text lines up." };

export default {
  name: "slides",
  description: "The deck: its slides (add, duplicate, delete, move) and the boxes on them (add, place, style, duplicate, delete).",
  edits: [
    {
      name: "add_slide",
      description: "Adds a slide after another: a heading and text, a title slide, or a blank one.",
      input: {
        type: "object",
        properties: {
          after: { type: "integer", minimum: 0, description: "The slide it comes after; 0 for the start." },
          layout: {
            type: "string",
            enum: ["content", "title", "blank"],
            description: "content (default): a heading and text. title: a title and a line, in the middle. blank: no boxes.",
          },
          title: { type: "string", description: "Its heading, plain text (else an empty box with a hint)." },
          text: { type: "string", description: "Its text, plain; each line is a paragraph." },
        },
        required: ["after"],
      },
    },
    {
      name: "duplicate_slide",
      description: "Puts a copy of a slide after it.",
      input: { type: "object", properties: { slide: SLIDE }, required: ["slide"] },
    },
    { name: "delete_slide", description: "Deletes a slide.", input: { type: "object", properties: { slide: SLIDE }, required: ["slide"] } },
    {
      name: "move_slide",
      description: "Moves a slide to another place in the deck.",
      input: {
        type: "object",
        properties: { slide: SLIDE, to: { ...SLIDE, description: "Its number after the move." } },
        required: ["slide", "to"],
      },
    },
    {
      name: "add_box",
      description: "Adds a text box to a slide. It becomes the slide's last box.",
      input: {
        type: "object",
        properties: {
          slide: SLIDE,
          text: { type: "string", description: "Its text, plain; each line is a paragraph." },
          role: ROLE,
          align: ALIGN,
          x: X,
          y: Y,
          w: W,
        },
        required: ["slide"],
      },
    },
    {
      name: "set_box",
      description: "Moves a box, sets its width, its text style or how its text lines up. Give only what changes.",
      input: {
        type: "object",
        properties: { slide: SLIDE, box: BOX, x: X, y: Y, w: W, role: ROLE, align: ALIGN },
        required: ["slide", "box"],
      },
    },
    {
      name: "duplicate_box",
      description: "Puts a copy of a box on its slide, a little lower and to the right. It becomes the slide's last box.",
      input: { type: "object", properties: { slide: SLIDE, box: BOX }, required: ["slide", "box"] },
    },
    {
      name: "delete_box",
      description: "Deletes a box.",
      input: { type: "object", properties: { slide: SLIDE, box: BOX }, required: ["slide", "box"] },
    },
    {
      name: "add_image",
      description: "Puts an image on a slide, as a box that a person can move and size.",
      input: {
        type: "object",
        properties: {
          slide: SLIDE,
          file: {
            type: "object",
            description: "The image: its address from the page (images/…), its name, and its size in px if known.",
            properties: { src: { type: "string" }, name: { type: "string" }, width: { type: "number" }, height: { type: "number" } },
            required: ["src"],
          },
          x: X,
          y: Y,
          w: W,
        },
        required: ["slide", "file"],
      },
    },
  ],
  apply(html, edit, input) {
    const slides = read(html),
      count = slides.length;
    input = input && typeof input == "object" ? input : {};
    const noSlide = (n) =>
      !Number.isInteger(n) || n < 1 || n > count
        ? count
          ? `There's no slide ${n}: the deck has slides 1 to ${count}.`
          : "The deck has no slides."
        : null;
    const noBox = (n, k) => {
      if (noSlide(n)) return noSlide(n);
      const boxes = slides[n - 1].boxes.length;
      return !Number.isInteger(k) || k < 1 || k > boxes
        ? boxes
          ? `There's no box ${k} on slide ${n}: it has boxes 1 to ${boxes}.`
          : `Slide ${n} has no boxes.`
        : null;
    };
    const place = (name, lo, hi) => (input[name] == null ? null : num(input[name]) == null ? NaN : clamp(input[name], lo, hi));

    if (edit == "add_slide") {
      const { after, layout = "content", title = "", text = "" } = input;
      if (!["content", "title", "blank"].includes(layout)) return { refused: "A slide's layout is content, title or blank." };
      if (typeof title != "string" || typeof text != "string") return { refused: "title and text are plain text." };
      if (!count) return { refused: 'The page has no slides to put one beside: add a <section class="slide"> to its <body> with edit.' };
      if (!Number.isInteger(after) || after < 0 || after > count)
        return { refused: `after is a slide's number, 1 to ${count}, or 0 for the start.` };
      const slide = slideHtml(layout, title.replace(/\n/g, " "), text);
      return [after == 0 ? { op: "insert", html: slide, before: slideSel(1) } : { op: "insert", html: slide, after: slideSel(after) }];
    }
    if (edit == "duplicate_slide") {
      const n = input.slide;
      if (noSlide(n)) return { refused: noSlide(n) };
      return [{ op: "insert", html: html.slice(slides[n - 1].from, slides[n - 1].to), after: slideSel(n) }];
    }
    if (edit == "delete_slide") {
      const n = input.slide;
      if (noSlide(n)) return { refused: noSlide(n) };
      if (count == 1) return { refused: "A deck keeps at least one slide." };
      return [{ op: "remove", el: slideSel(n) }];
    }
    if (edit == "move_slide") {
      const { slide: n, to } = input;
      if (noSlide(n) || noSlide(to)) return { refused: noSlide(n) || noSlide(to) };
      if (n == to) return { refused: `Slide ${n} is there already.` };
      return [to > n ? { op: "move", el: slideSel(n), after: slideSel(to) } : { op: "move", el: slideSel(n), before: slideSel(to) }];
    }
    if (edit == "add_box") {
      const n = input.slide,
        { role = "body", align = "left", text = "" } = input;
      if (noSlide(n)) return { refused: noSlide(n) };
      if (!ROLES.includes(role)) return { refused: `A box's text style is one of ${ROLES.join(", ")}.` };
      if (!ALIGNS.includes(align)) return { refused: `A box's text lines up ${ALIGNS.join(", ")}.` };
      if (typeof text != "string") return { refused: "text is plain text." };
      const w = place("w", 8, 100) ?? 30;
      let x = place("x", 4 - w, 96) ?? (100 - w) / 2,
        y = place("y", -50, 96) ?? 44;
      if ([w, x, y].some(Number.isNaN)) return { refused: "x, y and w are numbers: percent of the slide." };
      // With no place given: in the middle, and a little lower and to the right of a box that is there already.
      const at = slides[n - 1].boxes.map((b) => styleOf(attrOf(b.open, "style")));
      const taken = () =>
        at.some((st) => Math.abs(Number.parseFloat(st.get("left")) - x) < 1 && Math.abs(Number.parseFloat(st.get("top")) - y) < 1);
      if (input.x == null && input.y == null) while (taken() && y < 86) (x += 2.5), (y += 4.5);
      return [{ op: "insert", html: textBox({ role, x, y, w, align, text }), into: slideSel(n) }];
    }
    if (edit == "set_box") {
      const { slide: n, box: k, role, align } = input;
      if (noBox(n, k)) return { refused: noBox(n, k) };
      if (role != null && !ROLES.includes(role)) return { refused: `A box's text style is one of ${ROLES.join(", ")}.` };
      if (align != null && !ALIGNS.includes(align)) return { refused: `A box's text lines up ${ALIGNS.join(", ")}.` };
      const box = slides[n - 1].boxes[k - 1],
        open = box.open,
        ops = [];
      const before = attrOf(open, "style") ?? "",
        style = styleOf(before);
      // (A strip of the box stays on the slide, as when a hand moves it.)
      const w = place("w", 2, 100),
        x = place("x", 4 - (w ?? (Number.parseFloat(style.get("width")) || 0)), 96),
        y = place("y", -50, 96);
      if ([w, x, y].some(Number.isNaN)) return { refused: "x, y and w are numbers: percent of the slide." };
      if (x != null) style.set("left", pct(x));
      if (y != null) style.set("top", pct(y));
      if (w != null) style.set("width", pct(w));
      if (align) style.set("text-align", align);
      if (styleText(style) != styleText(styleOf(before)))
        ops.push({ op: "attr", el: boxSel(n, k), name: "style", value: styleText(style) });
      if (role) {
        const was = (attrOf(open, "class") ?? "").split(/\s+/).filter(Boolean),
          now = [...was.filter((c) => !ROLES.includes(c) && c != "box")];
        now.unshift("box", role);
        if (now.join(" ") != was.join(" ")) ops.push({ op: "attr", el: boxSel(n, k), name: "class", value: now.join(" ") });
        // Its first line follows the style: a title's is an h1, a heading's an h2, a body's a p.
        const inner = html.slice(box.from + open.length, box.to),
          first = /^\s*<(h1|h2|p)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i.exec(inner),
          tag = role == "title" ? "h1" : role == "heading" ? "h2" : "p",
          end = first ? inner.toLowerCase().indexOf(`</${first[1].toLowerCase()}`, first[0].length) : -1;
        if (end >= 0 && first[1].toLowerCase() != tag)
          ops.push({
            op: "replace",
            el: `${boxSel(n, k)} > *:nth-child(1)`,
            html: `<${tag}${first[2]}>${inner.slice(first[0].length, end)}</${tag}>`,
          });
      }
      return ops.length ? ops : { refused: `Box ${k} of slide ${n} is like that already.` };
    }
    if (edit == "duplicate_box") {
      const { slide: n, box: k } = input;
      if (noBox(n, k)) return { refused: noBox(n, k) };
      const b = slides[n - 1].boxes[k - 1],
        style = styleOf(attrOf(b.open, "style"));
      const at = (name) => Number.parseFloat(style.get(name) ?? "0") || 0;
      style.set("left", pct(Math.min(at("left") + 3, 96)));
      style.set("top", pct(Math.min(at("top") + 5, 92)));
      const quoted = ` style="${escAttr(styleText(style))}"`,
        had = /\sstyle\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i;
      const open = had.test(b.open) ? b.open.replace(had, () => quoted) : b.open.replace(/\s*\/?>$/, (end) => quoted + end.trimStart());
      return [{ op: "insert", html: open + html.slice(b.from + b.open.length, b.to), into: slideSel(n) }];
    }
    if (edit == "delete_box") {
      const { slide: n, box: k } = input;
      if (noBox(n, k)) return { refused: noBox(n, k) };
      return [{ op: "remove", el: boxSel(n, k) }];
    }
    if (edit == "add_image") {
      const { slide: n, file } = input;
      if (noSlide(n)) return { refused: noSlide(n) };
      if (!file || typeof file.src != "string" || !file.src) return { refused: "file.src is the image's address from the page." };
      const ratio = file.width > 0 && file.height > 0 ? file.width / file.height : 1.5;
      // By default: a third of the slide wide, or as wide as leaves it 60% of the slide's height, in the middle.
      const w = place("w", 2, 100) ?? r1(Math.max(2, Math.min(34, (60 * ratio * 9) / 16))),
        x = place("x", 4 - w, 96) ?? (100 - w) / 2,
        y = place("y", -50, 96) ?? clamp(50 - ((w / ratio) * 16) / 9 / 2, 4, 80);
      if ([w, x, y].some(Number.isNaN)) return { refused: "x, y and w are numbers: percent of the slide." };
      const size = file.width > 0 && file.height > 0 ? ` width="${Math.round(file.width)}" height="${Math.round(file.height)}"` : "";
      const img = `<img class="box" src="${escAttr(file.src)}"${size} alt="${escAttr(String(file.name ?? "").replace(/\.[^.]+$/, ""))}" style="left: ${pct(x)}; top: ${pct(y)}; width: ${pct(w)}">`;
      return [{ op: "insert", html: img, into: slideSel(n) }];
    }
    return { refused: `The deck has no edit "${edit}".` };
  },
};
