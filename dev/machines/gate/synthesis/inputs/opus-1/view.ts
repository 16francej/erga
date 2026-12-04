// opus-1's table (./table.ts), read in the shared vocabulary (../../vocabulary.ts). The view makes the table's own
// situation (its `for`, `at`, `on`) from a shared one, takes the first row that fits (`rowsFor`), and says the row's
// `to` and `do` in the shared words. It reads the rows only: it never asks the gate.
//
// The table has one list, and its rows are whole exchanges. The three phases are in it like this:
//
//   request   a row's `at` and `on`. The table's routes are kinds of path with a method: POST /oauth/authorize is
//             "grant", GET is "authorize".
//   signed    the callback's rows, with the table's `query: "exchanged"` (the platform traded the code).
//   after     the routes that the table names for what Erga's answer asks: "signout" (out), "grant" (code), "paste"
//             (token). Such a row says the request's answer and what the gate does after Erga's answer in one row:
//             `forward` is the first half, `to` (and the approval's redirect with the code) is the second.
//
// What the table has no word for is "outside" (OUTSIDE below), never a guess.

import { rowsFor } from "../../../../check.ts";
import type { After, Cookie, Gives, Request, Sent, Setup, Signed } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { type Ask, type Carry, type Do, GATE, type GateRow, type Place, type To } from "./table.ts";

const ROWS: readonly GateRow[] = GATE;

/** Why the table says nothing of a situation. */
const OUTSIDE = {
  // The table's deployments are six (the agent's SETUPS): none is open behind Access, and its Access rows are for
  // members only.
  deployment: "deployment: the table has no open deployment behind Access",
  method: "method: the table has GET and POST only",
  access: "access: the table has no word for an agent's proof from Access",
  // The table's paths of the gate's own are the sign-in, the callback, the vouch, the accept, and the sign-out on the
  // accept host. Its "app" is "anything else: Erga's pages and API", which another path under /_edge/ is not.
  edge: "route: the table has no word for this path of the gate's own (/_edge/sign-out off the accept host, any other /_edge/ path)",
  // The table names an ask by the route that Erga asks it on. It has no route for a denied approval, for an answer
  // that asks nothing, or for an ask that is none of the gate's.
  ask: "after: the table has no route for this ask (none, deny, or one that the gate does not know)",
  // "grant" is the approval's POST, with an authorization request that holds; "paste" is a POST of the tokens page.
  // Both take Erga's ask as one that holds (a grant's ID, a token's end). A request that is not that is not the route.
  route: "after: not the request that the table's route is (a POST, of the approval or of the tokens page, with an ask that holds)",
  // The table's row for this caller on this route does not send the request to Erga as that caller (it refuses, or
  // it finds another caller): in the table, Erga never answers such a request. The request phase shows the refusal.
  caller: "after: in the table this caller's request does not reach Erga on this route",
} as const;

const outside = (why: keyof typeof OUTSIDE): Answer => ({ none: "outside", why: OUTSIDE[why] });
const gap: Answer = { none: "gap", why: "no row fits" };

const setupOf = (s: Setup): Setup => ({ open: s.open, idp: s.idp, site: s.site });
const NOTHING: Carry = { person: false, access: "none", signin: "none", member: false, bearer: "none", denied: false, nonce: "none" };

// ---------------------------------------------------------------- a row, in the shared words

const PLACE: Record<Place, NonNullable<Gives["goes"]>> = {
  idp: "idp",
  // The table's "back" is where the sign-in started; its "doc" is the document that the hand-off started from.
  back: "return",
  signin: "sign-in",
  vouch: "vouch",
  accept: "accept",
  doc: "back",
  client: "client",
};
const COOKIES: readonly Cookie[] = ["shell", "member", "sign-in", "nonce", "mark"];
// The table's "client" (a registered client's ID in the answer) has no shared word: it is left out.
const SENT: readonly Sent[] = ["ticket", "code", "token", "refresh"];
const only = <T extends string>(words: readonly T[], list: readonly string[] | undefined): T[] =>
  words.filter((w) => (list ?? []).includes(w));
const list = <T>(key: "sets" | "ends" | "sends", v: T[]) => (v.length ? { [key]: v } : {});

/** A row's `to`. */
function kept(to: To | undefined): Gives {
  const sets = only(COOKIES, to?.sets);
  let ends = only(COOKIES, to?.ends);
  // The nonce and the mark are one cookie. The table counts a mark that takes the nonce's place as "sets mark, ends
  // nonce", and the cookie's end as "ends nonce" (the agent's `canon`, world.ts). The shared words count the first as
  // "sets mark" and the second as the end of both.
  if (ends.includes("nonce")) ends = sets.includes("mark") ? ends.filter((c) => c != "nonce") : [...ends, "mark"];
  return { ...list("sets", sets), ...list("ends", ends), ...list("sends", only(SENT, to?.sends)) };
}

/** A row's `do`. */
function answer(d: Do): Gives {
  if ("forward" in d) return { forward: d.forward };
  if ("ask" in d) return { ask: d.ask };
  return { status: d.status, ...(d.goes ? { goes: PLACE[d.goes] } : {}), ...(d.says ? { says: d.says } : {}) };
}

/** The approval's row signs a code on Erga's ask: the request went to Erga first, as the person that the row needs. */
const signsCode = (row: GateRow) => ((row.to as To | undefined)?.sends ?? []).includes("code");

const first = (s: Setup, at: Carry, on: Ask): GateRow | undefined => rowsFor(ROWS, at, on, setupOf(s))[0];

// ---------------------------------------------------------------- a request

