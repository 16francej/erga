// The Canvas Slides template's own edits (templates/canvas-slides/api.js): each answer, made one change to the page's
// source as Erga makes it (contracts/page/ops.ts). The talk's strip, its drags and agents all call these.
import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { applyChanges, planPageOps } from "../../../contracts/page/ops";

type Api = { edits: { name: string }[]; apply(html: string, edit: string, input: unknown): unknown };
const api: Api = (await import("../../../templates/canvas-slides/api.js" as string)).default;
const page = readFileSync(new URL("../../../templates/canvas-slides/index.html", import.meta.url), "utf8");

/** The page after an edit; or the edit's refusal. */
function made(html: string, edit: string, input: unknown): string {
  const answer = api.apply(html, edit, input) as { refused?: string };
  if (!Array.isArray(answer)) return `REFUSED: ${answer.refused}`;
  const plan = planPageOps(html, answer as never);
  if ("error" in plan) throw new Error(plan.error);
  return applyChanges(html, plan.changes);
}
/** The page's stops, in order: each one's title and style. */
const stops = (html: string) =>
  [...html.matchAll(/<section class="stop" style="([^"]*)">\s*<h[12]>([^<]*)</g)].map((m) => `${m[2]} {${m[1]}}`);
const START = [
  "Your big idea {left: 0px; top: 0px; width: 960px}",
  "First point {left: 1500px; top: -260px; width: 960px}",
  "A closer look {left: 2182px; top: 101px; width: 230px}",
  "Where it leads {left: 900px; top: 900px; width: 960px}",
];

test("the starter has four stops, one a zoom-in, and the talk's five edits", () => {
  expect(stops(page)).toEqual(START);
  expect(api.edits.map((e) => e.name)).toEqual(["add_stop", "delete_stop", "move_stop", "place_stop", "add_image"]);
});

test("add_stop: after a stop, in a free place near it, on lines of its own; a title is escaped", () => {
  const after = made(page, "add_stop", { after: 4 });
  expect(stops(after)).toEqual([...START, "New stop {left: 2160px; top: 900px; width: 960px}"]);
  expect(after).toContain(
    `    </section>\n    <section class="stop" style="left: 2160px; top: 900px; width: 960px">\n      <h2>New stop</h2>\n      <p>Type here.</p>\n    </section>\n  </div>`
  );
  // (Beside stop 1, where stop 2 leaves no room on the right: on its left.)
  expect(stops(made(page, "add_stop", { after: 1 }))[1]).toBe("New stop {left: -1260px; top: 0px; width: 960px}");
  const first = made(page, "add_stop", { after: 0, title: 'A <b> & "you"', text: "Line", x: 10.4, y: 20, width: 500 });
  expect(stops(first)[0]).toBe("A &lt;b&gt; &amp; &quot;you&quot; {left: 10px; top: 20px; width: 500px}");
  expect(made(page, "add_stop", { after: 9 })).toBe("REFUSED: after is a stop's number, 1 to 4, or 0 for the start.");
  expect(made(page, "add_stop", { after: 1, x: 5 })).toMatch(/^REFUSED: Give x and y together/);
  expect(made(page, "add_stop", { after: 1, width: 5 })).toBe("REFUSED: width is 40 to 20000 px.");
});

