// Where a link on a document's page goes (shared/browser/link-target.ts): each link form, from the page about.html of
// /ada/site, framed on its pages origin under its token.
import { expect, test } from "bun:test";
import { followMod } from "../../../shared/browser/app-keys";
import type { Place } from "../../../contracts/page/reader";
import { editClick, linkTarget, type EditClick, type LinkTarget } from "../../../shared/browser/link-target";

const FRAME = "https://abcd1234-ada.erga-pages.dev",
  PREFIX = "/ada/site/",
  SHELL = "https://erga.dev";
const place = (address: string | null = `${SHELL}/ada/site`): Place => ({
  origin: FRAME,
  prefix: PREFIX,
  page: "about.html",
  shell: SHELL,
  address,
});
const kind = (href: string, p = place()) => {
  const t = linkTarget(new URL(href, `${FRAME}${PREFIX}about.html`), p);
  return t.kind == "page" ? `page ${t.path} ${t.frame} ${t.public}` : t.kind == "erga" || t.kind == "out" ? `${t.kind} ${t.url}` : t.kind;
};

test("each link form gives its kind, and where it goes", () => {
  expect([
    kind("blog/post.html"),
    kind("./"),
    kind("#end"),
    kind("about"),
    kind("/ada/site/about"),
    kind("/ada/site/blog/?x=1#top"),
    kind("/ada/site"),
    kind(`${SHELL}/ada/site/about`),
    kind(`${SHELL}/ada/site/style.css`),
    kind("style.css"),
    kind("/ada/notes"),
    kind("/documents"),
    kind(`${SHELL}/documents`),
    kind("/ada/sitex"),
    kind("/d/abcd1234/about"),
    kind("https://example.com/a?b#c"),
    kind("mailto:ada@example.com"),
  ]).toEqual([
    `page blog/post.html ${FRAME}${PREFIX}blog/post.html ${SHELL}/ada/site/blog/post`,
    `page  ${FRAME}${PREFIX} ${SHELL}/ada/site`,
    `page about.html ${FRAME}${PREFIX}about.html#end ${SHELL}/ada/site/about#end`,
    `page about ${FRAME}${PREFIX}about ${SHELL}/ada/site/about`,
    `page about ${FRAME}${PREFIX}about ${SHELL}/ada/site/about`,
    `page blog/ ${FRAME}${PREFIX}blog/?x=1#top ${SHELL}/ada/site/blog?x=1#top`,
    `page  ${FRAME}${PREFIX} ${SHELL}/ada/site`,
    `page about ${FRAME}${PREFIX}about ${SHELL}/ada/site/about`,
    `erga ${SHELL}/ada/site/style.css`,
    "file",
    `erga ${SHELL}/ada/notes`,
    `erga ${SHELL}/documents`,
    `erga ${SHELL}/documents`,
    `erga ${SHELL}/ada/sitex`,
    `erga ${SHELL}/d/abcd1234/about`,
    "out https://example.com/a?b#c",
    "none",
  ]);
});

test("before the viewer says the document's address, a link under the document's prefix is still a page (with no public address), while a shell URL is an erga link", () => {
  const p = place(null);
  expect([kind(`${SHELL}/ada/site/about`, p), kind("blog/", p)]).toEqual([
    `erga ${SHELL}/ada/site/about`,
    `page blog/ ${FRAME}${PREFIX}blog/ null`,
  ]);
});

test("a page's public address leaves out the frame's own parameters (?erga-edit, ?erga-y=)", () => {
  const t = linkTarget(new URL("#rich", `${FRAME}${PREFIX}about.html?erga-edit&erga-y=40&x=1`), place());
  expect(t.kind == "page" && t.public).toBe(`${SHELL}/ada/site/about?x=1#rich`);
});

test("followMod matches Cmd on Mac and Ctrl on non-Mac, ignoring Alt and wrong-platform modifiers", () => {
  const m = (metaKey: boolean, ctrlKey: boolean, altKey = false) => ({ metaKey, ctrlKey, altKey });
  expect(followMod(m(true, false), true)).toBe(true);
  expect(followMod(m(false, true), true)).toBe(false);
  expect(followMod(m(true, false, true), true)).toBe(false);
  expect(followMod(m(false, true), false)).toBe(true);
  expect(followMod(m(true, false), false)).toBe(false);
  expect(followMod(m(false, true, true), false)).toBe(false);
});

test("editing, a ⌘-click follows a link in this tab; with Shift, the middle button, or to another site: a new tab", () => {
  const page: LinkTarget = { kind: "page", path: "blog/", frame: `${FRAME}${PREFIX}blog/`, public: `${SHELL}/ada/site/blog` },
    erga: LinkTarget = { kind: "erga", url: `${SHELL}/bob/notes` },
    out: LinkTarget = { kind: "out", url: "https://example.com/" };
  const click = (to: LinkTarget, c: Partial<EditClick> = {}) =>
    editClick(to, { mod: false, shift: false, aux: false, text: true, target: "", own: false, mailto: false, ...c });
  // In the text: a click and a Shift-click are the editor's, also on target="_blank".
  for (const to of [page, erga, out]) {
    expect(click(to)).toBeNull();
    expect(click(to, { shift: true })).toBeNull();
    expect(click(to, { target: "_blank" })).toBeNull();
    expect(click(to, { mod: true, shift: true })).toBe("tab");
    expect(click(to, { aux: true })).toBe("tab");
  }
  expect(click(page, { mod: true })).toBe("page");
  expect(click(page, { mod: true, own: true })).toBe("page");
  expect(click(page, { mod: true, target: "_blank" })).toBe("page");
  expect(click(erga, { mod: true })).toBe("here");
  expect(click(out, { mod: true })).toBe("tab");
  expect(click({ kind: "file" }, { mod: true })).toBe("file");
  expect(click({ kind: "none" }, { mod: true, mailto: true })).toBe("file");
  expect(click({ kind: "none" }, { mod: true })).toBe("stay");
  // Out of the text (a menu of the page): a click follows as before, and a ⌘-click as in the text.
  const menu = (to: LinkTarget, c: Partial<EditClick> = {}) => click(to, { text: false, ...c });
  expect(menu(page)).toBe("page");
  expect(menu(page, { own: true })).toBeNull();
  expect(menu(page, { shift: true })).toBe("tab");
  expect(menu(page, { mod: true })).toBe("page");
  expect(menu(erga)).toBe("tab");
  expect(menu(erga, { target: "_self" })).toBe("here");
  expect(menu(erga, { target: "other" })).toBeNull();
  expect(menu(erga, { mod: true })).toBe("here");
  expect(menu(out, { target: "_self" })).toBe("tab");
  expect(menu({ kind: "file" }, { mod: true })).toBeNull();
});
