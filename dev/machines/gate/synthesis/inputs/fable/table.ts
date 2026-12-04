// The ninth input: the table of the earlier design (typed-machines-fable, its gate table), its rows and vocabulary only.
// (The types that tie the gate's code to the rows are left out: they need changes to product code.)

import type { Row } from "../../../../../../shared/machine.ts";
import type { Caller } from "../../../../../../gate/core.ts";

/** The kinds of sealed values (gate/core.ts, the top). `n`: the nonce. */
export type Kind = "s" | "m" | "t" | "i" | "a" | "c" | "w" | "r" | "d";
export type CookieKind = "s" | "m" | "i" | "d" | "n";

// ---------------------------------------------------------------- a request, as the gate sees it

/** The routes that the gate tells apart. `any`: every other path. */
export type Route =
  | "token"
  | "register"
  | "metadata"
  | "sign-in"
  | "callback"
  | "vouch"
  | "accept"
  | "sign-out"
  | "edge"
  | "authorize"
  | "device"
  | "public"
  | "health"
  | "any";

/** The configuration: anyone may come in (OAuth); who signs people in; where the documents' domain is. */
export interface Setup {
  open: boolean;
  idp: "oidc" | "access";
  site: "same" | "cross";
}

/**
 * The state, as much as a request shows: the values that the client holds and that open. A value that does not open
 * (a wrong key, a wrong kind, ended, changed) is no value.
 */
export interface Shown {
  /** The Authorization header: none, an agent token that opens, or anything else. */
  bearer: "none" | "good" | "bad";
  /** A shell cookie that opens (behind Access: Access's proof). */
  person: boolean;
  /** The gate's own list: the deny list has the person (the caller's, or the grant's at the token endpoint). */
  denied: boolean;
  /** A member cookie that opens, of this host: the shell's, or the documents'. */
  member: boolean;
  /** The nonce's cookie on the documents' domain: none, a nonce, or the accept's mark. */
  nonce: "none" | "nonce" | "mark";
}

/** The event: one request. */
export interface Asked {
  /** The host: the shell, a document's, the accept host, a custom domain, any other. */
  host: "shell" | "content" | "accept" | "custom" | "other";
  route: Route;
  method: "GET" | "POST" | "OPTIONS" | "other";
  /** A page's own request (a tab's or a frame's document). */
  page: boolean;
  /**
   * The request's own values, on the routes that read them. `good`: whole and right. `other`: right, but not for this
   * (the callback: the issuer said no; the accept: a ticket for another browser's nonce). `bad`: anything else.
   *
   *   sign-in    the issuer's name is one of the configuration's
   *   callback   the state cookie opens and is the address's state, with a code
   *   vouch      `back` is a document's address, and `n` is a hash
   *   accept     the ticket opens, for this browser's nonce, and `back` is a document's address
   *   authorize  a client, a redirect it may have, a PKCE challenge
   */
  query: "good" | "other" | "bad";
  /**
   * The body of a POST to the token endpoint or to register, which a mount gives in a header. `code`, `refresh`: a
   * grant that holds (the code with its verifier, its redirect and its client). `grant?`: one that does not.
   * `client`: a registration that holds. `client?`: one that does not. `other`: anything else.
   */
  form: "none" | "code" | "refresh" | "grant?" | "client" | "client?" | "other";
}

/** What the gate reads of a request and its configuration, and nothing else: every answer is a function of these. */
export type Seen = Setup & Shown & Asked;

/** A sealed value's name in a row, and its kind: the letter that the value itself starts with (`Claims`). */
export const KINDS = {
  shell: "s",
  member: "m",
  "sign-in": "i",
  nonce: "n",
  mark: "d",
  ticket: "t",
  code: "c",
  token: "a",
  refresh: "r",
  wire: "w",
} as const;
export type Name = keyof typeof KINDS;
type KindOf<N> = N extends Name ? (typeof KINDS)[N] : never;
/** The names of the values that a cookie holds. */
export type CookieName = { [N in Name]: KindOf<N> extends CookieKind ? N : never }[Name];

