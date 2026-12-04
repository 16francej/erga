// The shared vocabulary (../vocabulary.ts) as it was when the nine inputs were written: with no page where a sign-out
// ends, and no answer of Erga's that asks "end" (gate-fix-sign-out added both). A view reads these words; `older`
// says what a situation of today is in them.

import type * as Now from "../vocabulary.ts";

export type { Carry, Cookie, Gives, Host, Method, Sent, Setup, Signed } from "../vocabulary.ts";
export type Route = Exclude<Now.Route, "signed-out">;
export type Asked = Omit<Now.Asked, "route"> & { route: Route };
export type Request = Omit<Now.Request, "route"> & { route: Route };
export type After = Omit<Now.After, "ask" | "ended"> & { ask: Exclude<Now.After["ask"], "end"> };
export type Situation = Request | Now.Signed | After;

/** To the inputs, the page where a sign-out ends is a path of the app, and "end" is an ask that they don't know. */
export function older(s: Now.Situation): Situation {
  if (s.phase == "request") return { ...s, route: s.route == "signed-out" ? "app" : s.route };
  if (s.phase == "signed") return s;
  const { ended: _, ...rest } = s;
  return { ...rest, ask: s.ask == "end" ? "bad" : s.ask };
}
