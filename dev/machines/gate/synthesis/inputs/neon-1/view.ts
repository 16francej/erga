// The view of neon-1's table (inputs/neon-1/table.ts): its answer to a situation, in the shared vocabulary.
//
// The table has two lists. GATE_ROWS answers a request, and also the sign-in's end: the callback again, with the
// exchange's result in `on.io`. AFTER_ROWS answers what Erga's answer asks. The author's harness (properties.ts in
// the author's folder: `runRealGate`, `checkAfterConformance`) says what each word means; the choices below follow it.
//
// Where the table's words differ from the shared ones:
//   setup     the table has two more keys, `oauth` and `health`: both true here (every shared deployment has both).
//             Its deployments have no open one behind Access: outside
//   person    behind Access the table's "person" is Access's proof, and a shell cookie is no value there
//   access    "bad" is no value (the table: an invalid proof counts as none); "agent" has no word: outside
//   signIn    the state cookie that opens; "bad" is no value
//   route     "device-page" is the table's "device-verify"; "edge" (any other /_edge/ path) is its "app"
//   query     the table has none, good and bad. The callback's "error" is its "bad". The callback's "mismatch" and the
//             accept's "other" are its "good" with a `when` that does not hold (see UNMET)
//   form      "none" on a POST to the token endpoint or the registration is "unread"; "type?" and "client?" are "bad";
//             "grant?" is "grant-code" with a `when` that does not hold (the table's "grant-refresh" rows say the same)
//   from      the table's `origin`: none, same-origin (self), same-site (site), cross-site (cross)
//   framed    the table has no word for a frame's document: not read
//   denied    the table's `denied` for a request and for the sign-in's end; the after rows have no deny word: not read
//   io        "none" for a request. For the sign-in's end: "ok" where the platform names a person, "bad" where the
//             identity has no subject (the table's word for an exchange that gave nobody)
//   goes      "chooser" is "sign-in"; "return" is "back" on the accept host (the document) and "return" elsewhere
//   ends      the table's "nonce" is the cookie that holds the nonce or the mark: ending it ends both
//   sends     "token-header" is "token"; "client" and "metadata" are no signed value and have no shared word
//   says      the gate's own error words where the table's word is one of them; the after rows' "ignore", "clear" and
//             "token" name what the gate does, not a word that a client reads, and are left out

