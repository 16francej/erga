// opus-2's table (table.ts) read in the shared vocabulary (../../vocabulary.ts): for a situation, the first row of
// the table that fits and what the row gives. It reads the table only (its `rowsOf`), never the gate.
//
// The table has one list of rows and one kind of request, so the three phases are found in it like this:
//
//   request   the row for the request, with the table's `answer: "none"`.
//   signed    the table's callback rows with `answer: "good"` or `"bad"` (the platform's answer to the exchange).
//   after     the table has no rows for Erga's asks. It folds two of them into the request's row: `approve` and
//             `approve.access` are the POST to the approval page as a person, Erga's ask for a code and the redirect
//             with the code, all in one row; `signout*` are the request to Erga's sign-out page and the cookies that
//             end. So an `after` situation with the ask `code` is the table's route `approve` (a POST) or `authorize`
//             (a GET), and one with the ask `out` is the table's route `sign-out` on the shell. The caller that the
//             gate found becomes what the request shows.
//
// A folded row is split between the two phases (`gives`): the request phase gets the caller that goes on to Erga, the
// after phase gets the rest. In the after phase the row must be one that sends the request on to Erga as the
// situation's caller; if the table's row refuses the request, or sends on another caller, then in the table Erga never
// answers it, and the table says nothing of the ask ("outside").
//
// What follows from the folding, and is not a mistake of this file: the table's `approve.bad` and `signout.cross*`
// hold a check that the table's harness gives to Erga (the request comes from the shell's own page), so they differ
// from a gate that leaves it to Erga; and the table's shell `sign-out` rows are never met in the request phase,
// because the table's sign-out on the shell is Erga's page (/auth/logout in its harness), which the shared vocabulary
// calls `app`.
//
// Where the table has no word for a value, the answer is "outside" (WHY), never a guess.

