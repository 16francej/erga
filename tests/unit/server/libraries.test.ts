// Erga's libraries (shared/assets.ts, LIBRARIES): each at one address, its newest build: room sync (/erga/room.js),
// the text editor (/erga/text.js) and a presentation's steps (/erga/steps.js).
import { expect, test } from "bun:test";
import { libraryOf } from "../../../server/pages/index.ts";
import { localLibraries } from "../../../shared/page-html.ts";
import { readerPage } from "../../../server/pages/reader.ts";

test("a library's address names one of Erga's libraries", () => {
  expect(libraryOf("/erga/room.js")).toBe("room.js");
  expect(libraryOf("/erga/text.js")).toBe("text.js");
  expect(libraryOf("/erga/steps.js")).toBe("steps.js");
  // (The addresses from before the split name nothing.)
  expect(libraryOf("/erga/text/editor.js")).toBeNull();
  expect(libraryOf("/erga/steps/editor.js")).toBeNull();
  expect(libraryOf("/erga/typeset/text.js")).toBeNull();
  expect(libraryOf("/erga/constructor")).toBeNull();
  expect(libraryOf("/room.js")).toBeNull();
});

test("a published site on a custom domain names Erga's libraries at the app's origin, and only them", () => {
  const html = `<script type="module" src="/erga/steps.js"></script><script type=module src=/erga/text.js></script><script src="/erga/controls.js"></script><script src="/erga/steps.json"></script><p>/erga/steps.js</p>`;
  expect(localLibraries(html, "https://erga.example")).toBe(
    `<script type="module" src="https://erga.example/erga/steps.js"></script><script type=module src=https://erga.example/erga/text.js></script><script src="/erga/controls.js"></script><script src="/erga/steps.json"></script><p>/erga/steps.js</p>`
  );
  expect(localLibraries(html, "")).toBe(html);
});

test("a page names Erga's libraries by their path alone, and loads them from its own origin; its scripts and its text stay as written", () => {
  const html = `<html><head><script type="module" src="/erga/steps.js"></script><script src="/app.js"></script><script src="https://other.example/erga/steps.js"></script></head><body><p>/erga/text/editor.js</p></body></html>`;
  for (const shell of ["https://erga.example", "https://staging.erga.example", "http://localhost:4712"]) {
    const page = readerPage(html, { shell, prefix: "/ada/notes/", address: `${shell}/ada/notes`, src: "", editor: false, worker: true });
    expect(page).toContain(`<script type="module" src="/erga/steps.js"></script>`);
    // Another server's library is that page's own choice: no address of any server is special.
    expect(page).toContain(`<script src="/app.js"></script><script src="https://other.example/erga/steps.js"></script>`);
    expect(page).toContain(`<p>/erga/text/editor.js</p>`);
  }
});
