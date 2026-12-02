// The app Worker's own route beside the app's: its health check (declared in contracts/http/server.ts, HealthApi).
// It runs in the app Worker only: it reads its documents.

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpApiBuilder } from "effect/http-api";
import { HealthApi } from "../contracts/http/server.ts";
import { health } from "../server/health";
import { apiHandler, call, ctx, plainJson } from "../server/http.ts";
import type { Platform } from "../server/platform.ts";

/** Whether this path is one of these routes. */
export const isDeploysPath = (path: string) => path == "/api/health";

type HealthEnv = { readonly ERGA_UPLOAD?: string };
class HealthCall extends Context.Service<HealthCall, { readonly env: HealthEnv; readonly platform: Platform }>()("erga/HealthCall") {}

const healthGroup = HttpApiBuilder.group(HealthApi, "status", (h) =>
  h.handle("check", () =>
    Effect.gen(function* () {
      const { env, platform } = yield* HealthCall;
      const report = yield* call(() => health(platform, env.ERGA_UPLOAD ?? null));
      return report.ok ? report : yield* Effect.fail(report);
    })
  )
);

const serveHealth = apiHandler<HealthCall>(HttpApiBuilder.layer(HealthApi).pipe(Layer.provide(healthGroup)));

export const deploysRoutes = (env: HealthEnv) =>
  Effect.gen(function* () {
    const { request, url, platform } = yield* ctx;
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;
    if (path == "/api/health" && (method == "GET" || method == "HEAD")) {
      const req =
        method == "HEAD" || url.pathname != path
          ? new Request(`${url.origin}${path}${url.search}`, { method: "GET", headers: request.headers })
          : request;
      return yield* serveHealth(req, Context.make(HealthCall, { env, platform }));
    }
    return plainJson({ error: `There's nothing at ${method} ${path}.` }, 404);
  });