/** What the client holds after an answer, as much as a row says: the values that the answer sets, ends and sends. */
export interface Change {
  /** The cookies that the answer sets and ends. */
  readonly sets?: readonly CookieName[];
  readonly ends?: readonly CookieName[];
  /** The sealed values that the answer carries elsewhere: in the address it goes to, or in its body. */
  readonly sends?: readonly Exclude<Name, "nonce">[];
}
/** The gate's answer, as much as a row says. One of `forward`, `status` and `ask`. */
export interface Answer {
  /** On to Erga, as this caller. */
  readonly forward?: Caller["kind"];
  /** The gate's own answer. */
  readonly status?: 200 | 201 | 204 | 302 | 400 | 401 | 404 | 405;
  /** The mount does it, and asks again: it trades the code at the issuer, or reads the body. */
  readonly ask?: "exchange" | "body";
  /** Where the client goes next: by a 302, or (status 200) by a hand-off's page. */
  readonly goes?: "issuer" | "sign-in" | "vouch" | "accept" | "back" | "next" | "home" | "app";
  /** What the answer says, where a client reads it. */
  readonly says?: "invalid_token" | "invalid_grant" | "unsupported_grant_type" | "unsupported" | "access_denied";
}
/** A row's `to` and `do` together, with each value by its kind: all that a row says of a real answer. */
export interface Gives extends Answer {
  readonly sets?: readonly CookieKind[];
  readonly ends?: readonly CookieKind[];
  readonly sends?: readonly Kind[];
}
export function givesOfRow(row: { readonly id: string; readonly to?: Change; readonly do?: Answer }): Gives {
  const out: { -readonly [K in keyof Gives]: Gives[K] } = { ...row.do };
  if (row.to?.sets) out.sets = row.to.sets.map((n) => KINDS[n]);
  if (row.to?.ends) out.ends = row.to.ends.map((n) => KINDS[n]);
  if (row.to?.sends) out.sends = row.to.sends.map((n) => KINDS[n]);
  return out;
}

/** A row of the gate: a machine's row (shared/machine.ts) over what the gate reads. */
export type Rule<S = Shown, E = Asked> = Row<S, E, Change, Answer, Setup>;

const NOT_GET = ["POST", "OPTIONS", "other"] as const;
/** The gate's own paths (/_edge/...). */
const OWN = ["sign-in", "callback", "vouch", "accept", "sign-out", "edge"] as const;
/** The app's paths, where a caller must show who it is. */
const GUARDED = ["authorize", "device", "public", "health", "any"] as const;
/** Every path that is not the gate's own. */
const REST = ["token", "register", "metadata", ...GUARDED] as const;
/** The lists by their names, for the diagram. */
export const NAMED = { NOT_GET, OWN, GUARDED, REST };

/** Rows that share where they apply: the `for` and the `on` of each row add to the shared ones. */
function share<const R extends readonly Rule[]>(shared: Pick<Rule, "for" | "on">, rows: R): R {
  const add = (r: Rule): Rule => ({ ...r, ...(shared.for && { for: { ...shared.for, ...r.for } }), on: { ...shared.on, ...r.on } });
  return rows.map(add) as unknown as R;
}

// ---------------------------------------------------------------- gate(): the first row that fits
//
// The comment above each row is its intent: why the gate answers so. A test wants one for every row
// (its table test), and the diagram shows it beside the row.
//
// The rows are in eight groups, and the gate reads the groups in this order. Group 1 is read first, and group 8
// takes what no other group took. No request fits rows of two of the groups 2 to 7 (a test holds this), so each of
// them is read alone, from its top: the first row that fits answers.

