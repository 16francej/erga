// The view of neon-4's table (inputs/neon-4/table.ts): its answer to a situation, in the shared vocabulary.
//
// The table is one list of rows. All three phases are in it: a request has `on.after: "none"` and
// `on.idpResult: "none"`; the callback's end is the callback's request with `on.idpResult: "ok" | "error"`; Erga's ask
// is `on.after` other than "none". What each of the table's words means is read from its author's harness
// (properties.ts: runSituation, formatRow, classifyCookies, formatAfterResult).
//
// Where its words differ from the shared ones:
//   setup      the table also has `oauth` and `health`: both true here (vocabulary.ts, Setup). Open + Access is no
//              deployment of the table (its report and its harness list none): outside
//   access     "agent" has no word: outside. `person` is the shell cookie alone, also behind Access
//   route      "edge" is the table's "edge-other". Its "app" is every path that it does not list, also
//              /.well-known/oauth-x
//   method     "other" is "OTHER"
//   query      the table has good | bad | error. A route that reads no query: "good", the value its harness gives such
//              a route. The callback: "mismatch" and "none" are "good" (a `state` that is not the cookie's is the
//              false side of a row's `when`, below). Accept: "other" is "good" (the ticket holds; that it is for this
//              browser's nonce is the row's `when`). Sign-out: "bad", because the table's "good" there is a signed
//              proof of the sign-out, and no request of the shared vocabulary carries one
//   form       the table's `body` is "unread" where the shared form is "none" on a POST to the token endpoint or the
//              registration, else "read". "grant?" is "bad" (the table: expired, bad signature, PKCE, client or
//              redirect mismatch). "type?" is "unsupported-grant". Where there is no form: "good", the harness's value
//   from       the table does not read it, nor `framed`
//   when       a row's `when` is prose, and is not evaluated: the first row that fits by its patterns answers. The one
//              exception is `unheld`: a row whose `when` the situation itself says does not hold is left out, and
//              the next row answers
//
// What a row gives, in the shared words:
//   goes       "chooser" is the chooser, or / where there is none (the harness): "sign-in" in an open deployment,
//              which has a chooser, and "home" in a members-only one. "client-error" is "client". "return" on the
//              accept host is "back" (the harness calls the hop to the document "return"); elsewhere it is "return"
//   cookies    the nonce and the mark are one cookie. The table's "sets mark, ends nonce" is one line that writes the
//              mark: sets mark. Its "ends nonce" with no mark is that cookie ended: ends nonce and mark
//   sends      "client-id" and "nonce-hash" have no shared word: left out
//   status     in the after phase the table's 200 is the harness's word for "the gate sets no status" (Erga's answer
//              stays as it is): left out there
//   says       the error words that a client reads are written the shared way (invalid_grant). The table's other
//              words are its own names for an answer (not-found, hop, ignore-ask), with no shared word: left out

