// The Slides template's own edits (templates/slides/api.js): each answers operations that Erga's planner makes into
// one change to the deck's source (contracts/page/ops.ts), or refuses, saying why. Run on the template's own page. And
// the deck editor's rules for a box under a hand (templates/shared/deck/hands.js).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { describePageApi } from "../../../document/api/page-api";
import { applyChanges, changesOf } from "../../../contracts/page/ops";
// @ts-expect-error: the deck editor's module is plain JavaScript, as every Erga gives it out.
import { freeSpot, isOver, moveBox, panTo, resizeBox, slidePlace, snapLines } from "../../../templates/shared/deck/hands.js";
// @ts-expect-error: the template's module is plain JavaScript, as a document has it.
import api from "../../../templates/slides/api.js";
import { testSandbox } from "../../helpers/sandbox";

const DIR = join(import.meta.dir, "../../../templates/slides");
const starter = readFileSync(join(DIR, "index.html"), "utf8");

/** One edit on `html`: the new source, or "REFUSED: why". */
function edit(html: string, name: string, input: unknown): string {
  const plan = changesOf(html, name, api.apply(html, name, input));
  return "refused" in plan ? `REFUSED: ${plan.refused}` : applyChanges(html, plan.changes);
}
/** Several edits, one after another. */
const edits = (html: string, list: [string, unknown][]) => list.reduce((h, [name, input]) => edit(h, name, input), html);
const slides = (html: string) => html.slice(html.indexOf("<body>")).match(/<section class="slide">[\s\S]*?<\/section>/g) ?? [];
const boxes = (slide = "") => slide.match(/<(div|img) class="box[^>]*>/g) ?? [];

describe("the Slides template's edits", () => {
  test("the starter is one slide with a title and a subtitle to type", () => {
    const s = slides(starter);
    expect(s.length).toBe(1);
    expect(boxes(s[0])).toEqual([
      `<div class="box title" data-hint="Title" style="left: 6%; top: 32%; width: 88%; text-align: center">`,
      `<div class="box body" data-hint="Subtitle" style="left: 6%; top: 52%; width: 88%; text-align: center">`,
    ]);
    expect((s[0] ?? "").replace(/<[^>]+>/g, "").trim()).toBe("");
  });

  test("the sandbox describes the edits, each with a schema", async () => {
    const d = await describePageApi(testSandbox, readFileSync(join(DIR, "api.js"), "utf8"));
    expect(d.name).toBe("slides");
    expect(d.edits.map((e) => e.name)).toEqual([
      "add_slide",
      "duplicate_slide",
      "delete_slide",
      "move_slide",
      "add_box",
      "set_box",
      "duplicate_box",
      "delete_box",
      "add_image",
    ]);
  });

  test("slides: add, duplicate, move, delete", () => {
    let html = edit(starter, "add_slide", { after: 1, title: "Plan <1>", text: "Fri\nSat" });
    expect(slides(html).length).toBe(2);
    expect(slides(html)[1]).toContain(
      `<div class="box heading" data-hint="Title" style="left: 6%; top: 10%; width: 88%"><h2>Plan &lt;1&gt;</h2></div>`
    );
    expect(slides(html)[1]).toContain(`<p>Fri</p><p>Sat</p>`);
    html = edit(html, "add_slide", { after: 0, layout: "blank" });
    expect(boxes(slides(html)[0])).toEqual([]);
    html = edit(html, "duplicate_slide", { slide: 3 });
    expect(slides(html).length).toBe(4);
    expect(slides(html)[3]).toBe(slides(html)[2]);
    html = edit(html, "move_slide", { slide: 1, to: 4 });
    expect(boxes(slides(html)[3])).toEqual([]);
    html = edit(html, "move_slide", { slide: 4, to: 2 });
    expect(boxes(slides(html)[1])).toEqual([]);
    html = edits(html, [
      ["delete_slide", { slide: 2 }],
      ["delete_slide", { slide: 3 }],
      ["delete_slide", { slide: 2 }],
    ]);
    expect(slides(html)).toEqual(slides(starter));
    expect(edit(html, "delete_slide", { slide: 1 })).toBe("REFUSED: A deck keeps at least one slide.");
    expect(edit(html, "move_slide", { slide: 1, to: 2 })).toMatch(/^REFUSED: There's no slide 2/);
  });

  test("boxes: add, place, style, duplicate, delete", () => {
    let html = edit(starter, "add_box", { slide: 1, text: "Notes & more", x: 10, y: 70, w: 30 });
    expect(boxes(slides(html)[0])[2]).toBe(`<div class="box body" style="left: 10%; top: 70%; width: 30%">`);
    expect(html).toContain("<p>Notes &amp; more</p>");
    html = edit(html, "set_box", { slide: 1, box: 1, x: 12.34, y: 10, w: 50, role: "heading", align: "left" });
    expect(boxes(slides(html)[0])[0]).toBe(
      `<div class="box heading" data-hint="Title" style="left: 12.3%; top: 10%; width: 50%; text-align: left">`
    );
    // Only what changes, and the rest of the style stays.
    html = edit(html, "set_box", { slide: 1, box: 2, align: "right" });
    expect(boxes(slides(html)[0])[1]).toContain(`style="left: 6%; top: 52%; width: 88%; text-align: right"`);
    expect(edit(html, "set_box", { slide: 1, box: 2, align: "right" })).toMatch(/^REFUSED: Box 2 of slide 1 is like that already/);
    html = edit(html, "duplicate_box", { slide: 1, box: 3 });
    expect(boxes(slides(html)[0])[3]).toBe(`<div class="box body" style="left: 13%; top: 75%; width: 30%">`);
    html = edits(html, [
      ["delete_box", { slide: 1, box: 4 }],
      ["delete_box", { slide: 1, box: 3 }],
    ]);
    expect(boxes(slides(html)[0]).length).toBe(2);
    expect(edit(html, "delete_box", { slide: 1, box: 3 })).toMatch(/^REFUSED: There's no box 3 on slide 1/);
    expect(edit(html, "set_box", { slide: 1, box: 1, x: "left" })).toMatch(/^REFUSED: x, y and w are numbers/);
    expect(edit(html, "nothing", {})).toBe(`REFUSED: The deck has no edit "nothing".`);
  });

  test("a title's first line is an h1 and a heading's an h2: the deck is named after its first title", () => {
    const html = edits(starter, [
      ["add_slide", { after: 1, layout: "title", title: "Trip", text: "Three days" }],
      ["add_box", { slide: 2, role: "heading", text: "Plan\nFri" }],
    ]);
    expect(slides(html)[1]).toContain(`text-align: center"><h1>Trip</h1></div>`);
    expect(slides(html)[1]).toContain(`<p>Three days</p>`);
    expect(slides(html)[1]).toContain(`<div class="box heading" style="left: 35%; top: 44%; width: 30%"><h2>Plan</h2><p>Fri</p></div>`);
    // A change of the text style changes the first line's element with it, and keeps its words.
    const title = edit(html, "set_box", { slide: 2, box: 3, role: "title" });
    expect(slides(title)[1]).toContain(`<div class="box title" style="left: 35%; top: 44%; width: 30%"><h1>Plan</h1><p>Fri</p></div>`);
    const body = edit(title, "set_box", { slide: 2, box: 1, role: "body" });
    expect(slides(body)[1]).toContain(
      `<div class="box body" data-hint="Title" style="left: 6%; top: 32%; width: 88%; text-align: center"><p>Trip</p></div>`
    );
    // (A list stays a list.)
    const list = html.replace("<p>Three days</p>", "<ul><li>Three days</li></ul>");
    expect(slides(edit(list, "set_box", { slide: 2, box: 2, role: "heading" }))[1]).toContain(
      `<div class="box heading" data-hint="Subtitle"`
    );
    expect(slides(edit(list, "set_box", { slide: 2, box: 2, role: "heading" }))[1]).toContain(`<ul><li>Three days</li></ul>`);
  });

  test("a box with no place given never covers one that is there; a place far off the slide comes back to its edge", () => {
    let html = edits(starter, [
      ["add_box", { slide: 1, text: "a" }],
      ["add_box", { slide: 1, text: "b" }],
      ["add_box", { slide: 1, text: "c" }],
    ]);
    expect(boxes(slides(html)[0]).slice(2)).toEqual([
      `<div class="box body" style="left: 35%; top: 44%; width: 30%">`,
      `<div class="box body" style="left: 37.5%; top: 48.5%; width: 30%">`,
      `<div class="box body" style="left: 40%; top: 53%; width: 30%">`,
    ]);
    html = edit(html, "set_box", { slide: 1, box: 3, x: -500, y: 9999 });
    expect(boxes(slides(html)[0])[2]).toBe(`<div class="box body" style="left: -26%; top: 96%; width: 30%">`);
    html = edit(html, "set_box", { slide: 1, box: 3, x: 500, y: -9999, w: 50 });
    expect(boxes(slides(html)[0])[2]).toBe(`<div class="box body" style="left: 96%; top: -50%; width: 50%">`);
    expect(edit(starter, "add_box", { slide: 1, x: -500, y: 500 })).toContain(`style="left: -26%; top: 96%; width: 30%"`);
  });

  test("an image is a box, and is found again with text boxes around it", () => {
    let html = edit(starter, "add_image", {
      slide: 1,
      file: { src: "images/a b.png", name: "A b.png", width: 800, height: 400 },
      x: 20,
      y: 60,
    });
    expect(boxes(slides(html)[0])[2]).toBe(
      `<img class="box" src="images/a b.png" width="800" height="400" alt="A b" style="left: 20%; top: 60%; width: 34%">`
    );
    html = edit(html, "add_box", { slide: 1, text: "After" });
    html = edit(html, "set_box", { slide: 1, box: 3, w: 20 });
    expect(boxes(slides(html)[0])[2]).toContain(`style="left: 20%; top: 60%; width: 20%"`);
    html = edit(html, "delete_box", { slide: 1, box: 3 });
    expect(boxes(slides(html)[0]).map((b) => b.slice(0, 4))).toEqual(["<div", "<div", "<div"]);
  });

  test("comments and what is outside the slides don't count", () => {
    const html = starter
      .replace("</section>", `  <!-- <div class="box"></div> -->\n</section>`)
      .replace("<body>", `<body>\n<!-- <section class="slide"></section> -->`);
    const next = edit(html, "add_box", { slide: 1, text: "x" });
    expect(boxes(slides(next)[1]).length).toBe(4);
    expect(edit(next, "delete_box", { slide: 1, box: 4 })).toMatch(/^REFUSED: There's no box 4/);
    expect(edit(html, "delete_slide", { slide: 2 })).toMatch(/^REFUSED: There's no slide 2/);
  });
  test("the <body> tag is found past the words <body> in a comment or a style", () => {
    const html = starter.replace("<style>", "<!-- the slides are in <body> -->\n<style>\n  /* each slide is a section in <body> */");
    expect(slides(edit(html, "add_slide", { after: 1 })).length).toBe(2);
  });

  test("a box lines up left by its own style, whatever the page's rules say", () => {
    const html = edit(starter, "set_box", { slide: 1, box: 1, align: "left" });
    expect(boxes(slides(html)[0])[0]).toContain("text-align: left");
    expect(edit(html, "set_box", { slide: 1, box: 1, align: "left" })).toMatch(/^REFUSED: Box 1 of slide 1 is like that already/);
  });

  test("a tall image keeps the width it is given, and a narrow default", () => {
    const tall = { src: "images/t.png", name: "t.png", width: 100, height: 1200 };
    expect(edit(starter, "add_image", { slide: 1, file: tall, w: 2.8 })).toContain("width: 2.8%");
    expect(edit(starter, "add_image", { slide: 1, file: tall })).toContain("width: 2.8%");
    expect(edit(starter, "add_image", { slide: 1, file: { ...tall, width: 10, height: 12000 } })).toContain("width: 2%");
  });
});

describe("a box of a slide under a hand", () => {
  const MARGIN = { x: 6, y: 10 };
  const other = { x: 60, y: 50, w: 20, h: 10 };
  const lines = snapLines(MARGIN, [other]);
  const box = { x: 10, y: 20, w: 30, h: 10 };

  test("a move falls into line with the margins, the slide's middle and the other boxes; a held key lets it go free", () => {
    // Its left edge to the left margin, its top to the top margin.
    expect(moveBox(box, -3.5, -9.2, lines, 16 / 9)).toEqual({ x: 6, y: 10, guides: { v: 6, h: 10 } });
    // Its middle to the slide's middle; its top to the other box's top.
    expect(moveBox(box, 24.6, 29, lines, 16 / 9)).toEqual({ x: 35, y: 50, guides: { v: 50, h: 50 } });
    // Its right edge to the other box's left edge.
    expect(moveBox(box, 19.5, 5, lines, 16 / 9)).toEqual({ x: 30, y: 25, guides: { v: 60, h: null } });
    expect(moveBox(box, -3.5, -9.2, lines, 16 / 9, true)).toEqual({ x: 6.5, y: 10.8, guides: { v: null, h: null } });
    // Too far from each line: where the hand put it.
    expect(moveBox(box, 3, 4, lines, 16 / 9)).toEqual({ x: 13, y: 24, guides: { v: null, h: null } });
  });

  test("a box never leaves the slide whole: a strip of it stays in reach", () => {
    expect(moveBox(box, -500, -500, lines, 16 / 9)).toMatchObject({ x: -26, y: -6 });
    expect(moveBox(box, 500, 500, lines, 16 / 9)).toMatchObject({ x: 96, y: 96 });
  });

  test("a width from one side: the other side stays; it goes to a line, to the narrowest, and to the slide's width", () => {
    expect(resizeBox(box, "e", 19.4, lines)).toEqual({ x: 10, w: 50, guides: { v: 60, h: null } });
    expect(resizeBox(box, "e", 54.5, lines)).toEqual({ x: 10, w: 84, guides: { v: 94, h: null } });
    expect(resizeBox(box, "e", -100, lines)).toEqual({ x: 10, w: 8, guides: { v: null, h: null } });
    expect(resizeBox(box, "e", 500, lines)).toEqual({ x: 10, w: 100, guides: { v: null, h: null } });
    expect(resizeBox(box, "w", -4.4, lines)).toEqual({ x: 6, w: 34, guides: { v: 6, h: null } });
    expect(resizeBox(box, "w", 100, lines)).toEqual({ x: 32, w: 8, guides: { v: null, h: null } });
    expect(resizeBox(box, "w", -500, lines)).toEqual({ x: -60, w: 100, guides: { v: null, h: null } });
    // A picture that is narrower than the narrowest already may stay so.
    expect(resizeBox({ ...box, w: 3 }, "e", -10, lines)).toMatchObject({ w: 3 });
    expect(resizeBox(box, "e", 19.4, lines, true)).toEqual({ x: 10, w: 49.4, guides: { v: null, h: null } });
  });

  test("a new box goes in the middle at the first free height, else a little lower and to the right; a box over the edge says so", () => {
    expect(freeSpot(30, [])).toEqual({ x: 35, y: 44 });
    expect(
      freeSpot(30, [
        { x: 6, y: 32, w: 88, h: 14 },
        { x: 6, y: 52, w: 88, h: 12 },
      ])
    ).toEqual({ x: 35, y: 74 });
    const full = [44, 62, 74, 20, 84].map((y) => ({ x: 35, y, w: 30, h: 8 }));
    expect(freeSpot(30, full)).toEqual({ x: 37.5, y: 48.5 });
    expect([isOver(box), isOver({ ...box, x: 71 }), isOver({ ...box, y: -1 }), isOver({ ...box, x: 70.2 })]).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  test("a phone's zoomed slide follows the caret: as far as it needs while a person types, to the middle after a tap", () => {
    const geo = { w: 390, h: 219 };
    const zoom = { s: 1.5, x: -20, y: 0 };
    // The caret is in sight: nothing moves.
    panTo(zoom, geo, { x: 150, top: 40, bottom: 60 });
    expect(zoom).toEqual({ s: 1.5, x: -20, y: 0 });
    // Typed past the right edge: just far enough to show it.
    panTo(zoom, geo, { x: 262, top: 40, bottom: 60 });
    expect(zoom.x).toBeCloseTo(-31);
    // A tap in the outer quarter: the caret goes to the middle of the width, and the slide still covers its window.
    panTo(zoom, geo, { x: 255, top: 40, bottom: 60 }, true);
    expect(zoom.x).toBeCloseTo(-187.5);
    panTo(zoom, geo, { x: 389, top: 40, bottom: 160 }, true);
    expect([Math.round(zoom.x), Math.round(zoom.y)]).toEqual([-195, -31]);
  });

  test("the slide's place in the window: beside the list of slides on a desktop, over a row of tools on a phone", () => {
    expect(slidePlace(1280, 800, 58)).toEqual({ phone: false, x: 160, y: 89.875, w: 1092, h: 614.25 });
    expect(slidePlace(390, 844, 8)).toMatchObject({ phone: true, x: 0, y: 8, w: 390 });
    // (A phone on its side: the desktop's layout.)
    expect(slidePlace(667, 375, 8).phone).toBe(false);
  });
});
