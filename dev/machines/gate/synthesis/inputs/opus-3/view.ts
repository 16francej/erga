// opus-3's table in the shared vocabulary: for a situation, the first row of GATE that fits, and what that row gives.
//
// The table has one list of rows and one kind of situation: a deployment (`for`), what the request carries (`at`) and
// the request (`on`). Its three phases are in that one list:
//
//   request   the rows as they are
//   signed    the callback's rows, with `on.idp` "good" or "bad": the provider's answer, after the platform's trade
//   after     two routes of the shell that are a request and Erga's ask in one: `approve` (POST /oauth/authorize,
//             "which Erga approves and the gate turns into a code") and `sign-out` ("Erga's sign-out, which asks the
//             gate to end its cookies"). Four rows answer them: oidc.approve, access.approve, signout, signout.access
//
// A row of those four says the request's part and the ask's part together, so the view takes it apart (`ASKED`):
// the request's part is "on to Erga as the person", the ask's part is the rest.
//
// The table's words that are not the shared ones:
//
//   deployments   six: it has no open deployment behind Access (its harness: "open has no Access")
//   method        GET and POST only
//   at.access     none | good. One that does not verify is "none" (the table's header). It has no agent's proof
//   at.signin     none | good. One that does not open is "none" (the header: a value counts only when it opens)
//   at.denied     the shared word, as it is. Only the shell's rows read it (the vouch reads it with the member copy)
//   on.route      by host. The shell: each kind by its paths, and "app (any other path)", which here takes the device
//                 flow's pages and the gate's own paths that the shell has no kind for (/_edge/accept,
//                 /_edge/sign-out, any other /_edge/ path). The accept host: accept, sign-out, and app for any other
//                 path. Documents, custom domains and other hosts: any path, written "app" (no row reads it there)
//   on.query      callback: "good" needs the state cookie (a state equal to the cookie's). accept: "good" needs this
//                 browser's nonce. sign-in: none (the table has no provider's name)
//   on.form       token: unread, code, refresh, bad. register: good, bad (no word for a body not read yet)
//   on.framed     no word: the table reads who started the request (`from`), not whether the page is a frame's
//   to.ends       "nonce" is the one cookie that holds a nonce or the mark: the shared words end both
//   do.goes       a redirect and a page that goes on are both `goes`, with no status: the view adds none
//
// Trap: the view reads the rows only. It never asks the gate, and it does not read a row's prose.

import { rowsFor } from "../../../../check.ts";
import type { After, Cookie, Gives, Request, Signed } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { type Carry, type Config, GATE, type GateRow, type Req } from "./table.ts";

/** Why the table says nothing of a situation: a short fixed set. */
const WHY = {
  deployment: "deployment: the table has no open deployment behind Access",
  method: "method: the table has GET and POST only",
  agent: "access: the table has no word for an agent's proof from Access",
  register: "form: the table has no word for a registration whose body is not read yet",
  signed: "signed: the table has no one word for a request that is not the callback that proved its sign-in",
  afterHost: "after: the table's two asks are on the shell only",
  afterAsk: "after: the table has no word for this ask (it has two: a code for an approval's POST, and sign-out)",
  afterCaller: "after: under the table this request does not go on to Erga as this caller, so Erga asks nothing",
} as const;
const outside = (why: string): Answer => ({ none: "outside", why });
const GAP: Answer = { none: "gap", why: "no row fits" };

/** The rows that are a request and Erga's ask in one: the request went on to Erga as the person, and Erga asked. */
const ASKED = new Set(["oidc.approve", "access.approve", "signout", "signout.access"]);

const NOTHING: Carry = { person: false, member: false, bearer: "none", denied: false, nonce: "none", signin: "none", access: "none" };

/** The first row that fits: the table's own order (no row of it has a `when`). */
const first = (cfg: Config, carry: Carry, req: Req): GateRow | undefined => rowsFor(GATE as readonly GateRow[], carry, req, cfg)[0];

/** A row's `to` and `do` in the shared words. They are the same words, but for the nonce's cookie. */
function givesOf(row: GateRow): Gives {
  const to = row.to ?? {};
  const d = row.do ?? {};
  const ends = (to.ends ?? []).flatMap((c): Cookie[] => (c == "nonce" ? ["nonce", "mark"] : [c]));
  return {
    ...(d.forward ? { forward: d.forward } : {}),
    ...(d.status != null ? { status: d.status } : {}),
    ...(d.ask ? { ask: d.ask } : {}),
    ...(d.goes ? { goes: d.goes } : {}),
    ...(to.sets?.length ? { sets: [...to.sets] } : {}),
    ...(ends.length ? { ends } : {}),
    ...(to.sends?.length ? { sends: [...to.sends] } : {}),
    ...(d.says ? { says: d.says } : {}),
  };
}

