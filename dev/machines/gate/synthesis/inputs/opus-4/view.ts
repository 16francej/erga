// The view of the table "opus-4" (table.ts): its answer to a shared situation, in the shared words.
//
// The table has one list of rows, GATE. Its `for` is the deployment, its `at` is what the request carries, its `on` is
// the request. It folds the two later phases into `on`: `answer` is what the code's exchange gave (the shared phase
// "signed"), and `asks` is what Erga's answer asks (the shared phase "after"). The first row that fits answers
// (`rowsFor`); this file only says a situation in the table's words, and the row's answer in the shared words.
//
// How the words map (each choice is marked "Choice:"):
//
//   deployment  the same three keys. The table's setups have no open deployment behind Access: outside.
//   carried     person, member, bearer, denied, nonce: the same (`denied` has the same reach in both: the person of
//               the proof, of a member cookie, of a ticket, of a grant). signin: true for "good". access: none, good,
//               bad the same; "agent" has no word: outside.
//   host        the same five words.
//   route       public -> "open". device-page -> "app" (the table's "device" is /oauth/device_authorization and its
//               poll only). Any route of a custom or other host -> "public". Else the same word.
//   method      GET and POST. HEAD, OPTIONS and any other: outside.
//   page        the same. `framed` and `from`: the table has no word for them, so its answer does not depend on them.
//   query       callback: mismatch -> "stray", none -> "bad", and good or error with no state cookie that opens ->
//               "stray" (the table's good and error are "this browser's sign-in"). accept: other -> "stray", and good
//               with no nonce in the browser -> "stray" (the table's good is "a nonce this browser holds").
//   form        grant? and type? -> "bad". client -> "good". client? -> "bad".
//   answers     signin -> sign-in. A "return" on the accept host -> back (the document). ask form -> body. An ended
//               nonce -> the nonce and the mark (the table: "one cookie"). The sent "client" has no shared word.

