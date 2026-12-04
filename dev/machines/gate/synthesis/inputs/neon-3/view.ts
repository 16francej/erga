// neon-3's table (table.ts), read in the shared vocabulary (../../vocabulary.ts).
//
// The table is one list. Its added event word `on.phase` tells the three ways the gate is asked apart:
//
//   request   phase "entry"; or "resumed" where the platform has read the body (a POST with a `form`)
//   signed    phase "resumed" on the callback, with `on.result`
//   after     phase "after", with `on.afterAsk`
//
// The view makes the table's setup, state and event for a situation, and the first row that fits them answers
// (`rowsFor`, the table's own order). It reads no `when`: where a row's `when` is all that tells it from a later row,
// the row answers by its patterns alone. Those rows are:
//
//   accept.ok                        the ticket's hash is this browser's nonce (but see `nonce` below)
//   oidc.callback.ok.*               the identity is the sign-in's provider's, and has a subject (`identity`)
//   after.code.*, after.token.*      the grant's ID is well formed, the token's end is after now (`grant`, `end`)
//
// Where the view had to choose (each is marked "Choice" below):
//
//   edge       The table has no word for another /_edge/ path. Its "app" is "all other paths", so that is the route.
//   nonce      On accept, a ticket for another nonce than the browser holds (`query: "other"`) is the table's
//              `nonce: "none", hasNonce: true`: the author's harness makes that state as a cookie that is not the
//              ticket's nonce, and makes `nonce: "nonce"` as the nonce that the ticket is for.
//   signed     `signing: false` is the callback with no state cookie that opens (`signin: "none"`). Every identity is
//              `result: "ok"`: the harness calls signedIn() for "ok" only, and what the identity holds is in `when`.
//   after      `who` is the state that the harness makes that caller from. `authorize: false` is the route "app".
//   ends       The nonce and the mark are one browser cookie. A row that sets the mark and ends the nonce ends
//              nothing more; a row that ends the nonce ends both names (the harness reads rows the same way).
//
// What has no shared word and is left out: `do.headers`; the sent "nonce" (content.cross.handoff: a hash in the
// address) and "client" (oauth.register.ok: the client's ID); `says` where it is no error word ("ok", "noop", ...).
//
// What no row reads, so no answer depends on it: `from` (the table's `on.origin` is in no row) and `framed` (the
// table has no word for it; a framed page is a `page`).
import { rowsFor } from "../../../../check.ts";
import type { After, Cookie, Gives, Request, Route, Sent, Setup, Signed } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { type Credential, GATE_ROWS, type GateEvent, type GateRoute, type GateRow, type GateSetup, type GateState } from "./table.ts";

const ROWS: readonly GateRow[] = GATE_ROWS;

/** The one value that the table has no word for: an OAuth client's proof from Cloudflare Access. */
const NO_AGENT_PROOF = "access \"agent\": the table's at.access has no word for an OAuth client's proof";
const NO_ROW = "no row fits";

// ---------------------------------------------------------------- the setup

/** Every shared deployment has the OAuth server and the health report. The table's rows are for any open/idp/site. */
const setupOf = (s: Setup): GateSetup => ({ open: s.open, idp: s.idp, site: s.site, oauth: true, health: true });

// ---------------------------------------------------------------- the words of a request

/** By the paths (ROUTES, and the table's ROUTE_PATHS). Choice: "edge" is the table's "app", its "all other paths". */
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

/** "mismatch" (callback): the table's "bad" is a `state` that is not the cookie's. "other" (accept): a ticket that opens. */
const QUERY: Record<Request["query"], GateEvent["query"]> = {
  none: "none",
  good: "good",
  bad: "bad",
  error: "error",
  mismatch: "bad",
  other: "good",
};

/** The table has one word for a body that does not hold. */
const FORM: Record<Request["form"], GateEvent["form"]> = {
  none: "none",
  code: "code",
  refresh: "refresh",
  "grant?": "bad",
  "type?": "bad",
  client: "register",
  "client?": "bad",
};

/** No row reads `origin`. "site" (another origin of the same site) is not the same origin: "cross". */
const ORIGIN: Record<Request["from"], GateEvent["origin"]> = { none: "none", self: "same", site: "cross", cross: "cross" };

const NOBODY: GateState = {
  person: false,
  member: false,
  shellMember: false,
  bearer: "none",
  denied: false,
  nonce: "none",
  hasNonce: false,
  access: "none",
  signin: "none",
};

// ---------------------------------------------------------------- a situation in the table's words

type Sample = { state: GateState; event: GateEvent };