/** The table's kind of path, or none where it has no word for the path. */
function routeOf(s: Request): Ask["route"] | undefined {
  switch (s.route) {
    case "sign-in":
      return "signin";
    // The table's "authorize" is the approval page (GET); its "grant" is the approval (POST).
    case "authorize":
      return s.method == "POST" ? "grant" : "authorize";
    // The table's "signout" is /_edge/sign-out on the accept host only. (On every other host its "signout" is Erga's
    // own sign-out page, which no shared request is: the `after` phase has it.)
    case "sign-out":
      return s.host == "accept" ? "signout" : undefined;
    case "edge":
      return undefined;
    // The device flow's pages are Erga's pages: "anything else". (The shared "app" has /.well-known/oauth-x, which
    // the table's words would call "metadata"; a situation does not say which path it is, so "app" stays "app".)
    case "device-page":
    case "app":
      return "app";
    default:
      return s.route;
  }
}

/** The address's values. The table reads them on the callback, the vouch and the accept; else its value is "none". */
function queryOf(s: Request): Ask["query"] {
  if (s.route != "callback" && s.route != "vouch" && s.route != "accept") return "none";
  // "foreign": a state that is not this browser's sign-in's, a ticket for another nonce.
  return s.query == "mismatch" || s.query == "other" ? "foreign" : s.query;
}

function formOf(s: Request): Ask["form"] {
  if (s.method != "POST") return "none";
  if (s.route == "token") return s.form == "none" ? "unread" : s.form == "code" || s.form == "refresh" ? s.form : "bad";
  // No row reads a registration's body. A good one is the table's "none" (the agent's harness sends a good body there).
  if (s.route == "register") return s.form == "none" ? "unread" : s.form == "client" ? "none" : "bad";
  return "none";
}

function request(s: Request): Answer {
  if (s.method != "GET" && s.method != "POST") return outside("method");
  if (s.access == "agent") return outside("access");
  const route = routeOf(s);
  if (!route) return outside("edge");
  const at: Carry = {
    person: s.person,
    access: s.access,
    // A sign-in cookie that does not open counts as none (the table: a value counts only when it opens).
    signin: s.signin == "good" ? "good" : "none",
    member: s.member,
    // The table's "other" (a signed value of another kind) is one of the shared "bad"; its rows take both as one.
    bearer: s.bearer,
    denied: s.denied,
    nonce: s.nonce,
  };
  // `from` and `framed` have no word in the table: no row reads who started the request, or whether a page is a frame's.
  const on: Ask = { host: s.host, route, method: s.method, page: s.page, query: queryOf(s), form: formOf(s) };
  const row = first(s, at, on);
  if (!row) return gap;
  // The approval's POST: the row is the whole exchange. This phase is its first half.
  if (signsCode(row)) return { row: row.id, gives: { forward: "person" } };
  return { row: row.id, gives: { ...answer(row.do as Do), ...kept(row.to as To | undefined) } };
}

// ---------------------------------------------------------------- the callback's end

function signed(s: Signed): Answer {
  const at: Carry = {
    ...NOTHING,
    // A request that is not the callback that proved its sign-in: the table's word is "no sign-in cookie". (The shared
    // word also holds a POST, another host and another path, which the table would give other rows.)
    signin: s.signing ? "good" : "none",
    denied: s.denied,
  };
  // "exchanged": the exchange gave the identity for this sign-in. Another provider's identity, or none, is not that:
  // the table's word for an exchange that gave nothing is "bad" (a code that the provider refuses).
  const on: Ask = {
    host: "shell",
    route: "callback",
    method: "GET",
    page: false,
    query: s.identity == "good" ? "exchanged" : "bad",
    form: "none",
  };
  const row = first(s, at, on);
  if (!row) return gap;
  return { row: row.id, gives: { ...answer(row.do as Do), ...kept(row.to as To | undefined) } };
}

// ---------------------------------------------------------------- what Erga's answer asks

function after(s: After): Answer {
  if (s.ask != "out" && s.ask != "code" && s.ask != "token") return outside("ask");
  // The table's sign-out is any request that Erga answers with "out": no row reads its method or its path.
  if (s.ask == "code" && !(s.method == "POST" && s.authorize && s.grant)) return outside("route");
  if (s.ask == "token" && !(s.method == "POST" && !s.authorize && s.grant && s.end)) return outside("route");
  // The caller that the gate found, as what the request carried: a person is the shell cookie, or Access's proof
  // behind Access; an agent is a good bearer token; a member is the member cookie.
  const at: Carry = {
    ...NOTHING,
    person: s.who == "person" && s.idp == "oidc",
    access: s.who == "person" && s.idp == "access" ? "good" : "none",
    bearer: s.who == "agent" ? "good" : "none",
    member: s.who == "member",
    denied: s.denied,
  };
  const on: Ask = {
    // A host that is not the shell: a document's (situations.ts, concreteAfter).
    host: s.host == "shell" ? "shell" : "content",
    route: s.ask == "out" ? "signout" : s.ask == "code" ? "grant" : "paste",
    method: s.method,
    // The situation does not say whether the request was a page: the table's value for a request that is none.
    page: false,
    query: "none",
    form: "none",
  };
  const row = first(s, at, on);
  if (!row) return gap;
  const d = row.do as Do;
  const reached = "forward" in d ? d.forward : signsCode(row) ? "person" : undefined;
  if (reached != s.who) return outside("caller");
  // The second half of the row: what the gate sets, ends and sends on Erga's ask, and the approval's redirect.
  return { row: row.id, gives: { ...("forward" in d ? {} : answer(d)), ...kept(row.to as To | undefined) } };
}

export const view: View = (s) => {
  if (s.open && s.idp == "access") return outside("deployment");
  return s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
};