import { rowsFor } from "../../../../check.ts";
import type { After, Asked, Cookie, Gives, Request, Sent, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { type Carried, GATE, type GateRow, type Request as On, type Setup } from "./table.ts";

/** Why the table says nothing of a situation. */
const WHY = {
  setup: "an open deployment behind Access: the table's setups leave it out",
  agent: "Access's proof for an OAuth client (access: agent): the table has no word for it",
  method: "a method that is not GET or POST: the table has no word for it",
  signing: "the sign-in's end on a request that did not prove the sign-in: the table has no word for it",
  identity: "another provider's identity at the sign-in's end: the table has no word for it",
  ask: "an ask that is none of the table's four, or that has a grant or an end that does not hold: the table has no word for it",
  caller: "the table does not send this request on to Erga as this caller, so there is no answer of Erga's to ask",
} as const;
const outside = (why: string): Answer => ({ none: "outside", why });
const NO_ROW = "no row fits";

const NOTHING: Carried = { person: false, member: false, bearer: "none", denied: false, nonce: "none", signin: false, access: "none" };

const setupOf = (s: Situation): Setup => ({ open: s.open, idp: s.idp, site: s.site });
/** The table's first row for a situation in its own words. */
const first = (setup: Setup, at: Carried, on: On): GateRow | undefined => rowsFor(GATE as readonly GateRow[], at, on, setup)[0];

// ---------------------------------------------------------------- the request, in the table's words

function routeOf(s: Asked): On["route"] {
  // The table: "public (any path of a custom or other host)".
  if (s.host == "custom" || s.host == "other") return "public";
  // The table: "open (files that are everyone's: /llms.txt, the bridge's installer)".
  if (s.route == "public") return "open";
  // /oauth/device and /oauth/device/done are not the table's "device": they are "any other path", its "app".
  if (s.route == "device-page") return "app";
  // The table's health path is the shell's. (No row reads the route on a document's host or on the accept host,
  // except for the gate's own paths.)
  if (s.route == "health" && s.host != "shell") return "app";
  // Choice: the table's "health" is "/api/health, where the deployment names it", and every shared deployment names
  // it, the open ones too. The table's own open deployments name none: its row `health` is for members only, so in an
  // open deployment the path gets the row for anyone else there (shell.open).
  return s.route;
}

function queryOf(s: Request): On["query"] {
  const q = s.query;
  if (s.route == "callback") {
    // The table's "bad" is a callback with no state.
    if (q == "none") return "bad";
    if (q == "mismatch") return "stray";
    // The table's "good" and "error" are a state that is this browser's sign-in: with no state cookie that opens, a
    // state is a stray one.
    return s.signin == "good" && (q == "good" || q == "error") ? q : "stray";
  }
  if (s.route == "accept") {
    if (q == "bad") return "bad";
    // The shared "good" is a ticket for the nonce; the table's "good" also says that this browser holds that nonce.
    return q == "good" && s.nonce == "nonce" ? "good" : "stray";
  }
  return q == "good" || q == "bad" ? q : "none";
}

const FORMS: Record<Asked["form"], On["form"]> = {
  none: "none",
  code: "code",
  refresh: "refresh",
  "grant?": "bad",
  "type?": "bad",
  client: "good",
  "client?": "bad",
};

// ---------------------------------------------------------------- a row's answer, in the shared words

function givesOf(row: GateRow, host: On["host"]): Gives {
  const d = row.do;
  const t = row.to ?? {};
  const g: Gives = {};
  if (d && "forward" in d) g.forward = d.forward;
  else if (d && "ask" in d) g.ask = d.ask == "form" ? "body" : "exchange";
  else if (d) {
    // (The table writes 302 for a redirect and for a hand-off's page that goes on by itself.)
    g.status = d.status;
    // The table's "return" is "the address the flow started at": after the accept that is the document, the shared "back".
    if (d.goes) g.goes = d.goes == "signin" ? "sign-in" : d.goes == "return" && host == "accept" ? "back" : d.goes;
    if (d.says) g.says = d.says;
  }
  const sets: Cookie[] = [...(t.sets ?? [])];
  // The table: "`nonce` and `mark` are one cookie". The end of that cookie is the end of both shared names.
  const ends = [...new Set((t.ends ?? []).flatMap((c): Cookie[] => (c == "nonce" || c == "mark" ? ["nonce", "mark"] : [c])))];
  // "client" (a registration's client_id) is no signed value of the shared words: left out.
  const sends = (t.sends ?? []).filter((v): v is Sent => v != "client");
  if (sets.length) g.sets = sets;
  if (ends.length) g.ends = ends;
  if (sends.length) g.sends = sends;
  return g;
}

// ---------------------------------------------------------------- the three phases

function request(s: Request): Answer {
  if (s.access == "agent") return outside(WHY.agent);
  if (s.method != "GET" && s.method != "POST") return outside(WHY.method);
  const at: Carried = {
    person: s.person,
    member: s.member,
    bearer: s.bearer,
    denied: s.denied,
    nonce: s.nonce,
    signin: s.signin == "good",
    access: s.access,
  };
  const on: On = {
    host: s.host,
    route: routeOf(s),
    method: s.method,
    page: s.page,
    query: queryOf(s),
    form: FORMS[s.form],
    answer: "none",
    asks: "none",
  };
  const row = first(setupOf(s), at, on);
  return row ? { row: row.id, gives: givesOf(row, on.host) } : { none: "gap", why: NO_ROW };
}

/** The table's `on.answer`: the callback again (its state is this browser's sign-in, with a code), and what the exchange gave. */
function signed(s: Signed): Answer {
  // The table's `answer` is a value of the callback that proved its sign-in, and of no other request.
  if (!s.signing) return outside(WHY.signing);
  if (s.identity == "other") return outside(WHY.identity);
  const at: Carried = { ...NOTHING, signin: true, denied: s.denied };
  const on: On = {
    host: "shell",
    route: "callback",
    method: "GET",
    // The shared words don't say; no row of the callback reads it. The callback is a page that comes back from the provider.
    page: true,
    query: "good",
    form: "none",
    // Choice: an identity with no subject is the table's "bad" ("nothing": the exchange gave nobody).
    answer: s.identity == "good" ? "good" : "bad",
    asks: "none",
  };
  const row = first(setupOf(s), at, on);
  return row ? { row: row.id, gives: givesOf(row, on.host) } : { none: "gap", why: NO_ROW };
}

/**
 * The table's `on.asks`. A row there says the whole answer to a request whose answer from Erga asks something: the
 * forward, and what the gate then signs or ends. The shared phase is only the second half. So: the request with no
 * ask must go on to Erga as the situation's caller (else the table has no such answer of Erga's), and the row with
 * the ask, less its forward, is what the gate does after.
 */
function after(s: After): Answer {
  if (s.ask == "bad") return outside(WHY.ask);
  // Choice: the table's "code" and "token" are asks that hold. One with a grant's ID that is not well formed, or a
  // token's end that is past, has no word.
  if ((s.ask == "code" || s.ask == "token") && !s.grant) return outside(WHY.ask);
  if (s.ask == "token" && !s.end) return outside(WHY.ask);
  const setup = setupOf(s);
  // The caller as what the request carried: a person's proof is the shell cookie, or Access's proof behind Access
  // (the table's `person()`); an agent's is a good token; a member's is the member cookie.
  const at: Carried = {
    ...NOTHING,
    denied: s.denied,
    ...(s.who == "person" ? (s.idp == "access" ? { access: "good" } : { person: true }) : {}),
    ...(s.who == "agent" ? { bearer: "good" } : {}),
    ...(s.who == "member" ? { member: true } : {}),
  };
  const on: On = {
    // The shared "other" host is a document's.
    host: s.host == "shell" ? "shell" : "content",
    // Choice: a request that is not a whole /oauth/authorize is read as the table's "app" (any other path).
    route: s.authorize ? "authorize" : "app",
    method: s.method,
    // The shared words don't say; false keeps the member cookie of a person's page (the row shell.member) out of it.
    page: false,
    query: s.authorize ? "good" : "none",
    form: "none",
    answer: "none",
    asks: "none",
  };
  const before = first(setup, at, on);
  if (!before) return { none: "gap", why: NO_ROW };
  if (!before.do || !("forward" in before.do) || before.do.forward != s.who) return outside(WHY.caller);
  const row = first(setup, at, { ...on, asks: s.ask });
  if (!row) return { none: "gap", why: NO_ROW };
  // The same row with the ask and without: the table does nothing more for this ask.
  if (row.id == before.id) return { row: row.id, gives: {} };
  const { forward: _forward, ...gives } = givesOf(row, on.host);
  return { row: row.id, gives };
}

export const view: View = (s) => {
  // The table: "Open deployments sign in with GitHub or Google: idp oidc". Its six setups have no open one behind Access.
  if (s.open && s.idp == "access") return outside(WHY.setup);
  return s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
};