// ---- 1. Before anything else. What the gate answers without asking who calls, and whom the app always refuses.
const FIRST = [
  // The gate's own addresses answer GET only.
  { id: "edge.method", on: { route: OWN, method: NOT_GET }, do: { status: 404 } },
  // The same, for the accept host.
  { id: "accept.method", on: { host: "accept", method: NOT_GET }, do: { status: 404 } },
  // The deploy's health check passes as nobody, whatever it carries. The report names no person and no document.
  { id: "health", on: { host: "shell", route: "health", method: "GET" }, do: { forward: "none" } },
  // On each of the app's paths:
  ...share({ on: { host: "shell", route: GUARDED } }, [
    // An agent token that is forged or expired: refuse, even if a good cookie comes with it. The answer tells the app
    // to refresh its token.
    { id: "shell.bad-token", at: { bearer: "bad" }, do: { status: 401, says: "invalid_token" } },
    // A real token whose person was removed from Erga (the deny list): refuse.
    { id: "shell.denied-agent", at: { bearer: "good", denied: true }, do: { status: 401, says: "invalid_token" } },
    // A signed-in person who was removed from Erga (the deny list): refuse.
    { id: "shell.denied", at: { bearer: "none", person: true, denied: true }, do: { status: 401 } },
  ]),
] as const satisfies readonly Rule[];

// ---- 2. A request to Erga's app. It goes on to Erga as the agent, as the person or as nobody. A page with no proof
// goes to sign in (group 3).
const APP = share({ on: { host: "shell", route: ["device", "public", "health", "any"] } }, [
  // An agent on a machine with no browser starts or polls a device-code sign-in. It has no token yet, so this is open;
  // a signed-in person approves it in a browser.
  { id: "device", on: { route: "device", method: "POST" }, do: { forward: "none" } },
  // Public files (llms.txt, the bridge's installer) are for everyone, even where only members may come in. From an
  // agent: pass it on as the agent.
  { id: "public.agent", at: { bearer: "good" }, on: { route: "public", method: "GET" }, do: { forward: "agent" } },
  // A public file, from a signed-in person: pass it on as the person.
  { id: "public.person", at: { person: true }, on: { route: "public", method: "GET" }, do: { forward: "person" } },
  // A public file, from anyone else: pass it on as nobody.
  { id: "public.nobody", on: { route: "public", method: "GET" }, do: { forward: "none" } },
  // An agent with a real token: pass it on as that person's agent.
  { id: "shell.agent", at: { bearer: "good" }, do: { forward: "agent" } },
  // A signed-in person's page came without a member cookie (the browser lost it, or this is the first page behind
  // Cloudflare Access): pass it on as the person, and set the member cookie so that documents open.
  { id: "shell.member", at: { person: true, member: false }, on: { page: true }, to: { sets: ["member"] }, do: { forward: "person" } },
  // A signed-in person: pass it on as that person.
  { id: "shell.person", at: { person: true }, do: { forward: "person" } },
  // No proof, and anyone may come in: pass it on as nobody.
  { id: "shell.nobody", for: { open: true }, do: { forward: "none" } },
  // No proof, members only, a page: send it to sign in, then back to this address.
  { id: "shell.sign-in", for: { idp: "oidc" }, on: { page: true }, do: { status: 302, goes: "sign-in" } },
  // No proof, members only, and not a page (an API call), or Cloudflare Access does the sign-in: refuse.
  { id: "shell.none", do: { status: 401 } },
]);

// ---- 3. Signing in. The gate does it, except behind Cloudflare Access. In order: sign-in.start, the identity
// provider's own pages, callback.exchange, then SIGNED (below) sets the cookies.
const SIGN_IN = share({ for: { idp: "oidc" }, on: { host: "shell" } }, [
  // Start a sign-in: keep a random state and a PKCE secret in a 10-minute cookie, and send the browser to the identity
  // provider.
  { id: "sign-in.start", on: { route: "sign-in", query: "good" }, to: { sets: ["sign-in"] }, do: { status: 302, goes: "issuer" } },
  // The identity provider sent the browser back with a code, and the browser holds the state cookie of this sign-in. The
  // gate can't use the network: ask the platform to trade the code for the person's identity. SIGNED (below) finishes.
  { id: "callback.exchange", on: { route: "callback", query: "good" }, do: { ask: "exchange" } },
  // The person canceled at the identity provider, where anyone may come in: clear the state, back to the list of providers.
  {
    id: "callback.canceled",
    for: { open: true },
    on: { route: "callback", query: "other" },
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "sign-in" },
  },
  // The same, where there is one provider (SSO): clear the state, back to the start page.
  { id: "callback.refused", on: { route: "callback", query: "other" }, to: { ends: ["sign-in"] }, do: { status: 302, goes: "home" } },
  // A callback with no matching state cookie: the sign-in expired, or this browser did not start it (a forged link).
  { id: "callback.expired", on: { route: "callback" }, do: { status: 400 } },
]);