import { rowsFor } from "../../../../check.ts";
import type { After, Asked, Cookie, Gives, Request, Route, Sent, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import {
  AFTER_ROWS,
  type AfterEvent,
  type AfterRow,
  type AfterState,
  GATE_ROWS,
  type GateEvent,
  type GateRoute,
  type GateRow,
  type GateSetup,
  type GateState,
} from "./table.ts";

type TableRow = GateRow | AfterRow;

const NO_DEPLOYMENT: Answer = { none: "outside", why: "no open deployment behind Access" };
const NO_AGENT_PROOF: Answer = { none: "outside", why: "no word for an Access OAuth client's proof" };

/** The table's deployment, or none: its deployments behind Access are all members only (REPORT.md 1.3, ALL_SETUPS). */
const setupOf = (s: Situation): GateSetup | null =>
  s.open && s.idp == "access" ? null : { open: s.open, idp: s.idp, site: s.site, oauth: true, health: true };

const ROUTE: Record<Route, GateRoute> = {
  health: "health",
  metadata: "metadata",
  register: "register",
  token: "token",
  authorize: "authorize",
  device: "device",
  "device-page": "device-verify",
  public: "public",
  app: "app",
  "sign-in": "sign-in",
  callback: "callback",
  vouch: "vouch",
  accept: "accept",
  "sign-out": "sign-out",
  edge: "app",
};
const QUERY: Record<Asked["query"], GateEvent["query"]> = {
  none: "none",
  good: "good",
  bad: "bad",
  error: "bad",
  mismatch: "good",
  other: "good",
};
const FORM: Record<Exclude<Asked["form"], "none">, GateEvent["form"]> = {
  code: "grant-code",
  refresh: "grant-refresh",
  "grant?": "grant-code",
  "type?": "bad",
  client: "register",
  "client?": "bad",
};
const ORIGIN: Record<Asked["from"], GateEvent["origin"]> = { none: "none", self: "same-origin", site: "same-site", cross: "cross-site" };

/**
 * A row's `when` is prose, and the view does not read it. But where the shared situation carries the very fact that
 * a `when` states and says that it does not hold, the row does not answer and the next row that fits does. (The
 * author's samples carry the same facts: `matchWhen`, `goodGrant`.) A `when` row that is not here answers wherever
 * its patterns fit: `token.refresh.ok`.
 */
const noState = (s: Situation) => s.phase == "request" && s.route == "callback" && s.query == "none";
const UNMET: Record<string, (s: Situation) => boolean> = {
  // "query state matches the sign-in cookie state": the address has no `state` at all, so it is not the cookie's.
  "callback.cancel.open": noState,
  "callback.cancel.sso": noState,
  // The grant does not hold (the harness: another verifier, another client).
  "token.code.ok": (s) => s.phase == "request" && s.form == "grant?",
  // The `state` is not the cookie's (the harness: state=wrong-state).
  "callback.ask": (s) => s.phase == "request" && s.query == "mismatch",
  // Another provider's identity (the harness: p=other-idp).
  "callback.ok": (s) => s.phase == "signed" && s.identity == "other",
  // The ticket is for another nonce than this browser holds (the harness: another nonce cookie).
  "accept.ok": (s) => s.phase == "request" && s.query == "other",
  // "grant ID is valid"; "grant ID is valid and requested end > now": the shared `grant` and `end`.
  "after.code": (s) => s.phase == "after" && !s.grant,
  "after.token": (s) => s.phase == "after" && !(s.grant && s.end),
};

const GOES = {
  idp: "idp",
  "sign-in": "sign-in",
  chooser: "sign-in",
  return: "return",
  vouch: "vouch",
  accept: "accept",
  client: "client",
} as const;
const SAYS: Record<string, string | undefined> = {
  "invalid-token": "invalid_token",
  "invalid-grant": "invalid_grant",
  "unsupported-grant": "unsupported_grant_type",
  "invalid-client-metadata": "invalid_client_metadata",
  "access-denied": "access_denied",
  ignore: undefined,
  clear: undefined,
  token: undefined,
};
const SENT: Record<string, Sent | undefined> = {
  ticket: "ticket",
  code: "code",
  token: "token",
  refresh: "refresh",
  "token-header": "token",
};

function gives(row: TableRow, s: Situation): Gives {
  const out: Gives = {};
  const d = row.do ?? {};
  const t = row.to ?? {};
  if (d.forward) out.forward = d.forward;
  if (d.status != null) out.status = d.status;
  if (d.ask) out.ask = d.ask == "read-body" ? "body" : "exchange";
  if (d.goes) out.goes = d.goes == "return" && s.phase == "request" && s.host == "accept" ? "back" : GOES[d.goes];
  if (t.sets) out.sets = [...t.sets];
  if (t.ends) out.ends = t.ends.flatMap((c): Cookie[] => (c == "nonce" ? ["nonce", "mark"] : [c]));
  const sends = (t.sends ?? []).flatMap((v) => SENT[v] ?? []);
  if (sends.length) out.sends = sends;
  const says = d.says != null && d.says in SAYS ? SAYS[d.says] : d.says;
  if (says) out.says = says;
  return out;
}

/** The first row that fits, by the table's own order; past a `when` row only where the situation says its `when` does not hold. */
function first(rows: readonly TableRow[], state: unknown, event: unknown, setup: GateSetup, s: Situation): Answer {
  const row = rowsFor(rows, state, event, setup).find((r) => !r.when || !UNMET[r.id]?.(s));
  return row ? { row: row.id, gives: gives(row, s) } : { none: "gap", why: "no row fits" };
}

function request(s: Request): Answer {
  const setup = setupOf(s);
  if (!setup) return NO_DEPLOYMENT;
  if (s.access == "agent") return NO_AGENT_PROOF;
  const state: GateState = {
    person: s.idp == "access" ? s.access == "good" : s.person,
    member: s.member,
    bearer: s.bearer,
    // The harness: `denied` is a deny list that has everyone on it, as the shared situation's is.
    denied: s.denied,
    nonce: s.nonce,
    signIn: s.signin == "good",
  };
  const event: GateEvent = {
    host: s.host,
    route: ROUTE[s.route],
    method: s.method,
    page: s.page,
    query: QUERY[s.query],
    form: s.form != "none" ? FORM[s.form] : s.method == "POST" && (s.route == "token" || s.route == "register") ? "unread" : "none",
    origin: ORIGIN[s.from],
    io: "none",
  };
  return first(GATE_ROWS, state, event, setup, s);
}

/**
 * The sign-in's end: the table's callback rows with `io`. `signing` is the table's `signIn`: a request that did not
 * prove its sign-in is a callback with no state cookie (the situation does not say which part failed; this is the
 * table's one word for it). What the rows do not read here has the harness's base value (no page, no origin).
 */
function signed(s: Signed): Answer {
  const setup = setupOf(s);
  if (!setup) return NO_DEPLOYMENT;
  const state: GateState = { person: false, member: false, bearer: "none", denied: s.denied, nonce: "none", signIn: s.signing };
  const event: GateEvent = {
    host: "shell",
    route: "callback",
    method: "GET",
    page: false,
    query: "good",
    form: "none",
    origin: "none",
    io: s.identity == "bad" ? "bad" : "ok",
  };
  return first(GATE_ROWS, state, event, setup, s);
}

/**
 * What Erga's answer asks. `authorize` is the table's route "authorize" with a query that is good; where it is not,
 * the route is "app" (the rows fit the same with "authorize" and a bad query). A host that is not the shell is a
 * document's: the table has one row for all four.
 */
function after(s: After): Answer {
  const setup = setupOf(s);
  if (!setup) return NO_DEPLOYMENT;
  const state: AfterState = { caller: s.who };
  const event: AfterEvent = {
    host: s.host == "shell" ? "shell" : "content",
    route: s.authorize ? "authorize" : "app",
    method: s.method,
    origin: ORIGIN[s.from],
    ask: s.ask,
    query: "good",
  };
  return first(AFTER_ROWS, state, event, setup, s);
}

export const view: View = (s: Situation) => (s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s));