/** A request in the table's words, or why the table has no word for it. */
function requestOf(s: Request): { carry: Carry; req: Req } | string {
  if (s.method != "GET" && s.method != "POST") return WHY.method;
  if (s.access == "agent") return WHY.agent;
  let route: Req["route"] = "app";
  let query: Req["query"] = "none";
  let form: Req["form"] = "none";
  if (s.host == "shell") {
    switch (s.route) {
      case "health":
      case "metadata":
      case "public":
      case "device":
      case "sign-in":
        route = s.route;
        break;
      case "register":
        route = "register";
        if (s.method == "POST") {
          if (s.form == "none") return WHY.register;
          form = s.form == "client" ? "good" : "bad";
        }
        break;
      case "token":
        route = "token";
        // "bad": every body that is no code and no refresh grant that holds.
        if (s.method == "POST") form = s.form == "none" ? "unread" : s.form == "code" || s.form == "refresh" ? s.form : "bad";
        break;
      case "authorize":
        // The table has two kinds for the one path: the consent page (GET) and the person's answer (POST).
        route = s.method == "POST" ? "approve" : "authorize";
        query = s.query == "good" ? "good" : "bad";
        break;
      case "callback":
        route = "callback";
        // The table's "good" is a state equal to the sign-in cookie's: with no cookie that opens, the state is not
        // the cookie's ("mismatch"; oidc.callback.state's comment: "no sign-in cookie, another state"). Its "error"
        // is the provider's, with or without the cookie (its harness asks both). No state at all is its "bad".
        query =
          s.query == "good"
            ? s.signin == "good"
              ? "good"
              : "mismatch"
            : s.query == "error"
              ? "error"
              : s.query == "mismatch"
                ? "mismatch"
                : "bad";
        break;
      case "vouch":
        route = "vouch";
        query = s.query == "good" ? "good" : "bad";
        break;
      // device-page, app, accept, sign-out, edge: "any other path" of the shell. (The table's own `sign-out` of the
      // shell is Erga's sign-out page with its ask: the `after` phase.)
    }
  } else if (s.host == "accept") {
    if (s.route == "accept") {
      route = "accept";
      // "good": a ticket that holds, whose nonce is this browser's nonce cookie.
      query = s.query == "good" && s.nonce == "nonce" ? "good" : "bad";
    } else if (s.route == "sign-out") route = "sign-out";
  }
  const carry: Carry = {
    person: s.person,
    member: s.member,
    bearer: s.bearer,
    denied: s.denied,
    nonce: s.nonce,
    signin: s.signin == "good" ? "good" : "none",
    access: s.access == "good" ? "good" : "none",
  };
  return { carry, req: { host: s.host, route, method: s.method, page: s.page, query, form, from: s.from, idp: "none" } };
}

function request(s: Request): Answer {
  const t = requestOf(s);
  if (typeof t == "string") return outside(t);
  const row = first(s, t.carry, t.req);
  if (!row) return GAP;
  // The request's part of a row that also holds Erga's ask: on to Erga, as the row's person.
  return { row: row.id, gives: ASKED.has(row.id) ? { forward: "person" } : givesOf(row) };
}

function signed(s: Signed): Answer {
  // The table's provider's answer is a value of the callback's request that proved its sign-in (query "good"). Any
  // other request is one of many in the table's words (another route, another query), and the situation does not
  // say which.
  if (!s.signing) return outside(WHY.signed);
  // The table's "good" is an ID token that is right for this sign-in; another provider's, or one with no subject, is
  // not ("bad"). A callback is a page that the browser's address bar starts: the rows read neither.
  const req: Req = {
    host: "shell",
    route: "callback",
    method: "GET",
    page: true,
    query: "good",
    form: "none",
    from: "none",
    idp: s.identity == "good" ? "good" : "bad",
  };
  const row = first(s, { ...NOTHING, signin: "good", denied: s.denied }, req);
  return row ? { row: row.id, gives: givesOf(row) } : GAP;
}

function after(s: After): Answer {
  if (s.host != "shell") return outside(WHY.afterHost);
  // `approve` is a POST by its meaning; `sign-out` is a path, with either method.
  if (!(s.ask == "out" || (s.ask == "code" && s.method == "POST"))) return outside(WHY.afterAsk);
  // The request that the gate found this caller for. A person is the shell cookie's, or behind Access the proof's.
  // (The table does not read the grant's ID or the token's end: its answer is the same with any.)
  const carry: Carry = {
    ...NOTHING,
    person: s.who == "person" && s.idp == "oidc",
    access: s.who == "person" && s.idp == "access" ? "good" : "none",
    member: s.who == "member",
    bearer: s.who == "agent" ? "good" : "none",
    denied: s.denied,
  };
  // `page`: the situation does not say. A POST is none; for a GET of `sign-out` the answer here is the same with
  // either value (the one row that reads it there, oidc.page, does not go on to Erga).
  const req: Req =
    s.ask == "code"
      ? {
          host: "shell",
          route: "approve",
          method: "POST",
          page: false,
          query: s.authorize ? "good" : "bad",
          form: "none",
          from: s.from,
          idp: "none",
        }
      : { host: "shell", route: "sign-out", method: s.method, page: false, query: "none", form: "none", from: s.from, idp: "none" };
  const row = first(s, carry, req);
  if (!row) return GAP;
  // The ask's part of a row: all but the request's going on to Erga. A row that does not go on as this caller (it
  // refuses, or finds another caller) is no row of this situation: under the table Erga never saw the request so.
  const { forward, ...rest } = givesOf(row);
  if (ASKED.has(row.id) ? s.who != "person" : forward != s.who) return outside(WHY.afterCaller);
  return { row: row.id, gives: rest };
}

export const view: View = (s) => {
  if (s.open && s.idp == "access") return outside(WHY.deployment);
  return s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
};
