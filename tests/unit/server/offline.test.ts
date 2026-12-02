// Offline editing's pure parts: the page the editor puts in the browser's copy is the page the pages origin makes from
// the same text (shared/page-html.ts, pageAgain), the address a page is kept under, and where Erga's service worker
// may be (server/documents/pages-origin.ts, workerHere).

import { afterAll, afterEach, expect, test } from "bun:test";
import offlineWorker from "../../../client/inline/offline-sw.ts";
import { headIn, pageAgain, sourceDigest } from "../../../shared/page-html.ts";
import { keptAddress, PAGE_HEADER, pencilAddress } from "../../../shared/offline.ts";
import type { AssetManifest } from "../../../shared/assets.ts";
import { useAssets } from "../../../server/pages/index.ts";
import { inlineCall } from "../../../server/pages/inline.ts";
import { readerPage } from "../../../server/pages/reader.ts";
import { workerHere } from "../../../server/documents/index.ts";
import { fakePlatform } from "../../helpers/platform.ts";

const SHELL = "https://erga.test",
  PREFIX = "/t/tok/";

const MANIFEST: AssetManifest = {
  files: { "frame.js": "/_erga/frame-bbbb2222.js", "tools.js": "/_erga/tools-cccc3333.js" },
  deps: { "frame.js": ["/_erga/chunk-gggg7777.js"], "tools.js": [] },
  frame: ["/_erga/frame-bbbb2222.js", "/_erga/chunk-gggg7777.js", "/_erga/tools-cccc3333.js"],
  integrity: {
    "/_erga/frame-bbbb2222.js": "sha384-frame",
    "/_erga/chunk-gggg7777.js": "sha384-chunk",
    "/_erga/tools-cccc3333.js": "sha384-tools",
  },
  fonts: {
    css: "@font-face{font-family:'Erga Inter';font-display:swap;src:url(/_erga/fonts/inter-iiii9999.woff2) format('woff2')}",
    preload: "/_erga/fonts/inter-iiii9999.woff2",
  },
};

afterEach(() => useAssets(null));
afterAll(() => useAssets(null));

test("the page made again from another text is the page the pages origin makes from it, for a reader and an editor", () => {
  const before = `<!doctype html><html><head><title>A</title></head><body><p>Milk</p></body></html>`;
  const after = `<!doctype html><html><head><title>A</title></head><body><p>Milk, <b>eggs</b></p></body></html>`;
  const bare = `<p>Milk</p>`,
    doctype = `<!doctype html><p>Milk</p>`,
    html = `<html><body><p>Milk</p></body></html>`;
  for (const editor of [false, true])
    for (const from of [before, bare, doctype, html]) {
      const served = readerPage(from, { shell: SHELL, prefix: PREFIX, src: sourceDigest(from), editor, worker: true });
      const head = headIn(served);
      expect(head).not.toBeNull();
      expect(pageAgain(head!, after)).toBe(
        readerPage(after, { shell: SHELL, prefix: PREFIX, src: sourceDigest(after), editor, worker: true })
      );
    }
  expect(headIn(before), "a page Erga didn't make").toBeNull();
  expect(pageAgain("<script data-erga>x</script>", after), "a head that names no text").toBeNull();
});

test("headIn and pageAgain keep all four editor scripts, and no typeface", () => {
  useAssets(MANIFEST);
  const before = `<!doctype html><html><head><title>A</title></head><body><p>Milk</p></body></html>`;
  const after = `<!doctype html><html><head><title>A</title></head><body><p>Milk, <b>eggs</b></p></body></html>`;
  for (const editor of [false, true]) {
    const served = readerPage(before, { shell: SHELL, prefix: PREFIX, src: sourceDigest(before), editor, worker: true });
    const head = headIn(served);
    expect(head).not.toBeNull();
    expect(head!).not.toContain("@font-face");
    if (editor) {
      expect(head!).toContain(`<script type="importmap" data-erga>`);
      for (const name of ["page-problems", "page-live-watch", "page-text-guard", "page-editing-api"] as const)
        expect(head!, name).toContain(`try{${inlineCall(name)}}catch(e){setTimeout(()=>{throw e})}`);
      expect(head!.match(/<script data-erga>/g)?.length, "Erga's inline scripts are one").toBe(1);
    }
    expect(pageAgain(head!, after)).toBe(
      readerPage(after, { shell: SHELL, prefix: PREFIX, src: sourceDigest(after), editor, worker: true })
    );
  }
});

