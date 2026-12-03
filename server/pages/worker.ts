// Erga's service worker (client/inline/offline-sw.ts), at /erga-sw.js on the app's origin and on a document's own
// pages origin: the editor's pages open with no connection. It's the only service worker a pages origin takes (server/app.ts):
// its address is outside the document's files (/<owner>/<slug>/...), so no file of a document can be it, or take its place.

import { HttpServerResponse } from "effect/http";
import { fromWeb } from "../http.ts";
import { inlineCall, inlineFunction } from "./inline.ts";

export { CLEAR_PATH, WORKER_PATH } from "../../shared/offline.ts";

/**
 * The worker's script: asked again on each visit (no-cache), so a new release's comes at once.
 * `pages`: for a document's pages origin. `crossSite`: the pages origin is cross-site to the app origin.
 */
export const serveWorker = (pages: boolean, crossSite = false) =>
  HttpServerResponse.text(`(${inlineFunction("offline-sw")})(${pages},${crossSite});\n`, {
    contentType: "text/javascript; charset=utf-8",
    headers: { "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" },
  });

/** The page that deletes a pages origin's offline copies and expires its pass cookies, for sign-out (client/inline/offline-clear.ts). */
export const serveClear = (clearCookies: readonly string[] = []) => {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const cookie of clearCookies) headers.append("Set-Cookie", cookie);
  return fromWeb(
    new Response(`<!doctype html><meta charset="utf-8"><title>Erga</title><script>${inlineCall("offline-clear")}</script>`, {
      status: 200,
      headers,
    })
  );
};