import { rowsFor } from "../../../../check.ts";
import type { After, Cookie, Gives, Request, Sent, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import {
  GATE,
  type GateEvent,
  type GateGoes,
  type GateQuery,
  type GateRow,
  type GateRowId,
  type GateSetup,
  type GateState,
} from "./table.ts";

const OUTSIDE = {
  deployment: { none: "outside", why: "open + Access is no deployment of the table" },
  agent: { none: "outside", why: "no word for an Access OAuth client's proof" },
  noAsk: { none: "outside", why: "no word for an answer of Erga's that asks nothing" },
} as const satisfies Record<string, Answer>;

const GOES: Record<Exclude<GateGoes, "chooser">, NonNullable<Gives["goes"]>> = {
  idp: "idp",
  "sign-in": "sign-in",
  return: "return",
  vouch: "vouch",
  accept: "accept",
  client: "client",
  "client-error": "client",
};
const SAYS: Record<string, string> = {
  "access-denied": "access_denied",
  "invalid-token": "invalid_token",
  "unsupported-browser": "unsupported",
  "invalid-grant": "invalid_grant",
  "unsupported-grant-type": "unsupported_grant_type",
  "invalid-client-metadata": "invalid_client_metadata",
  "invalid-request": "invalid_request",
};
const FORM: Record<Request["form"], GateEvent["form"]> = {
  none: "good",
  code: "auth-code",
  refresh: "refresh",
  "grant?": "bad",
  "type?": "unsupported-grant",
  client: "good",
  "client?": "bad",
};
const SENT: readonly string[] = ["ticket", "code", "token", "refresh"];

/** What a row gives, in the shared words. */
function gives(row: GateRow, s: Situation, event: GateEvent): Gives {
  const out: Gives = {};
  const d = row.do;
  if (d && "forward" in d) out.forward = d.forward;
  if (d && "ask" in d) out.ask = d.ask == "read-body" ? "body" : "exchange";
  if (d && "status" in d) {
    if (s.phase != "after" || d.status != 200) out.status = d.status;
    if (d.goes == "chooser") out.goes = s.open ? "sign-in" : "home";
    else if (d.goes) out.goes = d.goes == "return" && event.host == "accept" ? "back" : GOES[d.goes];
    const says = d.says && SAYS[d.says];
    if (says) out.says = says;
  }
  const sets: Cookie[] = [...(row.to?.sets ?? [])];
  let ends: Cookie[] = [...(row.to?.ends ?? [])];
  if (sets.includes("mark")) ends = ends.filter((c) => c != "nonce");
  else if (ends.includes("nonce")) ends.push("mark");
  const sends = (row.to?.sends ?? []).filter((x) => SENT.includes(x)) as Sent[];
  if (sets.length) out.sets = sets;
  if (ends.length) out.ends = ends;
  if (sends.length) out.sends = sends;
  return out;
}

/**
 * The rows whose condition the situation itself says does not hold. For each, the next row that fits is the table's
 * own row for that case.
 *
 *   accept.ticket.ok        `when`: the nonce cookie is the ticket's. Not so: the accept's query is "other"
 *   oidc.callback.exchange  `when`: the query's state is the state cookie's. Not so: "mismatch", "none"
 *   oidc.callback.ok        `when`: the identity's provider is the sign-in's. Not so: the identity is "other"
 *   after.token.*           `when`: the grant's ID is well formed and the end is after now. Not so: `grant` or `end`
 *                           is false
 *   after.code.*            no `when`, but the next row's comment (after.ignore) says that a bad grant is ignored, and
 *                           the harness's code ask carries a grant's ID ("code grant1"; its deny ask carries none)
 */
function unheld(s: Situation): readonly GateRowId[] {
  if (s.phase == "request") {
    if (s.route == "accept" && s.query == "other") return ["accept.ticket.ok"];
    if (s.route == "callback" && (s.query == "mismatch" || s.query == "none")) return ["oidc.callback.exchange"];
  }
  if (s.phase == "signed" && s.identity == "other") return ["oidc.callback.ok"];
  if (s.phase == "after" && s.ask == "token" && !(s.grant && s.end)) return ["after.token.oidc", "after.token.access"];
  if (s.phase == "after" && s.ask == "code" && !s.grant) return ["after.code.oidc", "after.code.access"];
  return [];
}

function first(s: Situation, state: GateState, event: GateEvent): Answer {
  const setup: GateSetup = { open: s.open, idp: s.idp, site: s.site, oauth: true, health: true };
  const out: readonly string[] = unheld(s);
  const rows: readonly GateRow[] = out.length ? GATE.filter((r) => !out.includes(r.id)) : GATE;
  const [row] = rowsFor(rows, state, event, setup);
  return row ? { row: row.id, gives: gives(row, s, event) } : { none: "gap", why: "no row fits" };
}

function queryOf(s: Request): GateQuery {
  if (s.route == "sign-out") return "bad";
  if (s.route == "callback") return s.query == "error" ? "error" : "good";
  return s.query == "bad" ? "bad" : "good";
}

function request(s: Request): Answer {
  if (s.access == "agent") return OUTSIDE.agent;
  const posted = s.method == "POST" && (s.route == "token" || s.route == "register");
  return first(
    s,
    { person: s.person, member: s.member, bearer: s.bearer, denied: s.denied, nonce: s.nonce, signIn: s.signin, access: s.access },
    {
      host: s.host,
      route: s.route == "edge" ? "edge-other" : s.route,
      method: s.method == "other" ? "OTHER" : s.method,
      page: s.page,
      query: queryOf(s),
      form: FORM[s.form],
      body: posted && s.form == "none" ? "unread" : "read",
      idpResult: "none",
      after: "none",
    }
  );
}

/**
 * The callback's end is the callback's request again, with the exchange's outcome. A request that is no longer the one
 * that proved its sign-in: the table's nearest word is a callback with no state cookie (`signIn: "none"`), which is one
 * of the ways for it not to be (the shared word does not say which). An identity with no subject is the table's
 * "error" (the exchange gave no identity that holds). Another provider's identity is "ok": that the provider is the
 * sign-in's is a row's `when` (`unheld`). The rest of the request is the table's neutral values (no other cookie, no
 * page).
 */
const signed = (s: Signed): Answer =>
  first(
    s,
    { person: false, member: false, bearer: "none", denied: s.denied, nonce: "none", signIn: s.signing ? "good" : "none", access: "none" },
    {
      host: "shell",
      route: "callback",
      method: "GET",
      page: false,
      query: "good",
      form: "good",
      body: "read",
      idpResult: s.identity == "bad" ? "error" : "ok",
      after: "none",
    }
  );

/**
 * Erga's ask. The caller is the table's state, as its harness makes a caller from a state: an agent is a bearer token
 * that opens; a person is the shell cookie (OIDC) or Access's proof (Access); a member is the member cookie. The shared
 * "other" host is a document's (all hosts but the shell have one row). A request that is not a whole authorization
 * request is the table's "app" route (its rows give the same for /oauth/authorize with a bad query). The table has no
 * word for a grant's ID or a token's end: those are a row's `when` (`unheld`).
 */
function after(s: After): Answer {
  if (s.ask == "none") return OUTSIDE.noAsk;
  const person = s.who == "person";
  return first(
    s,
    {
      person: person && s.idp == "oidc",
      member: s.who == "member",
      bearer: s.who == "agent" ? "good" : "none",
      denied: s.denied,
      nonce: "none",
      signIn: "none",
      access: person && s.idp == "access" ? "good" : "none",
    },
    {
      host: s.host == "shell" ? "shell" : "content",
      route: s.authorize ? "authorize" : "app",
      method: s.method,
      page: false,
      query: "good",
      form: "good",
      body: "read",
      idpResult: "none",
      after: s.ask,
    }
  );
}

export const view: View = (s: Situation) =>
  s.open && s.idp == "access" ? OUTSIDE.deployment : s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