// ---- 4. Opening a document. Each document has a host of its own under the documents' domain.
//
// The hand-off: with documents on another site, a signed-in browser has no cookie there. Three steps give it one, at
// three hosts, in the order of the three blocks below. 1 (doc.vouch): the document's host gives the browser a nonce.
// 2 (vouch.ticket): the shell, which knows the browser, makes a ticket for that nonce. 3 (accept.member): the accept
// host trades the ticket for the member cookie. Then the document opens (doc.member).
const DOCUMENT = [
  // At the document's host:
  ...share({ on: { host: "content", route: REST } }, [
    // A browser with a member cookie opens a document: pass it to Erga as "a member". The cookie names no person.
    { id: "doc.member", at: { member: true }, do: { forward: "member" } },
    // Anyone may come in: pass it to Erga as nobody. Erga decides what nobody may read.
    { id: "doc.open", for: { open: true }, do: { forward: "none" } },
    // Members only, documents on the shell's site: signing in already sets a member cookie that covers documents. A
    // browser without one is not signed in: refuse.
    { id: "doc.near", for: { site: "same" }, do: { status: 401 } },
    // Members only, documents on another site: a script's or an image's request can't follow the hand-off's pages. Refuse.
    { id: "doc.script", on: { page: false }, do: { status: 401 } },
    // This browser finished the hand-off seconds ago (it holds the mark) and has no member cookie: it dropped the cookie.
    // Say that the browser is not supported. Starting the hand-off again would loop.
    { id: "doc.dropped", at: { nonce: "mark" }, do: { status: 401, says: "unsupported" } },
    // Hand-off step 1: a page with no member cookie. Give the browser a random nonce cookie and send it to the shell to
    // be vouched for. The answer holds nothing of the document.
    { id: "doc.vouch", to: { sets: ["nonce"] }, do: { status: 200, goes: "vouch" } },
  ]),
  // At the shell, /_edge/vouch:
  ...share({ for: { site: "cross" }, on: { host: "shell", route: "vouch" } }, [
    // Hand-off step 2: a member's browser asks the shell to vouch for it. Make a 60-second ticket for that browser's
    // nonce and send the browser to the accept host with it.
    { id: "vouch.ticket", at: { member: true }, on: { query: "good" }, to: { sends: ["ticket"] }, do: { status: 200, goes: "accept" } },
    // A vouch whose return address is not a document, or whose nonce is malformed: refuse, so a ticket never goes elsewhere.
    { id: "vouch.bad", at: { member: true }, do: { status: 400 } },
    // Hand-off step 2 in a browser that is not signed in: sign in first, then come back here.
    { id: "vouch.sign-in", for: { idp: "oidc" }, on: { page: true }, do: { status: 302, goes: "sign-in" } },
    // Not signed in, and it can't be sent to sign in (a script's request, or Cloudflare Access does the sign-in): refuse.
    { id: "vouch.none", do: { status: 401 } },
  ]),
  // At the accept host, /_edge/accept:
  ...share({ for: { site: "cross" }, on: { host: "accept", route: "accept" } }, [
    // Hand-off step 3 with a ticket that is forged or expired, or a return address that is not a document: refuse.
    { id: "accept.bad", on: { query: "bad" }, do: { status: 400 } },
    // A real ticket, but the browser sent no nonce cookie: it blocks cookies set in a frame from another site. Show a
    // page that says this browser is not supported, so it does not loop.
    { id: "accept.unsupported", at: { nonce: "none" }, do: { status: 400, says: "unsupported" } },
    // Hand-off step 3: the ticket was made for this browser's nonce, so this is the browser the shell vouched for. Give
    // it the member cookie for documents and send it back to the document. The mark (20 seconds) lets doc.dropped catch
    // a browser that then loses the member cookie.
    {
      id: "accept.member",
      at: { nonce: "nonce" },
      on: { query: "good" },
      to: { sets: ["member", "mark"] },
      do: { status: 200, goes: "back" },
    },
    // A real ticket that was made for another browser's nonce (stolen or replayed): refuse.
    { id: "accept.other", do: { status: 400 } },
  ]),
] as const satisfies readonly Rule[];

