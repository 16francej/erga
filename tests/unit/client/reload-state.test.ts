// Pure decisions for editor frame navigation and reload loops (client/shell/reload-state.ts):
// the nav path sync that prevented the sourceDigest mismatch loop, and the reload-loop guard.
import { expect, test } from "bun:test";
import {
  initial,
  MAX_RELOADS,
  pageForNav,
  RELOAD_WINDOW_MS,
  step,
  type ReloadEvent,
  type ReloadState,
} from "../../../client/shell/reload-state.ts";
import { validNavPath } from "../../../contracts/page/messages.ts";

function run(...events: ReloadEvent[]) {
  let s: ReloadState = initial;
  const effects: string[] = [];
  for (const e of events) {
    const n = step(s, e);
    s = n.state;
    effects.push(...n.effects);
  }
  return { state: s, effects };
}

test("erga-nav path validation accepts root and clean .html paths and rejects unsafe ones", () => {
  expect(validNavPath("")).toBe("");
  expect(validNavPath("index.html")).toBe("index.html");
  expect(validNavPath("projects/cleanup-simplify/index.html")).toBe("projects/cleanup-simplify/index.html");
  expect(validNavPath("../secret.html")).toBeNull();
  expect(validNavPath(".hidden/index.html")).toBeNull();
  expect(validNavPath("projects//index.html")).toBeNull();
  expect(validNavPath("script.js")).toBeNull();
  expect(validNavPath(42)).toBeNull();
});

test("pageForNav updates pagePath while editing so erga-mode matches the frame's page, and leaves it alone while viewing", () => {
  // Editing: native frame nav to a subpage updates pagePath from index.html to the subpage.
  expect(pageForNav(true, "index.html", "projects/sub/index.html", "index.html")).toEqual({
    path: "projects/sub/index.html",
    changed: true,
  });
  // Empty navPath means the document's root page (shell.info.path).
  expect(pageForNav(true, "projects/sub/index.html", "", "index.html")).toEqual({
    path: "index.html",
    changed: true,
  });
  // Same page reloading again reports changed: false so the reload-loop counter does not reset.
  expect(pageForNav(true, "projects/sub/index.html", "projects/sub/index.html", "index.html")).toEqual({
    path: "projects/sub/index.html",
    changed: false,
  });
  // Viewing (standby): pagePath stays on the editor's original page.
  expect(pageForNav(false, "index.html", "projects/sub/index.html", "index.html")).toEqual({
    path: "index.html",
    changed: false,
  });
});

test("reload guard allows MAX_RELOADS tries in a burst, then stops and refuses further asks", () => {
  const t0 = 1000;
  const r = run(
    { type: "reload", now: t0 },
    { type: "reload", now: t0 + 800 },
    { type: "reload", now: t0 + 1600 },
    { type: "reload", now: t0 + 2400 }
  );
  expect(MAX_RELOADS).toBe(2);
  expect(r.state).toEqual({ phase: "stopped", tries: 2, lastAt: t0 + 1600 });
  expect(r.effects).toEqual(["reload", "reload", "stop", "refuse"]);
});

test("reload guard resets after a quiet window or an explicit page switch", () => {
  const t0 = 1000;
  // Two reloads, then a quiet gap >= RELOAD_WINDOW_MS: starts a fresh burst instead of tripping.
  const quiet = run(
    { type: "reload", now: t0 },
    { type: "reload", now: t0 + 500 },
    { type: "reload", now: t0 + 500 + RELOAD_WINDOW_MS },
    { type: "reload", now: t0 + 500 + RELOAD_WINDOW_MS + 500 }
  );
  expect(quiet.state.phase).toBe("counting");
  expect(quiet.effects).toEqual(["reload", "reload", "reload", "reload"]);

  // Stopped on one page, then switched to another page: fresh budget.
  const switched = run(
    { type: "reload", now: t0 },
    { type: "reload", now: t0 + 500 },
    { type: "reload", now: t0 + 1000 },
    { type: "reset" },
    { type: "reload", now: t0 + 1500 }
  );
  expect(switched.state).toEqual({ phase: "counting", tries: 1, lastAt: t0 + 1500 });
  expect(switched.effects).toEqual(["reload", "reload", "stop", "reload"]);
});
