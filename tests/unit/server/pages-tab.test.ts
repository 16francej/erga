// A tab at an address of a pages origin (server/documents/pages-origin.ts, tabAddress). A pages origin is for the
// viewer's frame. A link that a page wrote root-relative ("/ada/notes"), or a page's own address under its pass,
// opens there as a tab: the browser's "Open Link in New Tab", a page's window.open, a copied address. Before, the tab
// said "Not found" (erga.dev, 30 November), or showed the page with no viewer. Now it goes to the same address on the
// app's host.

import { afterAll, expect, test } from "bun:test";
import { tabAddress } from "../../../server/documents/pages-origin.ts";
import { PAGE_HEADER } from "../../../shared/offline.ts";
import { useAssets } from "../../../server/pages/index.ts";
import { person, ROOT, server } from "../../helpers/app";

afterAll(() => useAssets(null));

/** A deployed server: its app at `app`, its documents' pages under erga-pages.example, or all on the one host `shared`. */
const deployed = (app: string | null = "erga.example", shared: string | null = null) =>
  ({ pagesDomain: () => "erga-pages.example", pagesShared: () => shared, deploy: { app } }) as never;
const PAGES = "https://abcd1234-ada.erga-pages.example";
/** Where a request to `address` goes, as the browser says what it is for (Sec-Fetch-Dest). */
const goes = (address: string, dest: string | null = "document", platform = deployed(), init: RequestInit = {}) =>
  tabAddress(
    new Request(address, { ...init, headers: { ...(dest ? { "sec-fetch-dest": dest } : {}), ...init.headers } }),
    new URL(address),
    platform
  );

test("a tab at an Erga address on a pages origin goes to the same path and query on the app's host", () => {
  expect(goes(`${PAGES}/koomen/erga-architecture-master`)).toBe("https://erga.example/koomen/erga-architecture-master");
  expect(goes(`${PAGES}/koomen/erga-architecture-master?x=1&y=two`)).toBe("https://erga.example/koomen/erga-architecture-master?x=1&y=two");
  expect(goes(`${PAGES}/`)).toBe("https://erga.example/");
  expect(goes(`${PAGES}/documents`)).toBe("https://erga.example/documents");
  // A host under the pages domain that names no document, and the one host that all documents share.
  expect(goes("https://www.erga-pages.example/documents")).toBe("https://erga.example/documents");
  expect(goes("https://pages.example/ada/notes", "document", deployed("erga.example", "pages.example"))).toBe(
    "https://erga.example/ada/notes"
  );
});

test("only a tab's own GET goes anywhere: a frame, a page's fetch, a socket, a form and the editor's fetch of its page stay", () => {
  const plain = `${PAGES}/ada/notes`,
    page = `${PAGES}/t/tok/index.html`;
  for (const at of [plain, page]) {
    for (const dest of ["iframe", "frame", "empty", "script", "image", "websocket", null])
      expect(goes(at, dest), `${dest} ${at}`).toBeNull();
    expect(goes(at, "document", deployed(), { method: "POST" })).toBeNull();
    expect(goes(at, "document", deployed(), { method: "HEAD" })).toBeNull();
    // (page-runtime/room/offline-page.ts, and the worker's own fetch for a frame: client/inline/offline-sw.ts.)
    expect(goes(at, "empty", deployed(), { headers: { [PAGE_HEADER]: "1" } })).toBeNull();
  }
});

test("a page under a pass, in a tab, goes to the document's address on the app's host, without the frame's own marks", () => {
  expect(goes(`${PAGES}/t/tok/index.html`)).toBe("https://erga.example/ada/abcd1234/index.html");
  expect(goes(`${PAGES}/t/tok/`)).toBe("https://erga.example/ada/abcd1234");
  expect(goes(`${PAGES}/t/tok/@l5/blog/post.html?erga-edit&x=1&erga-y=40`)).toBe("https://erga.example/ada/abcd1234/blog/post.html?x=1");
  expect(goes(`${PAGES}/t/tok/about`)).toBe("https://erga.example/ada/abcd1234/about");
  // On the one shared host, the pass names the document.
  const pass = `${btoa(JSON.stringify({ v: { d: "ada/abcd1234" } })).replace(/=+$/, "")}.sig`;
  expect(goes(`https://pages.example/t/${pass}/index.html`, "document", deployed("erga.example", "pages.example"))).toBe(
    "https://erga.example/ada/abcd1234/index.html"
  );
});

test("no loop: a file under a pass stays (the app itself sends a tab there), and the app's host is never a pages origin", () => {
  for (const file of ["style.css", "assets/owl.png", "data.json", "notes.md", "a%20b.PNG", "x.p%6eg", "bad%zz.png"])
    expect(goes(`${PAGES}/t/tok/${file}`), file).toBeNull();
  // A server whose app's host would be a pages origin sends no tab on.
  expect(goes(`${PAGES}/ada/notes`, "document", deployed("www.erga-pages.example"))).toBeNull();
  expect(goes("https://pages.example/ada/notes", "document", deployed("pages.example", "pages.example"))).toBeNull();
});

