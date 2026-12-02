/// <reference path="../../../client/inline/globals.d.ts" />
// The page that loads again, in a second frame under the one that shows (client/common/frame-swap.ts and
// client/inline/viewer-frames.ts).
import { expect, test } from "bun:test";
import { initial, step, type Swap, type SwapEvent } from "../../../client/common/frame-swap";
import viewerFrames from "../../../client/inline/viewer-frames";

const run = (s: Swap, ...events: SwapEvent[]) => {
  const effects: string[] = [];
  for (const e of events) {
    const next = step(s, e);
    s = next.state;
    effects.push(...next.effects);
  }
  return { state: s, effects };
};

const reload: SwapEvent = { type: "reload", deep: false };

test("a page loads again in a new frame, which shows when its page has the view, or when its wait ends", () => {
  expect(run(initial, reload)).toEqual({ state: { at: "loading", n: 1 }, effects: ["mount"] });
  // The wait begins when the page is up.
  expect(run(initial, reload, { type: "up", n: 1 })).toEqual({ state: { at: "placing", n: 1 }, effects: ["mount", "wait"] });
  expect(run(initial, reload, { type: "up", n: 1 }, { type: "placed", n: 1 })).toEqual({
    state: { at: "one", n: 1 },
    effects: ["mount", "wait", "show"],
  });
  expect(run(initial, reload, { type: "up", n: 1 }, { type: "timeout", n: 1 }).effects).toEqual(["mount", "wait", "show"]);
  // Shown one time: the wait's end after the page was placed does nothing. Up one time: its hello, then its frame's load.
  expect(
    run(initial, reload, { type: "up", n: 1 }, { type: "up", n: 1 }, { type: "placed", n: 1 }, { type: "timeout", n: 1 }).effects
  ).toEqual(["mount", "wait", "show"]);
});

test("a page that takes longer to load than the wait: the old frame, with the editor and its keys, stays until the page is up", () => {
  const slow = run(initial, reload, { type: "timeout", n: 1 });
  expect(slow).toEqual({ state: { at: "loading", n: 1 }, effects: ["mount"] });
  expect(run(slow.state, { type: "up", n: 1 }, { type: "timeout", n: 1 })).toEqual({
    state: { at: "one", n: 1 },
    effects: ["wait", "show"],
  });
});

test("a second change while the new frame loads: that frame loads the newer page, and only the newer page shows", () => {
  const twice = run(initial, reload, { type: "up", n: 1 }, reload);
  expect(twice).toEqual({ state: { at: "loading", n: 2 }, effects: ["mount", "wait", "replace"] });
  // The first load's page, or its wait's end: not shown.
  expect(run(twice.state, { type: "up", n: 1 }, { type: "placed", n: 1 }, { type: "timeout", n: 1 })).toEqual({
    state: twice.state,
    effects: [],
  });
  expect(run(twice.state, { type: "up", n: 2 }, { type: "placed", n: 2 })).toEqual({
    state: { at: "one", n: 2 },
    effects: ["wait", "show"],
  });
});

test("a frame with entries of its own in the tab's history loads the page in place: no second frame", () => {
  expect(run(initial, { type: "reload", deep: true })).toEqual({ state: { at: "one", n: 1 }, effects: ["replace"] });
  expect(run(initial, { type: "reload", deep: true }, { type: "placed", n: 1 }).effects).toEqual(["replace"]);
});

interface FakeFrame {
  id: string;
  src: string;
  style: Record<string, string>;
  offsetLeft: number;
  offsetTop: number;
  offsetWidth: number;
  offsetHeight: number;
  sameOrigin: boolean;
  posted: { msg: unknown; origin: string }[];
  removed: boolean;
  focused: boolean;
  contentWindow: {
    readonly location: { readonly href: string };
    postMessage(msg: unknown, origin: string): void;
  };
  removeAttribute(name: string): void;
  addEventListener(): void;
  before(next: FakeFrame): void;
  remove(): void;
  focus(): void;
  blur(): void;
  cloneNode(): FakeFrame;
}

