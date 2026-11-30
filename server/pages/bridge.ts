// The local bridge, which each server gives out: /bridge/install.sh (the installer, bound to this server),
// /bridge/latest.json (the newest version and its SHA-256) and /bridge/bridge.js (the program: one JavaScript file,
// which client/build.ts builds with each release). The installer and the names on disk: shared/bridge-install.ts.

import * as Effect from "effect/Effect";
import { HttpServerResponse } from "effect/http";
import { installerScript } from "../../shared/bridge-install.ts";
import { call, ctx, fromWeb, json, text, type Route } from "../http.ts";
import { assetManifest } from "./assets.ts";

/** GET /bridge/latest.json: the newest version of the bridge and its SHA-256. */
export const serveBridgeLatest: Route = Effect.sync(() => {
  const b = assetManifest()?.bridge;
  if (!b) return json({ error: "Bridge bundle is not built on this server." }, 404);
  return HttpServerResponse.setHeaders(json({ version: b.version, sha256: b.sha256, size: b.size }), { "Cache-Control": "no-cache" });
});

/** GET /bridge/bridge.js: this release's bridge, one JavaScript file. */
export const serveBridgeBundle: Route = Effect.gen(function* () {
  const { url, platform } = yield* ctx;
  const b = assetManifest()?.bridge;
  if (!b) return text("Bridge bundle is not built on this server.", 404);
  const res = yield* call(() => platform.assets(new Request(new URL(b.file, url.origin))));
  if (!res.ok) return text("Bridge bundle asset missing.", 404);
  return HttpServerResponse.setHeaders(fromWeb(res), {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
});

/** GET /bridge/install.sh: the installer, bound to this server's origin. */
export const serveBridgeInstaller: Route = Effect.gen(function* () {
  const { url } = yield* ctx;
  return HttpServerResponse.setHeaders(text(installerScript(url.origin), 200), {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-cache",
  });
});