// ---- 5. An agent's app gets a token. Open to everyone but the approval: an app has no proof of who it works for
// until it has a token. In order: metadata, register.client, authorize.person (the person approves, and AFTER, below,
// signs a code), token.code. Later, token.refresh.
const AGENT = [
  // Fixed, public JSON that tells an agent's app where to sign in. It holds no secret.
  { id: "metadata", on: { host: "shell", route: "metadata" }, do: { status: 200 } },
  // At the two addresses that an app sends a POST to:
  ...share({ on: { host: "shell", route: ["token", "register"] } }, [
    // A web-based agent app checks that it may POST here from another site (a CORS preflight). It may.
    { id: "token.preflight", on: { method: "OPTIONS" }, do: { status: 204 } },
    // These two addresses take POST only.
    { id: "token.method", on: { method: ["GET", "other"] }, do: { status: 405 } },
    // The gate can't read a request's body. Ask the platform to copy the body into a header and call the gate again.
    { id: "token.body", on: { form: "none" }, do: { ask: "body" } },
  ]),
  // At the registration:
  ...share({ on: { host: "shell", route: "register" } }, [
    // An app registers itself and gets a client ID. The gate stores nothing, and a client ID proves nothing by itself.
    { id: "register.client", on: { form: "client" }, do: { status: 201 } },
    // A registration that is malformed, or asks for a redirect address the gate does not allow: refuse.
    { id: "register.bad", do: { status: 400 } },
  ]),
  // At the "allow this agent?" page (group 1 has refused a bad token and a removed person):
  ...share({ on: { host: "shell", route: "authorize" } }, [
    // A signed-in person opens the "allow this agent?" page with a well-formed request: pass it to Erga, which shows the
    // page. If the person approves, AFTER (below) signs the code.
    { id: "authorize.person", at: { bearer: "none", person: true }, on: { query: "good" }, do: { forward: "person" } },
    // Signed in, but the request is malformed or names a redirect address that is not allowed: refuse before Erga sees it.
    { id: "authorize.invalid", at: { bearer: "none", person: true }, do: { status: 400 } },
    // Not signed in as a person: sign in first, then come back to the approval page.
    { id: "authorize.sign-in", for: { idp: "oidc" }, on: { page: true }, do: { status: 302, goes: "sign-in" } },
    // Not a person and can't be sent to sign in: refuse. An agent can't approve an agent.
    { id: "authorize.none", do: { status: 401 } },
  ]),
  // At the token endpoint:
  ...share({ on: { host: "shell", route: "token" } }, [
    // The person behind this grant was removed from Erga (the deny list): their agents get no new tokens.
    { id: "token.denied", at: { denied: true }, on: { form: ["code", "refresh"] }, do: { status: 400, says: "invalid_grant" } },
    // An app trades a one-time code for an agent token and a refresh grant. The code must be signed by the gate,
    // unexpired, and the app must prove it is the app that started this sign-in (PKCE verifier, same redirect address,
    // same client).
    { id: "token.code", on: { form: "code" }, to: { sends: ["token", "refresh"] }, do: { status: 200 } },
    // An app trades a refresh grant for a fresh token, so a 1-hour token renews without the person.
    { id: "token.refresh", on: { form: "refresh" }, to: { sends: ["token", "refresh"] }, do: { status: 200 } },
    // A code or refresh grant that is forged, expired, or another app's: refuse.
    { id: "token.bad", on: { form: "grant?" }, do: { status: 400, says: "invalid_grant" } },
    // Any other kind of grant is not supported.
    { id: "token.other", do: { status: 400, says: "unsupported_grant_type" } },
  ]),
] as const satisfies readonly Rule[];