test("no address sends a tab to another site: the host is the server's own, never the request's", () => {
  for (const path of [
    "//evil.example/x",
    "/\\evil.example/x",
    "/%2F%2Fevil.example",
    "/https://evil.example/",
    "/@evil.example",
    "/.evil.example",
  ]) {
    const to = goes(`${PAGES}${path}?next=https://evil.example/`);
    expect(to, path).toStartWith("https://erga.example/");
    expect(new URL(to!).origin, path).toBe("https://erga.example");
  }
  for (const at of [`${PAGES}/t/tok//evil.example/x.html`, `${PAGES}/t/tok/@v//evil.example/`])
    expect(new URL(goes(at)!).origin, at).toBe("https://erga.example");
});

test("a server that doesn't know its app's host sends no tab on; local development's is localhost, on the same port", () => {
  expect(goes(`${PAGES}/ada/notes`, "document", deployed(null))).toBeNull();
  expect(goes(`${PAGES}/t/tok/index.html`, "document", deployed(null))).toBeNull();
  const local = { pagesDomain: () => "localhost", pagesShared: () => null, deploy: { app: null } } as never;
  expect(goes("http://abcd1234-ada.localhost:4400/ada/notes?x=1", "document", local)).toBe("http://localhost:4400/ada/notes?x=1");
  expect(goes("http://abcd1234-ada.localhost/t/tok/index.html", "document", local)).toBe("http://localhost/ada/abcd1234/index.html");
});

test("the whole app: a tab on a document's pages origin lands on the document; its frame, files and fetches are as before", async () => {
  const s = server();
  const p = await person(s);
  const id = await p.make();
  expect((await p.get(`/d/${id}/api/stored/style.css`, { method: "PUT", body: "body{}" })).status).toBe(200);
  const address = (await p.tool<{ address: string }>("ls", { document: id })).result!.address;
  const html = await (await p.get(address)).text();
  const meta = (name: string) => new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(html)?.[1].replace(/&amp;/g, "&") ?? "";
  const files = meta("erga-pages"),
    pages = new URL(files).origin;
  const as = (dest: string, u: string, init: RequestInit = {}) =>
    s.fetch(u, { ...init, headers: { "Sec-Fetch-Dest": dest, ...init.headers } });
  const to = async (r: Promise<Response>) => (async (a) => (a.status == 302 ? a.headers.get("location") : `(${a.status})`))(await r);

  // The document's own address, written on the pages origin: the tab goes to it on the app, which answers with the viewer.
  const tab = await as("document", `${pages}${address}?x=1`);
  expect([tab.status, tab.headers.get("location"), tab.headers.get("cache-control")]).toEqual([302, `${ROOT}${address}?x=1`, "no-store"]);
  expect((await p.get(tab.headers.get("location")!)).status).toBe(200);
  expect(await to(as("document", `${pages}/documents`))).toBe(`${ROOT}/documents`);
  // Not a tab: as before.
  for (const dest of ["iframe", "empty"]) expect(await to(as(dest, `${pages}${address}`)), dest).toBe("(404)");
  expect(await to(as("document", `${pages}${address}`, { method: "POST" }))).toBe("(404)");

  // The page under its pass. In the frame, and to the page's own fetch and the editor's: as before.
  const page = `${files}index.html`;
  expect((await as("iframe", page)).status).toBe(200);
  expect(await (await as("empty", page)).text()).not.toContain("erga-hello");
  expect(await (await as("empty", page, { headers: { [PAGE_HEADER]: "1" } })).text()).toContain("erga-hello");
  // In a tab: the document's address on the app, and from there its canonical address, with the viewer.
  const first = await to(as("document", `${page}?erga-edit&x=1`));
  expect(first).toBe(`${ROOT}/${p.login}/${id}/index.html?x=1`);
  expect(await p.location(first!)).toBe(`${address}?x=1`);
  // A pass that opens nothing goes there too: the app says who may see the document.
  expect(await to(as("document", `${pages}/t/bogus/index.html`))).toBe(`${ROOT}/${p.login}/${id}/index.html`);
  expect((await as("iframe", `${pages}/t/bogus/index.html`)).status).toBe(403);

  // A file of the document in a tab: the app sends the tab to the pages origin, which answers with the file. No loop.
  const file = await p.location(`${address}/style.css`);
  expect(file).toStartWith(`${pages}/t/`);
  const css = await as("document", file!);
  expect([css.status, await css.text()]).toEqual([200, "body{}"]);
});