test("pageAgain updates only the reader config's src, never an importmap, style or editor.src", () => {
  const after = `<p>After</p>`;
  const digest = sourceDigest(after);
  expect(pageAgain(`<script type="importmap" data-erga>{"imports":{"src":"fake"}}</script>`, after)).toBeNull();
  expect(pageAgain(`<style data-erga>/* "prefix":"/t/x/","src":"fake" */</style>`, after)).toBeNull();
  const fakeHead =
    `<script type="importmap" data-erga>{"imports":{"src":"keep-map","prefix":"/t/x/"}}</script>` +
    `<script data-erga>r({"shell":"${SHELL}","prefix":"/t/a\\"b/","src":"old","worker":true,"editor":{"src":"/erga/room.js"}});</script>` +
    `<style data-erga>/* "src":"keep-css" */</style>`;
  const rebuilt = pageAgain(fakeHead, after)!;
  expect(rebuilt).toContain(`"src":"keep-map"`);
  expect(rebuilt).toContain(`"src":"keep-css"`);
  expect(rebuilt).toContain(`"editor":{"src":"/erga/room.js"}`);
  expect(rebuilt).toContain(`"prefix":"/t/a\\"b/","src":"${digest}"`);
});

test("a page is kept under its address without the editor's marks or its hash, apart from the file as a script fetches it", () => {
  expect(keptAddress("https://a-b.erga-pages.test/t/tok/blog/x.html?erga-edit&erga-y=40#3")).toBe(
    "https://a-b.erga-pages.test/t/tok/blog/x.html?erga-page="
  );
  expect(keptAddress("https://erga.test/ada/notes?edit")).toBe("https://erga.test/ada/notes?edit=&erga-page=");
});

// Was a bug (erga.dev, 22 November): a tab opened in the viewer, then the pencil, had no copy at ?edit. A reload with
// no answer from the server failed.
test("a page's other address is the same page's with ?edit or without, as the pencil writes it: one copy answers both", () => {
  const viewer = keptAddress("https://erga.test/ada/notes?user=Ada#3"),
    editor = keptAddress("https://erga.test/ada/notes?user=Ada&edit#3");
  expect(pencilAddress(viewer)).toBe(editor);
  expect(pencilAddress(editor)).toBe(viewer);
  expect(pencilAddress(keptAddress("https://erga.test/ada/notes"))).toBe(keptAddress("https://erga.test/ada/notes?edit"));
});

test("Erga's worker is on the app's origin and a document's own pages origin, never on a shared pages host", () => {
  const own = fakePlatform({ pagesDomain: () => "erga-pages.test", pagesShared: () => null });
  const shared = fakePlatform({ pagesDomain: () => "erga-pages.test", pagesShared: () => "pages.erga.test" });
  expect(workerHere(new URL("https://erga.test/erga-sw.js"), own)).toBe(true);
  expect(workerHere(new URL("https://abcd1234-ada.erga-pages.test/erga-sw.js"), own)).toBe(true);
  expect(workerHere(new URL("https://pages.erga.test/erga-sw.js"), shared)).toBe(false);
  expect(workerHere(new URL("https://erga.test/erga-sw.js"), shared)).toBe(true);
});

/** Runs offlineWorker in a stubbed service-worker global and returns helpers to dispatch fetch and message events. */
function runWorker(origin: string, pages: boolean, fetcher: (r: Request) => Promise<Response>) {
  const listeners = new Map<string, ((e: any) => void)[]>();
  const saved = {
    self: globalThis.self,
    location: globalThis.location,
    fetch: globalThis.fetch,
    caches: (globalThis as any).caches,
    navigator: globalThis.navigator,
  };
  const swSelf = {
    addEventListener(type: string, fn: (e: any) => void) {
      (listeners.get(type) ?? (listeners.set(type, []), listeners.get(type)!)).push(fn);
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  Object.defineProperty(globalThis, "self", { value: swSelf, configurable: true });
  Object.defineProperty(globalThis, "location", { value: new URL(origin), configurable: true });
  Object.defineProperty(globalThis, "fetch", { value: fetcher, configurable: true });
  Object.defineProperty(globalThis, "caches", {
    value: {
      match: async () => undefined,
      open: async () => ({ match: async () => undefined, put: async () => {}, keys: async () => [], delete: async () => false }),
      delete: async () => false,
    },
    configurable: true,
  });
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  offlineWorker(pages);
  const dispatchFetch = (req: Partial<Request> & { url: string }) => {
    const fakeReq = {
      url: req.url,
      method: req.method ?? "GET",
      headers: new Headers(req.headers),
      mode: req.mode ?? "same-origin",
      destination: req.destination ?? "",
      cache: req.cache ?? "default",
      credentials: req.credentials ?? "same-origin",
      referrerPolicy: req.referrerPolicy ?? "",
    } as unknown as Request;
    let responded: Promise<Response> | null = null as Promise<Response> | null;
    const waited: Promise<unknown>[] = [];
    for (const fn of listeners.get("fetch") ?? [])
      fn({
        request: fakeReq,
        respondWith(p: Promise<Response>) {
          responded = p;
        },
        waitUntil(p: Promise<unknown>) {
          waited.push(p);
        },
      });
    return { responded: responded as Promise<Response> | null, waited };
  };
  const dispatchMessage = async (data: unknown) => {
    const waited: Promise<unknown>[] = [];
    for (const fn of listeners.get("message") ?? []) fn({ data, waitUntil: (p: Promise<unknown>) => waited.push(p) });
    await Promise.all(waited);
  };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) Object.defineProperty(globalThis, k, { value: v, configurable: true });
  };
  return { dispatchFetch, dispatchMessage, restore };
}

