// The shared stage's turn (templates/shared/stage.js, cam.r): the camera turns about the middle of the view, so that a
// thing on the surface with rotate: r shows level (the Canvas Slides template's tilted stops). With no turn, the
// stage draws and answers as it did without one.
import { expect, test } from "bun:test";

type Cam = { x: number; y: number; s: number; r?: number };
type Point = { x: number; y: number };
type Stage = {
  cam: Cam;
  view(): { cx: number; cy: number };
  set(c: Cam): void;
  panBy(dx: number, dy: number): void;
  zoomed(x: number, y: number, k: number): Cam;
  fit(r: { x: number; y: number; w: number; h: number }, pad?: number, max?: number): Cam;
  toWorld(p: Point): Point;
  toScreen(p: Point): Point;
};

// The stage reads the window: one of 1000 by 600, with nothing that listens.
Object.assign(globalThis, {
  window: globalThis,
  innerWidth: 1000,
  innerHeight: 600,
  addEventListener() {},
  matchMedia: () => ({ matches: false }),
  document: { documentElement: { classList: { add() {}, remove() {} } } },
});
const { createStage, turn } = (await import("../../../templates/shared/stage.js" as string)) as {
  createStage(layers: { style: { transform: string } }[], o: object): Stage;
  turn(x: number, y: number, deg: number): Point;
};
const layer = { style: { transform: "" } };
const stage = createStage([layer], { address: false, least: 0.02, most: 20 });
const near = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;

test("with no turn, the layers have a translate and a scale only", () => {
  stage.set({ x: 10, y: 20, s: 2 });
  expect(layer.style.transform).toBe("translate(10px, 20px) scale(2)");
  expect(stage.toScreen({ x: 5, y: 5 })).toEqual({ x: 20, y: 30 });
  expect(stage.toWorld({ x: 20, y: 30 })).toEqual({ x: 5, y: 5 });
});

test("a turned camera turns about the middle of the view; the places, a pan and a zoom follow it", () => {
  stage.set({ x: 10, y: 20, s: 2, r: 30 });
  expect(layer.style.transform).toBe("translate(500px, 300px) rotate(-30deg) translate(-500px, -300px) translate(10px, 20px) scale(2)");
  // The point in the middle of the view is the same with the turn and without it.
  expect(near(stage.toWorld({ x: 500, y: 300 }), { x: 245, y: 140 })).toBe(true);
  const p = { x: 123, y: 456 };
  expect(near(stage.toScreen(stage.toWorld(p)), p)).toBe(true);
  // A pan by 40 px to the right moves what shows by 40 px to the right.
  const under = stage.toWorld(p);
  stage.panBy(40, 0);
  expect(near(stage.toScreen(under), { x: 163, y: 456 })).toBe(true);
  // A zoom keeps the point under the pointer there, and the turn.
  const held = stage.toWorld({ x: 700, y: 100 });
  stage.set(stage.zoomed(700, 100, 1.5));
  expect(stage.cam.r).toBe(30);
  expect(stage.cam.s).toBe(3);
  expect(near(stage.toScreen(held), { x: 700, y: 100 })).toBe(true);
});

test("a box with rotate: r shows level under a camera turned by r", () => {
  const box = { x: 1500, y: -260, w: 960, h: 540 },
    r = -7;
  stage.set({ ...stage.fit(box, 0, Infinity), r });
  const corner = (sx: number, sy: number) => {
    const d = turn((sx * box.w) / 2, (sy * box.h) / 2, r);
    return stage.toScreen({ x: box.x + box.w / 2 + d.x, y: box.y + box.h / 2 + d.y });
  };
  const [nw, ne, se] = [corner(-1, -1), corner(1, -1), corner(1, 1)];
  expect(Math.abs(nw.y - ne.y)).toBeLessThan(1e-6);
  expect(Math.abs(ne.x - se.x)).toBeLessThan(1e-6);
  // (It fills the window's width: 1000 px.)
  expect(ne.x - nw.x).toBeCloseTo(1000, 6);
});