import type { After, Asked, Cookie, Gives, Request, Sent, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { type GateRow, type Req, type Route, rowsOf, SETUPS, type Setup, type Shows, type Who } from "./table.ts";

/** Why the table says nothing of a situation. */
const WHY = {
  setup: "a deployment that the table's SETUPS leave out (open is OIDC and cross-site only)",
  method: "a method that is not GET or POST",
  agent: "Access's proof of an OAuth client (access: agent)",
  shellSignOut: "/_edge/sign-out on the shell (the table's sign-out on the shell is Erga's page)",
  edge: "another /_edge/ path on the shell",
  provider: "a sign-in that names a provider the deployment does not have (the table has one provider)",
  body: "a body that the platform has not read yet (the table has no ask for the body)",
  afterHost: "after: an ask of Erga's on a host that is not the shell",
  afterAsk: "after: an ask that is not `code` or `out`",
  afterGrant: "after: a `code` ask whose grant ID is not well formed",
  afterCaller: "after: in the table this request gets no such answer of Erga's (its row refuses it, or sends on another caller)",
} as const;

const outside = (why: string): Answer => ({ none: "outside", why });

/** A request that shows nothing. */
const NOTHING: Shows = { person: false, member: false, bearer: "none", denied: false, nonce: "none", signin: false, access: "none" };
const FROM = { none: "none", self: "same", site: "site", cross: "cross" } as const;

const covers = (s: Setup) => SETUPS.some((x) => x.setup.open == s.open && x.setup.idp == s.idp && x.setup.site == s.site);

/**
 * The table's word for a route, or why it has none. The table's words are for the shell; on the other hosts its
 * harness has one word for every path that is not health (`app`), and `accept` and `sign-out` on the accept host.
 */
function routeOf(s: Asked): Route | { why: string } {
  switch (s.route) {
    // The table's `authorize` is the GET, and `approve` is "its POST".
    case "authorize":
      return s.method == "POST" ? "approve" : "authorize";
    // The table's `device` is the device flow's start and poll. The pages where a person types the code are Erga's
    // pages: `app` ("every other path: Erga's pages and API").
    case "device-page":
      return "app";
    // /_edge/sign-out. On the accept host it is the table's `sign-out` (the hidden frame). Off the shell no row reads
    // the route. On the shell the table's `sign-out` is another path (Erga's page), so this one has no word.
    case "sign-out":
      return s.host == "shell" ? { why: WHY.shellSignOut } : "sign-out";
    // Any other path of the gate's own. On the accept host it is "another path on the accept host" (the row `none`),
    // which the table's harness sends as `app`; on a document's host, a custom domain and a host that is not the
    // deployment's, no row reads the route. On the shell the table has no word: `app` is Erga's pages and API.
    case "edge":
      return s.host == "shell" ? { why: WHY.edge } : "app";
    default:
      return s.route;
  }
}

/** The address's values, in the table's words. Its "bad" is every value that is not "good" (or "error", on the callback). */
function queryOf(s: Asked, route: Route): Req["query"] {
  if (route == "authorize" || route == "approve" || route == "vouch") return s.query == "good" ? "good" : "bad";
  // A ticket for another browser's nonce ("other") is the table's "bad": "good" is a ticket for this request's nonce.
  if (route == "accept") return s.query == "good" ? "good" : "bad";
  // "mismatch" (a state that is not the cookie's) and "none" (no state) are the table's "bad".
  if (route == "callback") return s.query == "good" ? "good" : s.query == "error" ? "error" : "bad";
  return "none";
}

/** The body, in the table's words. On the token endpoint and the registration its "bad" is every body that does not hold. */
function formOf(s: Asked, route: Route): Req["form"] {
  if (route == "token") return s.form == "code" ? "code" : s.form == "refresh" ? "refresh" : "bad";
  if (route == "register") return s.form == "client" ? "good" : "bad";
  return "none";
}

function request(s: Request): Answer {
  if (s.method != "GET" && s.method != "POST") return outside(WHY.method);
  if (s.access == "agent") return outside(WHY.agent);
  const route = routeOf(s);
  if (typeof route != "string") return outside(route.why);
  // The table's rows for these three are the shell's; on another host no row reads the value.
  if (s.host == "shell") {
    if (s.idp == "oidc" && route == "sign-in" && s.query == "bad") return outside(WHY.provider);
    if (s.method == "POST" && (route == "token" || route == "register") && s.form == "none") return outside(WHY.body);
  }
  const shows: Shows = {
    person: s.person,
    member: s.member,
    bearer: s.bearer,
    // The table's `denied` reads only the person that the request names: by its shell cookie, Access's proof, its
    // token, or the code or refresh in its form. "A member cookie names nobody, so it can't be denied" (ADDITIONS),
    // and a ticket is no proof of a person either: with only those, the table's `denied` is false.
    denied: s.denied && (s.person || s.access == "good" || s.bearer == "good" || s.form == "code" || s.form == "refresh"),
    nonce: s.nonce,
    // A state cookie that does not open is no sign-in cookie.
    signin: s.signin == "good",
    access: s.access,
  };
  const req: Req = {
    host: s.host,
    route,
    method: s.method,
    // The table's `page` is a tab's or a frame's (its harness sends both): it has no word for `framed`.
    page: s.page,
    query: queryOf(s, route),
    form: formOf(s, route),
    from: FROM[s.from],
    answer: "none",
  };
  return answer(s, shows, req);
}

function signed(s: Signed): Answer {
  // The callback again, with the platform's answer. `signing: false` is a request that did not prove a sign-in; the
  // table's nearest word is a callback with no sign-in cookie (the neutral value: its other ways are not a callback).
  // "good" is an ID token of the deployment's issuer with a subject, so another provider's and no subject are "bad".
  const shows: Shows = { ...NOTHING, signin: s.signing, denied: s.denied };
  const req: Req = {
    host: "shell",
    route: "callback",
    method: "GET",
    page: true,
    query: "good",
    form: "none",
    from: "none",
    answer: s.identity == "good" ? "good" : "bad",
  };
  return answer(s, shows, req);
}

function after(s: After): Answer {
  if (s.host != "shell") return outside(WHY.afterHost);
  if (s.ask != "code" && s.ask != "out") return outside(WHY.afterAsk);
  // The table's Erga asks for a code with a grant's ID that holds, each time (`end` is the token ask's alone).
  if (s.ask == "code" && !s.grant) return outside(WHY.afterGrant);
  // The caller as what the request shows: a person by the shell cookie or (behind Access) Access's proof, an agent by
  // its token, a member by the member cookie.
  const shows: Shows = {
    ...NOTHING,
    denied: s.denied,
    person: s.who == "person" && s.idp == "oidc",
    access: s.who == "person" && s.idp == "access" ? "good" : "none",
    bearer: s.who == "agent" ? "good" : "none",
    member: s.who == "member",
  };
  // `page: false`: the situation does not say, and the rows for these routes that read it are for a request with no
  // person. `authorize: false` is read as an approval whose request does not hold (the table's query "bad").
  const req: Req = {
    host: "shell",
    route: s.ask == "out" ? "sign-out" : s.method == "POST" ? "approve" : "authorize",
    method: s.method,
    page: false,
    query: s.ask == "out" ? "none" : s.authorize ? "good" : "bad",
    form: "none",
    from: FROM[s.from],
    answer: "none",
  };
  return answer(s, shows, req);
}

/** A row that holds Erga's ask for a code and its answer (`approve`, `approve.access`): it sends a code, and has no `forward`. */
const folded = (row: GateRow) => !row.do?.forward && !!row.to?.sends?.includes("code");
/** The caller that a row sends on to Erga. A folded row's is a person: its `at` is a person's proof. */
const sentOn = (row: GateRow): Who | undefined => row.do?.forward ?? (folded(row) ? "person" : undefined);

function answer(s: Situation, shows: Shows, req: Req): Answer {
  const row = rowsOf({ open: s.open, idp: s.idp, site: s.site }, shows, req)[0];
  if (!row) return { none: "gap", why: "no row fits" };
  if (s.phase == "after" && sentOn(row) != s.who) return outside(WHY.afterCaller);
  return { row: row.id, gives: gives(row, s.phase) };
}

/** A row's `to` and `do` in the shared words: in the request phase up to Erga, in the after phase from Erga's answer on. */
function gives(row: GateRow, phase: Situation["phase"]): Gives {
  if (phase == "request" && folded(row)) return { forward: "person" };
  const d = row.do ?? {};
  const sets: Cookie[] = [...(row.to?.sets ?? [])];
  let ends: Cookie[] = [...(row.to?.ends ?? [])];
  // The nonce and the mark are one cookie. The table says "sets mark, ends nonce" where the mark takes the nonce's
  // place, and "ends mark" where sign-out ends the cookie (its harness, cookieWords). The shared words: a mark that is
  // set ends nothing, and the cookie's end ends both.
  if (sets.includes("mark")) ends = ends.filter((c) => c != "nonce");
  else if (ends.includes("mark") || ends.includes("nonce")) ends = [...ends.filter((c) => c != "nonce" && c != "mark"), "nonce", "mark"];
  // "client" (the client id that registration returns) is no signed value: the shared words have none for it.
  const sends = (row.to?.sends ?? []).filter((x): x is Sent => x != "client");
  return {
    ...(d.forward && phase != "after" ? { forward: d.forward } : {}),
    ...(d.status != null ? { status: d.status } : {}),
    ...(d.ask ? { ask: d.ask } : {}),
    // The chooser is Erga's own page of sign-in providers: the shared "sign-in".
    ...(d.goes ? { goes: d.goes == "chooser" ? "sign-in" : d.goes } : {}),
    ...(sets.length ? { sets } : {}),
    ...(ends.length ? { ends } : {}),
    ...(sends.length ? { sends } : {}),
    ...(d.says ? { says: d.says } : {}),
  };
}

export const view: View = (s) => {
  if (!covers(s)) return outside(WHY.setup);
  return s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
};