// ---- 6. Signing out. The shell's cookies end with Erga's answer (after.out, in AFTER below). With documents on
// another site, their cookies are there, and a hidden frame at the accept host ends them.
const SIGN_OUT = share({ for: { site: "cross" }, on: { host: "accept", route: "sign-out" } }, [
  // Where anyone may come in, the frame needs no proof, because clearing cookies gives nothing away.
  { id: "sign-out.frame", for: { open: true }, to: { ends: ["member", "nonce", "mark"] }, do: { status: 200 } },
  // Members only: a browser that holds the member cookie clears it.
  { id: "sign-out.member", at: { member: true }, to: { ends: ["member", "nonce", "mark"] }, do: { status: 200 } },
  // The sign-out frame with no member cookie: there is nothing to clear, and a stranger learns nothing.
  { id: "sign-out.none", do: { status: 401 } },
]);

// ---- 7. Other hosts. A custom domain, and any host name that is not Erga's.
const ELSEWHERE = share({ on: { route: REST } }, [
  // A custom domain serves a site that an admin published for everyone: pass it on as nobody, whatever it carries.
  { id: "custom", on: { host: "custom" }, do: { forward: "none" } },
  // Any other host name, where anyone may come in: pass it on as nobody.
  { id: "other.open", for: { open: true }, on: { host: "other" }, do: { forward: "none" } },
  // Any other host name, members only: there is nothing here.
  { id: "other.none", on: { host: "other" }, do: { status: 404 } },
]);

// ---- 8. What is left. No row above took it: an address of the gate's own that is not there.
const LAST = [
  // The accept host has nothing else. It serves no documents, so no document's script can read a ticket from its address.
  { id: "accept.none", on: { host: "accept" }, do: { status: 404 } },
  // No other /_edge/ address exists in this setup (behind Cloudflare Access the gate has no sign-in; with documents on
  // the shell's site there is no hand-off).
  { id: "edge.none", on: { route: OWN }, do: { status: 404 } },
] as const satisfies readonly Rule[];

/** The groups, in the gate's order. */
export const GROUPS = { FIRST, APP, SIGN_IN, DOCUMENT, AGENT, SIGN_OUT, ELSEWHERE, LAST };
export const GATE = [
  ...FIRST,
  ...APP,
  ...SIGN_IN,
  ...DOCUMENT,
  ...AGENT,
  ...SIGN_OUT,
  ...ELSEWHERE,
  ...LAST,
] as const satisfies readonly Rule[];

// ---------------------------------------------------------------- signedIn(): the callback's end

/** signedIn()'s state: the callback's request again. */
export interface SigningShown {
  /** GET /_edge/callback on the shell, with a state cookie that opens and is the address's state (not behind Access). */
  signing: boolean;
}
/** signedIn()'s event: the identity that the mount's exchange gave. */
export interface SigningAsked {
  /** `good`: the state's issuer, with a subject. `other`: another issuer's. `bad`: no subject. */
  identity: "good" | "other" | "bad";
}
export type SeenSigned = SigningShown & SigningAsked;

export const SIGNED = [
  // The platform traded the code and has the person's identity, on the same request that proved this browser started
  // the sign-in. Set the shell cookie (who they are) and the member cookie, clear the state, and go where they were going.
  {
    id: "signed-in",
    at: { signing: true },
    on: { identity: "good" },
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "next" },
  },
  // Anything else: the state no longer matches, the identity is from another provider than this sign-in started with, or
  // it names nobody. No cookies.
  { id: "signed-in.expired", do: { status: 400 } },
] as const satisfies readonly Rule<SigningShown, SigningAsked>[];

