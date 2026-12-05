// The shared vocabulary (../vocabulary.ts) as it was when the nine inputs were written: with no page where a sign-out
// ends, and no answer of Erga's that asks "end" (gate-fix-sign-out added both); and with a fourth caller, "member",
// for a document's request with a member cookie, which today is the person whom that cookie names (gate-fix-callers).
// A view reads these words; `older` says what a situation of today is in them, and `today` what an answer of theirs
// is in today's.

import type * as Now from "../vocabulary.ts";

export type { Carry, Cookie, Host, Method, Sent, Setup, Signed } from "../vocabulary.ts";
export type Route = Exclude<Now.Route, "signed-out">;
export type Asked = Omit<Now.Asked, "route"> & { route: Route };
export type Request = Omit<Now.Request, "route"> & { route: Route };
export type After = Omit<Now.After, "ask" | "ended" | "who"> & { ask: Exclude<Now.After["ask"], "end">; who: Now.After["who"] | "member" };
export type Gives = Omit<Now.Gives, "forward"> & { forward?: Now.After["who"] | "member" };
export type Situation = Request | Now.Signed | After;

/**
 * To the inputs, the page where a sign-out ends is a path of the app, and "end" is an ask that they don't know. A
 * person on another host than the shell is their "member".
 */
export function older(s: Now.Situation): Situation {
  if (s.phase == "request") return { ...s, route: s.route == "signed-out" ? "app" : s.route };
  if (s.phase == "signed") return s;
  const { ended: _, ...rest } = s;
  return { ...rest, ask: s.ask == "end" ? "bad" : s.ask, who: s.who == "person" && s.host == "other" ? "member" : s.who };
}

/** An input's answer in today's words: its "member" is a person. */
export const today = ({ forward, ...rest }: Gives): Now.Gives =>
  forward ? { ...rest, forward: forward == "member" ? "person" : forward } : rest;