test("app-origin service worker skips gate paths, app iframes, only-if-cached, and cross-origin erga-keep; fails soft on network error", async () => {
  const fetched: Request[] = [];
  const w = runWorker("https://erga.example", false, async (r) => {
    fetched.push(r);
    throw new TypeError("Failed to fetch");
  });
  try {
    // Gate paths, app-origin iframe navigations, and DevTools only-if-cached requests go straight to the network.
    expect(
      w.dispatchFetch({
        url: "https://erga.example/_edge/vouch?back=https%3A%2F%2Fa--home.pages.example.net%2Ft%2Fp%2F&n=abc",
        mode: "navigate",
        destination: "iframe",
      }).responded
    ).toBeNull();
    expect(w.dispatchFetch({ url: "https://erga.example/_edge/sign-in", mode: "navigate", destination: "document" }).responded).toBeNull();
    expect(w.dispatchFetch({ url: "https://erga.example/erga-warm", mode: "navigate", destination: "iframe" }).responded).toBeNull();
    expect(w.dispatchFetch({ url: "https://erga.example/some-page", mode: "navigate", destination: "iframe" }).responded).toBeNull();
    expect(
      w.dispatchFetch({ url: "https://erga.example/_home?edit", mode: "navigate", destination: "document", cache: "only-if-cached" })
        .responded
    ).toBeNull();
    // Cross-origin frame URLs passed in erga-keep are never fetched from the app origin (no CORS error).
    await w.dispatchMessage({
      type: "erga-keep",
      urls: ["https://abcd1234--home.pages.example.net/t/pass/index.html?erga-edit"],
      page: null,
    });
    expect(fetched).toEqual([]);
    // A failed fetch on a navigation with no cached copy resolves softly to a 503 HTML page instead of rejecting.
    const nav = w.dispatchFetch({ url: "https://erga.example/_home?edit", mode: "navigate", destination: "document" });
    expect(nav.responded).not.toBeNull();
    const res = await nav.responded!;
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toContain("Try again");
    // A failed fetch on a subresource with no cached copy resolves to a network error Response instead of rejecting.
    const sub = w.dispatchFetch({ url: "https://erga.example/style.css", mode: "same-origin", destination: "style" });
    expect((await sub.responded!).type).toBe("error");
  } finally {
    w.restore();
  }
});

test("pages-origin service worker still rewrites iframe navigations with x-erga-page and skips top-level tab navigations", async () => {
  const fetched: Request[] = [];
  const w = runWorker("https://abcd1234-ada.pages.example.net", true, async (r) => {
    fetched.push(r);
    return new Response("<!doctype html><h1>ok</h1>", { status: 200, headers: { "content-type": "text/html" } });
  });
  try {
    expect(
      w.dispatchFetch({ url: "https://abcd1234-ada.pages.example.net/t/pass/index.html", mode: "navigate", destination: "document" })
        .responded
    ).toBeNull();
    const frame = w.dispatchFetch({
      url: "https://abcd1234-ada.pages.example.net/t/pass/index.html?erga-edit",
      mode: "navigate",
      destination: "iframe",
    });
    expect(frame.responded).not.toBeNull();
    expect((await frame.responded!).status).toBe(200);
    expect(fetched.length).toBe(1);
    expect(fetched[0].headers.get(PAGE_HEADER)).toBe("1");
  } finally {
    w.restore();
  }
});