// ---------------------------------------------------------------- after(): what Erga's answer asks

/** after()'s state: the caller that the gate found for the request. */
export interface AfterShown {
  who: Caller["kind"];
}
/** after()'s event: the word of Erga's answer, and the request. */
export interface AfterAsked {
  host: "shell" | "other";
  ask: "out" | "code" | "deny" | "token" | "none";
  method: "GET" | "POST";
  /** POST /oauth/authorize with an authorization request that is whole. */
  authorize: boolean;
  /** The grant's ID is one (code, token); the token's end is after now. */
  grant: boolean;
  end: boolean;
}
export type SeenAfter = AfterShown & AfterAsked;

export const AFTER = [
  // Only an answer from the shell may ask the gate for anything.
  { id: "after.off-shell", on: { host: "other" } },
  // Erga asked for nothing: its answer passes as it is.
  { id: "after.nothing", on: { ask: "none" } },
  // Sign-out: clear the shell's cookies. Anyone may ask, because it only takes access away.
  { id: "after.out", on: { ask: "out" }, to: { ends: ["shell", "member"] } },
  // Every row below makes a credential, so it needs a signed-in person in a browser. An agent never makes a token.
  { id: "after.not-a-person", at: { who: ["none", "member", "agent"] } },
  // And only in answer to a POST: the person submitted a form.
  { id: "after.not-a-post", on: { method: "GET" } },
  // The person refused the agent on the approval page: send the app back with "access_denied".
  { id: "after.deny", on: { ask: "deny", authorize: true }, do: { status: 302, goes: "app", says: "access_denied" } },
  // The person approved the agent: sign a 60-second code, bound to the app's client, its redirect address and its PKCE
  // challenge, and send the app back with it.
  { id: "after.code", on: { ask: "code", authorize: true, grant: true }, to: { sends: ["code"] }, do: { status: 302, goes: "app" } },
  // The person made a token on the settings page, to paste into an agent: sign it and return it in a header.
  { id: "after.token", on: { ask: "token", grant: true, end: true }, to: { sends: ["token"] } },
  // Anything else that Erga's answer asks: ignore it.
  { id: "after.refused" },
] as const satisfies readonly Rule<AfterShown, AfterAsked>[];

// ---------------------------------------------------------------- the machine: what the client holds

/**
 * What a client holds, as the table's machine has it: the kinds of values that open. `m@doc`: the documents' own member
 * cookie (documents on another site). `access`: Cloudflare Access's own sign-in, which is not the gate's.
 */
export type Held = Kind | "n" | "m@doc" | "access";

/**
 * The rows' machine: what the client holds after an answer, from the row's `to` alone. The walk runs it beside the
 * real gate and a real cookie jar, request by request, and wants the same holdings (its walk).
 * `host`: where the request went (the accept host's cookies are the documents').
 */
export function holdsAfter(
  held: readonly Held[],
  to: Pick<Gives, "sets" | "ends" | "sends">,
  host: "shell" | "content" | "accept"
): Held[] {
  const out = new Set<Held>(held);
  const cookie = (k: CookieKind): Held => (k == "m" && host == "accept" ? "m@doc" : k);
  for (const k of to.ends ?? []) out.delete(cookie(k));
  for (const k of to.sets ?? []) {
    // The nonce and the mark are one cookie: each takes the other's place.
    if (k == "n") out.delete("d");
    if (k == "d") out.delete("n");
    out.add(cookie(k));
  }
  for (const k of to.sends ?? []) {
    // The ticket is in the next address only: nobody holds it. The token endpoint's answer uses the code up.
    if (k == "r") out.delete("c");
    if (k != "t") out.add(k);
  }
  return HELD.filter((k) => out.has(k));
}
/** The holdings' one order. */
export const HELD: readonly Held[] = ["access", "s", "m", "i", "n", "d", "m@doc", "c", "a", "r"];