function request(s: Request & { access: GateState["access"] }): Sample {
  const shell = s.host == "shell";
  // The shared `member` is the cookie that this host reads: the shell's own copy (the table's `shellMember`) or the
  // documents' (`member`). In a same-site deployment the two are one cookie.
  const both = s.site == "same" && s.member;
  // Choice: a ticket that opens, with a nonce cookie that is not the ticket's. See the top.
  const others = s.route == "accept" && s.query == "other" && s.nonce == "nonce";
  return {
    state: {
      person: s.person,
      member: shell ? both : s.member,
      shellMember: shell ? s.member : both,
      bearer: s.bearer,
      denied: s.denied,
      nonce: others ? "none" : s.nonce,
      hasNonce: s.nonce != "none",
      access: s.access,
      signin: s.signin,
    },
    event: {
      host: s.host,
      route: ROUTE[s.route],
      method: s.method == "other" ? "OTHER" : s.method,
      page: s.page,
      query: QUERY[s.query],
      form: FORM[s.form],
      origin: ORIGIN[s.from],
      // The platform has read the body: the table's rows for that are "resumed".
      phase: s.form == "none" ? "entry" : "resumed",
      result: "none",
      afterAsk: "none",
    },
  };
}

/** The callback's request again. Choice: `signing: false` is no state cookie that opens; every identity is "ok". */
const signed = (s: Signed): Sample => ({
  state: { ...NOBODY, denied: s.denied, signin: s.signing ? "good" : "none" },
  event: {
    host: "shell",
    route: "callback",
    method: "GET",
    page: false,
    query: "good",
    form: "none",
    origin: "none",
    phase: "resumed",
    result: "ok",
    afterAsk: "none",
  },
});

/**
 * Choice: the table has no caller, so `who` is the state that makes that caller (a person: the shell cookie, or
 * Access's proof; an agent: a bearer token; a member: a member cookie). Any host but the shell is one row: "content".
 * `authorize: false` is another path ("app"; an authorize request that does not hold gets the same rows). `grant`
 * and `end` are in `when` only.
 */
const after = (s: After): Sample => ({
  state: {
    ...NOBODY,
    person: s.who == "person" && s.idp == "oidc",
    access: s.who == "person" && s.idp == "access" ? "good" : "none",
    bearer: s.who == "agent" ? "good" : "none",
    member: s.who == "member",
    denied: s.denied,
  },
  event: {
    host: s.host == "shell" ? "shell" : "content",
    route: s.authorize ? "authorize" : "app",
    method: s.method,
    page: false,
    query: s.authorize ? "good" : "none",
    form: "none",
    origin: ORIGIN[s.from],
    phase: "after",
    result: "none",
    afterAsk: s.ask,
  },
});

// ---------------------------------------------------------------- a row in the shared words

const COOKIE: Partial<Record<Credential, Cookie>> = {
  shell: "shell",
  member: "member",
  "shell-member": "member",
  "sign-in": "sign-in",
  nonce: "nonce",
  mark: "mark",
};
const SENT: Partial<Record<Credential, Sent>> = { ticket: "ticket", code: "code", token: "token", refresh: "refresh" };
const GOES: Record<NonNullable<NonNullable<GateRow["do"]>["goes"]>, NonNullable<Gives["goes"]>> = {
  idp: "idp",
  "sign-in": "sign-in",
  chooser: "sign-in",
  vouch: "vouch",
  accept: "accept",
  content: "back",
  // The table's "shell" is the sign-in's local `next` (oidc.callback.ok.*).
  shell: "return",
  client: "client",
};

const named = <T>(words: Partial<Record<Credential, T>>, list: readonly Credential[] | undefined): T[] => [
  ...new Set((list ?? []).flatMap((c) => (words[c] ? [words[c]] : []))),
];

function gives(row: GateRow): Gives {
  const d = row.do ?? {};
  const sets = named(COOKIE, row.to?.sets);
  let ends = named(COOKIE, row.to?.ends);
  // Choice: the nonce and the mark are one browser cookie. See the top.
  if (sets.includes("mark")) ends = ends.filter((c) => c != "nonce");
  else if (ends.includes("nonce") && !ends.includes("mark")) ends.push("mark");
  const sends = named(SENT, row.to?.sends);
  // An error word only: the table also names its good answers ("ok", "metadata", "tokens", "noop", "out", "token").
  const says = d.says && ((d.status ?? 0) >= 400 || d.says == "access_denied") ? d.says : undefined;
  return {
    ...(d.forward ? { forward: d.forward } : {}),
    ...(d.status != null ? { status: d.status } : {}),
    ...(d.ask ? { ask: d.ask == "body" ? ("body" as const) : ("exchange" as const) } : {}),
    ...(d.goes ? { goes: GOES[d.goes] } : {}),
    ...(sets.length ? { sets } : {}),
    ...(ends.length ? { ends } : {}),
    ...(sends.length ? { sends } : {}),
    ...(says ? { says } : {}),
  };
}

// ---------------------------------------------------------------- the view

export const view: View = (s): Answer => {
  let sample: Sample;
  if (s.phase == "request") {
    if (s.access == "agent") return { none: "outside", why: NO_AGENT_PROOF };
    sample = request({ ...s, access: s.access });
  } else sample = s.phase == "signed" ? signed(s) : after(s);
  const [row] = rowsFor(ROWS, sample.state, sample.event, setupOf(s));
  return row ? { row: row.id, gives: gives(row) } : { none: "gap", why: NO_ROW };
};