function withViewerFrames(
  pages: string,
  body: (env: { frames: FakeFrame[]; emit: (from: FakeFrame, data: unknown, origin?: string) => void }) => void
) {
  const frames: FakeFrame[] = [];
  const makeFrame = (id: string): FakeFrame => {
    const f: FakeFrame = {
      id,
      src: "",
      style: { cssText: "", opacity: "" },
      offsetLeft: 0,
      offsetTop: 0,
      offsetWidth: 800,
      offsetHeight: 600,
      sameOrigin: false,
      posted: [],
      removed: false,
      focused: false,
      contentWindow: {
        get location() {
          return {
            get href() {
              if (!f.sameOrigin) throw new Error("cross-origin");
              return "https://erga.example.com/_edge/vouch";
            },
          };
        },
        postMessage(msg: unknown, origin: string) {
          f.posted.push({ msg, origin });
        },
      },
      removeAttribute(name: string) {
        if (name == "id") f.id = "";
      },
      addEventListener() {},
      before(next: FakeFrame) {
        frames.unshift(next);
      },
      remove() {
        f.removed = true;
        const i = frames.indexOf(f);
        if (i >= 0) frames.splice(i, 1);
      },
      focus() {
        f.focused = true;
      },
      blur() {},
      cloneNode() {
        return makeFrame(f.id);
      },
    };
    return f;
  };
  frames.push(makeFrame("frame"));

  const listeners = new Map<string, ((e: unknown) => void)[]>();
  const timers: ReturnType<typeof setTimeout>[] = [];
  const g = globalThis as Record<string, unknown>;
  const keys = ["window", "document", "location", "getComputedStyle", "addEventListener", "setTimeout"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, g[k]]));
  const realSetTimeout = globalThis.setTimeout;
  const win: Record<string, unknown> = {};
  const metas: Record<string, string> = { "erga-pages": `${pages}/t/tok/`, "erga-page": "index.html" };

  g.window = win;
  g.document = {
    activeElement: null,
    getElementById: (id: string) => frames.find((f) => f.id == id) ?? null,
    querySelector: (sel: string) => {
      const m = /meta\[name="([^"]+)"\]/.exec(sel);
      return m ? { content: metas[m[1]] ?? "" } : null;
    },
  };
  g.location = { hash: "", search: "?edit" };
  g.getComputedStyle = () => ({ transform: "none", transformOrigin: "0 0", clipPath: "none", zIndex: "auto", visibility: "visible" });
  g.addEventListener = (type: string, fn: (e: unknown) => void) => {
    const list = listeners.get(type) ?? [];
    list.push(fn);
    listeners.set(type, list);
  };
  g.setTimeout = ((fn: () => void, ms?: number) => {
    const id = realSetTimeout(fn, ms);
    timers.push(id);
    return id;
  }) as typeof setTimeout;

  try {
    viewerFrames(pages);
    body({
      frames,
      emit: (from, data, origin = pages) => {
        for (const fn of listeners.get("message") ?? []) fn({ source: from.contentWindow, origin, data });
      },
    });
  } finally {
    for (const id of timers) clearTimeout(id);
    for (const k of keys) g[k] = saved[k];
  }
}

test("viewerFrames blocks postMessage until a frame speaks from pages, and sends erga-leave to old after erga-nav then erga-hello", () => {
  const PAGES = "https://doc1-ada.pages.example.net";
  withViewerFrames(PAGES, ({ frames, emit }) => {
    const old = frames[0];
    // Before old has spoken from pages (e.g. still on about:blank or another origin's login page): never postMessage.
    window.ergaFrames.send({ type: "erga-mode", mode: "edit" });
    expect(old.posted).toEqual([]);

    // Old speaks from pages: send works when cross-origin, and stays quiet if same-origin.
    emit(old, { type: "erga-nav", path: "" });
    emit(old, { type: "erga-hello", deep: false });
    window.ergaFrames.send({ type: "erga-mode", mode: "edit" });
    expect(old.posted).toEqual([{ msg: { type: "erga-mode", mode: "edit" }, origin: PAGES }]);

    old.sameOrigin = true;
    window.ergaFrames.send({ type: "erga-mode", mode: "view" });
    expect(old.posted).toHaveLength(1);
    old.sameOrigin = false;

    // Reload mounts a new #frame under old. Before the new frame speaks, send stays quiet.
    window.ergaFrames.reload("?erga-edit");
    const next = frames[0];
    expect(next).not.toBe(old);
    expect(next.id).toBe("frame");
    expect(old.id).toBe("");
    window.ergaFrames.send({ type: "erga-mode", mode: "edit" });
    expect(next.posted).toEqual([]);

    // Reader sends erga-nav before erga-hello: old must still get erga-leave so held keys flush to the new page.
    emit(next, { type: "erga-nav", path: "" });
    emit(next, { type: "erga-hello", deep: false });
    expect(old.posted.at(-1)).toEqual({ msg: { type: "erga-leave" }, origin: PAGES });
    window.ergaFrames.send({ type: "erga-mode", mode: "edit" });
    expect(next.posted).toEqual([{ msg: { type: "erga-mode", mode: "edit" }, origin: PAGES }]);

    // Once placed, old is removed and the new frame is shown.
    const keep = new URL(next.src).searchParams.get("erga-keep");
    emit(next, { type: "erga-placed", keep });
    expect(old.removed).toBe(true);
    expect(next.style.opacity).toBe("");
  });
});

test("viewerFrames skips erga-leave on reload when the old frame never spoke from pages", () => {
  const PAGES = "https://doc1-ada.pages.example.net";
  withViewerFrames(PAGES, ({ frames, emit }) => {
    const old = frames[0];
    window.ergaFrames.reload("?erga-edit");
    const next = frames[0];
    emit(next, { type: "erga-nav", path: "" });
    emit(next, { type: "erga-hello", deep: false });
    expect(old.posted).toEqual([]);
  });
});