test("delete_stop and move_stop: by the stop's number; a talk keeps one stop; a section in a comment is no stop", () => {
  expect(stops(made(page, "delete_stop", { stop: 2 }))).toEqual([START[0], START[2], START[3]]);
  expect(made(page, "delete_stop", { stop: 0 })).toBe("REFUSED: There's no stop 0: the talk has stops 1 to 4.");
  const one = page.replace(/    <section class="stop" style="left: 1500px[\s\S]*<\/section>\n(?=  <\/div>)/, "");
  expect(stops(one)).toEqual([START[0]]);
  expect(made(one, "delete_stop", { stop: 1 })).toBe("REFUSED: A talk keeps at least one stop.");
  expect(stops(made(page, "move_stop", { stop: 1, to: 3 }))).toEqual([START[1], START[2], START[0], START[3]]);
  expect(stops(made(page, "move_stop", { stop: 4, to: 1 }))).toEqual([START[3], START[0], START[1], START[2]]);
  expect(made(page, "move_stop", { stop: 2, to: 2 })).toBe("REFUSED: Stop 2 is at place 2 already.");
  const commented = page.replace("<svg", '<!-- <section class="stop" style="left: 1px"> -->\n    <svg');
  expect(stops(made(commented, "move_stop", { stop: 1, to: 2 }))).toEqual([START[1], START[0], START[2], START[3]]);
  expect(made(page, "nope", {})).toBe('REFUSED: The talk has no edit "nope".');
});

test("place_stop: its left, top, width and turn; with carry, the zoom-in inside it keeps its place in it", () => {
  expect(stops(made(page, "place_stop", { stop: 2, x: 1600, y: -160 }))).toEqual([
    START[0],
    "First point {left: 1600px; top: -160px; width: 960px}",
    START[2],
    START[3],
  ]);
  expect(stops(made(page, "place_stop", { stop: 2, x: 1600, y: -160, carry: true }))[2]).toBe(
    "A closer look {left: 2282px; top: 201px; width: 230px}"
  );
  expect(stops(made(page, "place_stop", { stop: 2, width: 480, carry: true })).slice(1, 3)).toEqual([
    "First point {left: 1500px; top: -260px; width: 480px}",
    "A closer look {left: 1841px; top: -79px; width: 115px}",
  ]);
  const turned = made(page, "place_stop", { stop: 2, rotate: 90, carry: true });
  expect(stops(turned).slice(1, 3)).toEqual([
    "First point {left: 1500px; top: -260px; width: 960px; rotate: 90deg}",
    "A closer look {left: 1709px; top: 262px; width: 230px; rotate: 90deg}",
  ]);
  // (A turn of 0 takes the rotate out: the style is the starter's again.)
  expect(stops(made(made(page, "place_stop", { stop: 2, rotate: 12.34 }), "place_stop", { stop: 2, rotate: 0 }))).toEqual(START);
  expect(made(page, "place_stop", { stop: 2 })).toBe("REFUSED: Give what changes: x, y, width or rotate.");
  expect(made(page, "place_stop", { stop: 2, x: "a" })).toMatch(/^REFUSED: x, y and width are numbers of px/);
  // The other declarations of a style stay whole: a ";" in a data: address ends nothing.
  const odd = page.replace(
    'style="left: 1500px; top: -260px; width: 960px"',
    "style='background: url(\"data:image/png;base64,AA;BB\") ; LEFT:1500px;top:-260px;width:960px;rotate:5deg;color:red'"
  );
  expect(made(odd, "place_stop", { stop: 2, x: 7 })).toContain(
    `<section class="stop" style="background: url(&quot;data:image/png;base64,AA;BB&quot;); LEFT: 7px; top: -260px; width: 960px; rotate: 5deg; color: red">`
  );
});

test("add_image: in a stop in % of the stop, which it scales with; on the canvas in px", () => {
  const file = { src: "images/a.png", name: 'A "cat"', width: 800, height: 600 };
  expect(made(page, "add_image", { stop: 2, x: 10, y: 20, file })).toContain(
    `      <p>Say it plainly. One idea for each stop.</p>\n      <img src="images/a.png" width="800" height="600" alt="A &quot;cat&quot;" style="position: absolute; left: 10%; top: 20%; width: 25%; height: auto; border-radius: 6px">\n    </section>`
  );
  expect(made(page, "add_image", { stop: 0, x: 100, y: 200, file: { src: "images/a.png" }, index: 2 })).toContain(
    `    <img src="images/a.png" alt="" style="position: absolute; left: 148px; top: 248px; width: 480px; height: auto; border-radius: 6px">\n  </div>`
  );
  expect(made(page, "add_image", { stop: 5, x: 0, y: 0, file })).toBe("REFUSED: stop is a stop's number, 1 to 4, or 0 for the canvas.");
  expect(made(page, "add_image", { stop: 1, x: 0, y: 0 })).toBe("REFUSED: file.src is the image's address from the page.");
});
