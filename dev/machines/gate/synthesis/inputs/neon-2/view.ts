// neon-2's table, read in the shared words (../../vocabulary.ts). The table is one list (`GATE`): its first rows are
// what Erga's answer asks (`on.ask`), the callback's end is the callback's rows with `on.io`, the rest are requests.
// The first row that fits answers (`rowsFor`); this file never asks the gate.
//
// A row's condition in words (`when`, a comment) is not read, with one exception (`notHeld`): where the situation
// itself carries the fact that the words state, and says that it does not hold, the row is skipped and the next that
// fits answers.
//
// What each of the table's words means is taken from the author's harness (conformance.ts: `runRealSample`,
// `normalizeAnswer`, `classifyCookies`), which turns the table's samples into real requests.
//
// Where the mapping had to choose:
//
//   for.oauth, for.health   always true: every shared deployment has the OAuth server and the health report.
//   open + Access           outside. The author's deployments are open with the gate's sign-in, and members only with
//                           OIDC or Access (REPORT.md 1.3, and the harness's six setups).
//   access                  the table has a boolean (the mount verified a person's proof). "good" is true; "none" and
//                           "bad" are false; "agent" has no word: outside.
//   query                   callback "mismatch" is the table's "bad" (the harness: a state that is not the cookie's);
//                           callback "none" is the table's "none" ("bad" gives the same rows). So no row with the
//                           `when` "query state matches sign-in cookie state" fits these two by its patterns. accept
//                           "other" is the table's "good" (a ticket that opens, and a document's `back`): only the
//                           `when` of `accept.ok` says that the nonce is the ticket's (`notHeld`).
//   signed                  `identity` good and other are `io: "good"` (a verified identity): only the `when` of
//                           `callback.ok` says "idp matches" (`notHeld`). `identity` bad (no subject) is `io: "bad"`.
//                           `signing: false` does not say what the request is: the table's neutral value, a
//                           callback with no state cookie (`signIn: false`).
//   after                   `who` is the table's state (the harness finds the caller from the request): person is the
//                           shell cookie (OIDC) or Access's proof (Access), agent is a good bearer, member is a member
//                           cookie. `host: other` is a document's host (any host but the shell gives the same row).
//                           `authorize: false` is route app. The table does not read `from`. No pattern reads `grant`
//                           or `end`: only the comment of `after.refuse` says that an invalid grant is refused
//                           (`notHeld`). `ask: none` is outside: in the table `ask: none` means a request, not an
//                           answer of Erga's.
//   to.ends                 the nonce and the mark are one cookie. The harness counts a mark that is set as the nonce
//                           ended; the shared words say only the mark that is set.
//   to.sends                "x-erga-token" is a token. "client-id" has no shared word (it is no signed value): left out.
//   do.says                 only the words that a client reads are kept, as the wire says them. The others ("ok",
//                           "not-found", "unauthorized", "denied", "noop" and so on) say the status again: left out.
import { rowsFor } from "../../../../check.ts";
import type { After, Asked, Gives, Request, Route, Sent, Setup, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import {
  GATE,
  type GateDo,
  type GateEvent,
  type GateForm,
  type GateGoes,
  type GateQuery,
  type GateRoute,
  type GateRow,
  type GateRowId,
  type GateSays,
  type GateSetup,
  type GateState,
  type GateTo,
  type SentName,
} from "./table.ts";

/** The fixed reasons for "outside". */
const OUTSIDE = {
  deployment: "open + Access: not a deployment of the table",
  agent: "access: agent: the table has no word for Access's proof of an OAuth client",
  noAsk: "after, ask: none: in the table `ask: none` is a request, not an answer of Erga's",
} as const;

/** Shared route -> the table's. The device flow's pages are "app" in the table; "edge" is its "edge-other". */
const ROUTE: Record<Route, GateRoute> = {
  health: "health",
  metadata: "metadata",
  register: "register",
  token: "token",
  authorize: "authorize",
  device: "device",
  "device-page": "app",
  public: "public",
  app: "app",
  "sign-in": "sign-in",
  callback: "callback",
  vouch: "vouch",
  accept: "accept",
  "sign-out": "sign-out",
  edge: "edge-other",
};

const QUERY: Record<Asked["query"], GateQuery> = {
  none: "none",
  good: "good",
  bad: "bad",
  error: "idp-error",
  mismatch: "bad",
  other: "good",
};

/** "none" (the platform has not read the body) is the table's "unread", which is also its value where no body is read. */
const FORM: Record<Asked["form"], GateForm> = {
  none: "unread",
  code: "auth-code",
  refresh: "refresh",
  "grant?": "bad",
  "type?": "unsupported-grant",
  client: "good",
  "client?": "bad",
};

const GOES: Record<GateGoes, NonNullable<Gives["goes"]>> = {
  idp: "idp",
  "sign-in": "sign-in",
  return: "return",
  "chooser-canceled": "sign-in",
  vouch: "vouch",
  accept: "accept",
  content: "back",
  "redirect-uri": "client",
  "redirect-uri-denied": "client",
};

const SENDS: Record<SentName, Sent | null> = {
  ticket: "ticket",
  code: "code",
  token: "token",
  refresh: "refresh",
  "x-erga-token": "token",
  "client-id": null,
};

const SAYS: Partial<Record<GateSays, string>> = {
  "invalid-client-metadata": "invalid_client_metadata",
  "invalid-grant": "invalid_grant",
  "unsupported-grant-type": "unsupported_grant_type",
  "access-denied": "access_denied",
  "unsupported-browser": "unsupported",
};

const setupOf = (s: Setup): GateSetup => ({ open: s.open, idp: s.idp, site: s.site, oauth: true, health: true });

/** The harness's base sample: a request that carries nothing, GET /documents on the shell. */
const NOTHING: GateState = { person: false, member: false, bearer: "none", denied: false, nonce: "none", signIn: false, access: false };
const PLAIN: GateEvent = {
  host: "shell",
  route: "app",
  method: "GET",
  page: false,
  framed: false,
  query: "none",
  form: "unread",
  io: "none",
  ask: "none",
};

function request(s: Request): { state: GateState; event: GateEvent } {
  return {
    state: {
      person: s.person,
      member: s.member,
      bearer: s.bearer,
      denied: s.denied,
      nonce: s.nonce,
      signIn: s.signin == "good",
      access: s.access == "good",
    },
    event: {
      ...PLAIN,
      host: s.host,
      route: ROUTE[s.route],
      method: s.method == "other" ? "OTHER" : s.method,
      page: s.page,
      framed: s.framed,
      query: QUERY[s.query],
      form: FORM[s.form],
    },
  };
}

/** The callback again, with what the exchange gave (`io`). */
function signed(s: Signed): { state: GateState; event: GateEvent } {
  return {
    state: { ...NOTHING, signIn: s.signing, denied: s.denied },
    event: { ...PLAIN, route: "callback", query: "good", io: s.identity == "bad" ? "bad" : "good" },
  };
}

function after(s: After): { state: GateState; event: GateEvent } {
  const state: GateState =
    s.who == "agent"
      ? { ...NOTHING, bearer: "good" }
      : s.who == "member"
        ? { ...NOTHING, member: true }
        : s.who == "person"
          ? s.idp == "access"
            ? { ...NOTHING, access: true }
            : { ...NOTHING, person: true }
          : NOTHING;
  return {
    state: { ...state, denied: s.denied },
    event: {
      ...PLAIN,
      host: s.host == "shell" ? "shell" : "content",
      route: s.authorize ? "authorize" : "app",
      method: s.method,
      query: s.authorize ? "good" : "none",
      ask: s.ask,
    },
  };
}

/** What a row gives, in the shared words. A hand-off's page (`hop`) keeps its status 200 and says where it goes. */
function givesOf(row: GateRow): Gives {
  const d: GateDo = row.do ?? {};
  const t: GateTo = row.to ?? {};
  if (d.ask) return { ask: d.ask };
  const sets = [...(t.sets ?? [])];
  const ends = (t.ends ?? []).filter((name) => !(name == "nonce" && sets.includes("mark")));
  const sends = (t.sends ?? []).flatMap((name) => SENDS[name] ?? []);
  const says = d.goes == "redirect-uri-denied" ? "access_denied" : d.says ? SAYS[d.says] : undefined;
  return {
    ...(d.forward ? { forward: d.forward } : {}),
    ...(d.status != null ? { status: d.status } : {}),
    ...(d.goes ? { goes: GOES[d.goes] } : {}),
    ...(sets.length ? { sets } : {}),
    ...(ends.length ? { ends } : {}),
    ...(sends.length ? { sends } : {}),
    ...(says ? { says } : {}),
  };
}

const NONE: readonly GateRowId[] = [];
/**
 * The rows whose condition in words the situation says does not hold:
 *
 *   accept.ok        `when`: "sha256(nonce cookie) matches ticket hash". Query "other": the ticket is another nonce's.
 *   callback.ok      `when`: "... and idp matches". Identity "other": another provider's.
 *   after.code.*,    no `when`; the comment of `after.refuse`, the next row that fits, says: "invalid grant ... is
 *   after.token.*    refused silently". `grant: false`: the grant's ID is malformed; for a token also `end: false`.
 *
 * (`callback.denied` has the `when` "query state matches sign-in cookie state", which says nothing of the provider:
 * it is not skipped for identity "other". A "deny" needs no grant: `grant` says nothing of it.)
 */
function notHeld(s: Situation): readonly GateRowId[] {
  if (s.phase == "request") return s.route == "accept" && s.query == "other" ? ["accept.ok"] : NONE;
  if (s.phase == "signed") return s.identity == "other" ? ["callback.ok"] : NONE;
  if (s.ask == "code" && !s.grant) return ["after.code.oidc", "after.code.access"];
  if (s.ask == "token" && (!s.grant || !s.end)) return ["after.token.oidc", "after.token.access"];
  return NONE;
}

export const view: View = (s): Answer => {
  if (s.open && s.idp == "access") return { none: "outside", why: OUTSIDE.deployment };
  if (s.phase == "request" && s.access == "agent") return { none: "outside", why: OUTSIDE.agent };
  if (s.phase == "after" && s.ask == "none") return { none: "outside", why: OUTSIDE.noAsk };
  const { state, event } = s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s);
  const out = notHeld(s);
  const rows: readonly GateRow[] = out.length ? GATE.filter((r) => !out.includes(r.id)) : GATE;
  const row: GateRow | undefined = rowsFor(rows, state, event, setupOf(s))[0];
  if (!row) return { none: "gap", why: `no row for a ${s.phase}` };
  return { row: row.id, gives: givesOf(row) };
};
