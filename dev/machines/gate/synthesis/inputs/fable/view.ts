// The ninth input's view: the earlier design's table (inputs/fable/table.ts), read in the shared vocabulary.
//
// Its words are close to the shared ones. Where they differ:
//   person    behind Access the table's "person" is Access's proof, and a shell cookie is no value there
//   access    "bad" is no value (the table: "a value that does not open is no value"); "agent" has no word: outside
//   route     the device flow's pages and every other path are "any"
//   method    HEAD is "other" (the table: every other method)
//   query     the callback's state cookie is part of the table's `query`
//   form      "type?" is the table's "other"
//   from      the table does not read it

import { rowsFor } from "../../../../check.ts";
import type { After, Cookie, Gives, Request, Sent, Signed, Situation } from "../../vocabulary.ts";
import type { Answer, View } from "../view.ts";
import { AFTER, GATE, type Rule, SIGNED } from "./table.ts";

type AnyRule = { id: string; to?: Rule["to"]; do?: Rule["do"] };

const GOES = {
  issuer: "idp",
  "sign-in": "sign-in",
  vouch: "vouch",
  accept: "accept",
  back: "back",
  next: "return",
  home: "home",
  app: "client",
} as const;

function gives(row: AnyRule): Gives {
  const out: Gives = {};
  if (row.do?.forward) out.forward = row.do.forward;
  if (row.do?.status != null) out.status = row.do.status;
  if (row.do?.ask) out.ask = row.do.ask;
  if (row.do?.goes) out.goes = GOES[row.do.goes];
  if (row.do?.says) out.says = row.do.says;
  if (row.to?.sets) out.sets = [...row.to.sets] as Cookie[];
  if (row.to?.ends) out.ends = [...row.to.ends] as Cookie[];
  if (row.to?.sends) out.sends = row.to.sends.filter((s) => s != "wire") as Sent[];
  return out;
}

const first = (rows: readonly AnyRule[], state: unknown, event: unknown, setup: unknown): Answer => {
  const [row] = rowsFor(rows as never, state, event, setup) as AnyRule[];
  return row ? { row: row.id, gives: gives(row) } : { none: "gap", why: "no row fits" };
};

function request(s: Request): Answer {
  if (s.access == "agent") return { none: "outside", why: "no word for an Access OAuth client's proof" };
  const setup = { open: s.open, idp: s.idp, site: s.site };
  const state = {
    bearer: s.bearer,
    person: s.idp == "access" ? s.access == "good" : s.person,
    denied: s.denied,
    member: s.member,
    nonce: s.nonce,
  };
  const query =
    s.route == "callback"
      ? s.signin == "good" && s.query == "good"
        ? "good"
        : s.signin == "good" && s.query == "error"
          ? "other"
          : "bad"
      : s.query == "good" || s.query == "other"
        ? s.query
        : "bad";
  const event = {
    host: s.host,
    route: s.route == "app" || s.route == "device-page" ? "any" : s.route,
    method: s.method == "HEAD" ? "other" : s.method,
    page: s.page,
    query,
    form: s.form == "type?" ? "other" : s.form,
  };
  return first(GATE, state, event, setup);
}

const signed = (s: Signed): Answer =>
  // The table: signing is "not behind Access". The deny list is not read here.
  first(SIGNED, { signing: s.signing && s.idp == "oidc" }, { identity: s.identity }, undefined);

const after = (s: After): Answer =>
  first(
    AFTER,
    { who: s.who },
    { host: s.host, ask: s.ask, method: s.method, authorize: s.authorize, grant: s.grant, end: s.end },
    undefined
  );

export const view: View = (s: Situation) => (s.phase == "request" ? request(s) : s.phase == "signed" ? signed(s) : after(s));
