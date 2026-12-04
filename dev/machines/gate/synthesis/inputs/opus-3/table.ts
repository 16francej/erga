// The gate's intent machine, by gate-machine-opus-3: what the one check in front of every request to Erga should do.
// Phases 1 to 3 (REPORT.md) wrote it from the goals before the implementation was read; phase 4 changed the rows that
// REPORT.md lists under "What phase 4 changed", each for a reason other than "the code does this". Rows are read from
// the top; the first that fits answers. Each row's comment says why it exists, its requirement (R…) and a confidence.
//
// The gate keeps no state: its "state" (`at`) is what the request carries, counted only when its signature is right
// and it has not expired. `to` is what the answer sets, ends or sends; `do` is the answer itself. A redirect and a
// page that goes on by itself (a meta refresh) are both `goes`.
//
// ---------------------------------------------------------------- vocabulary additions (dev/machines/VOCABULARY.md)
//
// at.signin   The sign-in cookie (state, PKCE verifier, return address; 10 minutes): "none" or "good".
// at.access   Cloudflare Access's assertion, as the platform verified it (signature, audience, expiry): "none" or
//             "good" (one that does not verify is "none"). Under idp "access" it, and only it, says who the person is.
// at.member   (Narrowed, not redefined.) On the shell host it is the shell's own copy of the member cookie: same-site
//             the one cookie for the shell's domain; cross-site a `__Host-`, SameSite=None copy that a frame's request
//             from the documents' site still carries, where the Lax shell cookie is never sent.
// at.denied   (Narrowed.) The person that the request's credential names, or would name, is on the deny list.
// on.from     Who started the request, from Origin / Sec-Fetch-Site: "self" (the shell's own origin), "site"
//             (another origin of the same site, such as a document under the shell's domain), "cross" (another
//             site), "none" (no header: a program, not a browser).
// on.idp      The identity provider's answer, after the gate asked the platform to trade the code: "none" (not
//             asked yet), "good" (an ID token from the token endpoint over TLS with iss, aud, exp right), "bad".
// on.route    Kinds, by host. shell: app (any other path), public (a file anyone may fetch: /llms.txt, the bridge's
//             files), health (the health report), metadata (/.well-known/oauth-*), register, token, device (the device
//             flow's start and poll), authorize (GET /oauth/authorize, the consent page), approve (POST
//             /oauth/authorize, which Erga approves and the gate turns into a code), sign-in, callback, sign-out
//             (Erga's sign-out, which asks the gate to end its cookies), vouch. accept: accept, sign-out, app (any
//             other path). content, custom and other: any path.
// on.query    callback: good (code and a state equal to the sign-in cookie's) | mismatch | error (the provider says
//             error) | bad. vouch: good (a nonce's hash and a document's address) | bad. accept: good (a valid ticket
//             whose nonce hash is this browser's nonce cookie) | bad. authorize: good (response_type code, a client,
//             a redirect that may be used, an S256 challenge) | bad. Else "none".
// on.form     token: unread (the body is not read yet) | code (a valid code whose verifier hashes to its challenge,
//             for its redirect and client) | refresh (a valid refresh grant for its client) | bad. register: good
//             (redirects that authorize takes) | bad. approve: good | bad (as authorize's query). Else "none".
// do.goes     idp, sign-in (the gate's sign-in, or the chooser of providers in an open deployment, with this
//             address to come back to), return (where the sign-in started), vouch (the shell's vouch), accept (the
//             accept host), back (the document's address the hand-off started at), client (the agent's redirect).
// do.ask      "body" (read the form and call the gate again), "exchange" (trade the code at the provider).

import type { Row } from "../../../../../../shared/machine.ts";

export type Config = { readonly open: boolean; readonly idp: "oidc" | "access"; readonly site: "same" | "cross" };

export type Carry = {
  readonly person: boolean;
  readonly member: boolean;
  readonly bearer: "none" | "good" | "bad";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
  readonly signin: "none" | "good";
  readonly access: "none" | "good";
};

export type Host = "shell" | "content" | "accept" | "custom" | "other";
export type Route =
  | "app"
  | "public"
  | "health"
  | "metadata"
  | "register"
  | "token"
  | "device"
  | "authorize"
  | "approve"
  | "sign-in"
  | "callback"
  | "sign-out"
  | "vouch"
  | "accept";
export type Query = "none" | "good" | "bad" | "mismatch" | "error";
export type Form = "none" | "unread" | "code" | "refresh" | "good" | "bad";

export type Req = {
  readonly host: Host;
  readonly route: Route;
  readonly method: "GET" | "POST";
  readonly page: boolean;
  readonly query: Query;
  readonly form: Form;
  readonly from: "self" | "site" | "cross" | "none";
  readonly idp: "none" | "good" | "bad";
};

export type Cookie = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type Signed = "ticket" | "code" | "token" | "refresh";
export type To = { readonly sets?: readonly Cookie[]; readonly ends?: readonly Cookie[]; readonly sends?: readonly Signed[] };
export type Goes = "idp" | "sign-in" | "return" | "vouch" | "accept" | "back" | "client";
export type Do = {
  readonly forward?: "person" | "agent" | "member" | "none";
  readonly status?: number;
  readonly goes?: Goes;
  readonly says?: string;
  readonly ask?: "body" | "exchange";
};

export type GateRow = Row<Carry, Req, To, Do, Config>;

const MO = { open: false } as const;
const OIDC = { idp: "oidc" } as const;
const ACCESS = { idp: "access" } as const;

export const GATE = [
  // ---------------------------------------------------------------- every deployment: hosts

  // A host this deployment does not serve reaches nothing: no Host-header or DNS-rebinding trick gets to Erga. R2, judgment.
  { id: "host.unknown", on: { host: "other" }, do: { status: 421, says: "host" } },

  // A published custom domain is public by its admin's choice: nobody, whatever comes with it. R3, sure.
  { id: "custom", on: { host: "custom" }, do: { forward: "none" } },

  // Members only, the health report answers whatever the request carries, and never asks for a sign-in (open, any path
  // answers anyway). R1, sure.
  { id: "health", for: MO, on: { host: "shell", route: "health", method: "GET" }, do: { forward: "none" } },

  // ---------------------------------------------------------------- every deployment: the agents' open endpoints

  // The gate is the authorization server: it serves its metadata (RFC 8414, RFC 9728) to anyone. R17, sure.
  { id: "agents.metadata", on: { host: "shell", route: "metadata" }, do: { status: 200 } },

  // Registration (RFC 7591) keeps nothing and takes only redirects that authorize takes anyway; open to any app. R17, likely.
  { id: "agents.register", on: { host: "shell", route: "register", method: "POST", form: "good" }, do: { status: 201 } },
  // A registration with a redirect that authorize would not take is refused at once (RFC 7591 §3.2.2). R18, sure.
  { id: "agents.register.bad", on: { host: "shell", route: "register", method: "POST" }, do: { status: 400 } },

  // Registration and the token endpoint take only POST (RFC 6749 §3.2, RFC 7591 §3). R17, sure.
  { id: "agents.method", on: { host: "shell", route: ["register", "token"], method: "GET" }, do: { status: 405, says: "method" } },

  // The gate can't read a body itself: it asks the platform for the form, then decides. R20, sure.
  { id: "token.read", on: { host: "shell", route: "token", form: "unread" }, do: { ask: "body" } },

  // A removed person's code or refresh grant buys nothing. R12, sure.
  {
    id: "token.denied",
    at: { denied: true },
    on: { host: "shell", route: "token", form: ["code", "refresh"] },
    do: { status: 400, says: "invalid_grant" },
  },

  // A code whose verifier hashes to its challenge, for its redirect and client, buys an hour's token and the refresh
  // grant (RFC 6749 §4.1.3, RFC 7636 §4.6). R20, sure.
  { id: "token.code", on: { host: "shell", route: "token", form: "code" }, to: { sends: ["token", "refresh"] }, do: { status: 200 } },

  // A valid refresh grant for its client buys a new token (RFC 6749 §6). R21, sure.
  { id: "token.refresh", on: { host: "shell", route: "token", form: "refresh" }, to: { sends: ["token", "refresh"] }, do: { status: 200 } },

  // Anything else at the token endpoint is refused; no cookie ever counts there (RFC 6749 §5.2). R20, sure.
  { id: "token.bad", on: { host: "shell", route: "token" }, do: { status: 400, says: "invalid_grant" } },

  // ---------------------------------------------------------------- the shell: the gate's own sign-in (the gate's own paths: a bearer token gives no power here, so none is read)

  // Under Access the gate's sign-in is only a page Access covers: it gives the member copy and goes back (a document's
  // link in a browser that never opened the shell reaches the vouch with no copy: this is its way to one). R28, R29, judgment.
  {
    id: "access.signin",
    for: ACCESS,
    at: { access: "good", denied: false },
    on: { host: "shell", route: "sign-in" },
    to: { sets: ["member"] },
    do: { goes: "return" },
  },
  // Otherwise under Access the gate drives no sign-in: its sign-in and callback do not exist. R15, likely.
  { id: "access.no-signin", for: ACCESS, on: { host: "shell", route: ["sign-in", "callback"] }, do: { status: 404 } },

  // Sign-in starts with a fresh state and PKCE verifier in a 10-minute cookie, and keeps only a return address on this
  // site (RFC 9700 §2.1.1, §4.11; OIDC Core §3.1.2.1). R8, R11, sure.
  { id: "oidc.signin", for: OIDC, on: { host: "shell", route: "sign-in" }, to: { sets: ["sign-in"] }, do: { goes: "idp" } },

  // A callback this browser did not start (no sign-in cookie, another state) makes no session: login CSRF and session
  // swapping end here (RFC 9700 §4.7.1, OIDC Core §3.1.2.7). R9, sure.
  {
    id: "oidc.callback.state",
    for: OIDC,
    on: { host: "shell", route: "callback", query: ["mismatch", "bad"] },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "state" },
  },

  // The provider said no: no session, and a page that says so. Never back into a sign-in, which a provider that
  // refuses at once would turn into a loop. R9, R13, likely.
  {
    id: "oidc.callback.error",
    for: OIDC,
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 401, says: "idp" },
  },

  // The state matches: the platform trades the code at the provider's token endpoint. R10, sure.
  {
    id: "oidc.callback.exchange",
    for: OIDC,
    on: { host: "shell", route: "callback", query: "good", idp: "none" },
    do: { ask: "exchange" },
  },

  // An ID token with the wrong issuer, audience or expiry makes no session (OIDC Core §3.1.3.7). R10, sure.
  {
    id: "oidc.callback.bad",
    for: OIDC,
    on: { host: "shell", route: "callback", query: "good", idp: "bad" },
    to: { ends: ["sign-in"] },
    do: { status: 401, says: "idp" },
  },

  // A removed person who signs in again gets no cookie: neither the shell's nor the member cookie. R12, sure.
  {
    id: "oidc.callback.denied",
    for: OIDC,
    at: { denied: true },
    on: { host: "shell", route: "callback", query: "good", idp: "good" },
    to: { ends: ["sign-in", "shell", "member"] },
    do: { status: 403, says: "removed" },
  },

  // A finished sign-in names the person in the shell cookie, gives the member cookie (same-site the documents', cross-site
  // the shell's copy for the vouch), and goes back. R11, R28, sure.
  {
    id: "oidc.callback",
    for: OIDC,
    on: { host: "shell", route: "callback", query: "good", idp: "good" },
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { goes: "return" },
  },

  // ---------------------------------------------------------------- the shell: the hand-off's vouch

  // Same-site deployments have no hand-off. R25, sure.
  { id: "vouch.same", for: { site: "same" }, on: { host: "shell", route: "vouch" }, do: { status: 404 } },

  // The vouch reads the shell's SameSite=None member copy: a frame's request from the documents' site carries no Lax
  // cookie. A removed person's copy vouches for nothing. R12, R29, sure.
  {
    id: "vouch.denied",
    at: { member: true, denied: true },
    on: { host: "shell", route: "vouch" },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },
  // A member's browser gets a 60-second ticket bound to its nonce's hash, sent to the accept host only, never to a
  // document's origin. R29, R32, sure.
  {
    id: "vouch",
    at: { member: true },
    on: { host: "shell", route: "vouch", query: "good" },
    to: { sends: ["ticket"] },
    do: { goes: "accept" },
  },
  // A vouch with no nonce hash, or a return off the documents' hosts, is refused. R29, R11, sure.
  { id: "vouch.bad", at: { member: true }, on: { host: "shell", route: "vouch" }, do: { status: 400, says: "vouch" } },
  // No member copy, in a page: sign in (under Access, the page that gives the copy), and come back to the vouch. R6, R29, sure.
  { id: "vouch.signin", on: { host: "shell", route: "vouch", page: true }, do: { goes: "sign-in" } },
  // No member copy otherwise: 401. R7, sure.
  { id: "vouch.none", on: { host: "shell", route: "vouch" }, do: { status: 401, says: "sign-in" } },

  // ---------------------------------------------------------------- the shell: an agent's bearer token

  // A bad or expired token is refused, even beside a good cookie: an explicit credential is never swapped for an
  // ambient one (RFC 6750 §3.1). R16, sure.
  { id: "bearer.bad", at: { bearer: "bad" }, on: { host: "shell" }, do: { status: 401, says: "invalid_token" } },

  // A removed person's agents stop. R12, sure.
  { id: "bearer.denied", at: { bearer: "good", denied: true }, on: { host: "shell" }, do: { status: 401, says: "invalid_token" } },

  // The device flow's start and poll keep state (which code a person approved), so Erga keeps it; the device's token
  // still comes only from a code that a person's approval made. A bad token is refused here as anywhere (R16). R22, likely.
  { id: "device", on: { host: "shell", route: "device", method: "POST" }, do: { forward: "none" } },

  // An agent never approves an agent: no token makes a code. R23, sure.
  {
    id: "bearer.approve",
    at: { bearer: "good" },
    on: { host: "shell", route: ["authorize", "approve"] },
    do: { status: 401, says: "agent" },
  },

  // A good token is its agent, never its person, even with the person's cookie beside it. R16, sure.
  { id: "bearer.good", at: { bearer: "good" }, on: { host: "shell" }, do: { forward: "agent" } },

  // ---------------------------------------------------------------- the shell: writes from elsewhere

  // A write that carries the person's cookie must come from the shell's own origin: not another site, and not a
  // document under the shell's domain, whose requests carry the shell's same-site cookies (Fetch Metadata; RFC 6749
  // §10.12). R33, judgment.
  {
    id: "shell.csrf",
    for: OIDC,
    at: { person: true, denied: false },
    on: { host: "shell", method: "POST", from: ["site", "cross"] },
    do: { status: 403, says: "origin" },
  },
  // The same for Access's cookie, which a browser also sends by itself. R33, judgment.
  {
    id: "shell.csrf.access",
    for: ACCESS,
    at: { access: "good", denied: false },
    on: { host: "shell", method: "POST", from: ["site", "cross"] },
    do: { status: 403, says: "origin" },
  },

  // ---------------------------------------------------------------- the shell: sign-out, removal

  // A removed person passes Access but not the gate. R12, sure.
  {
    id: "access.removed",
    for: ACCESS,
    at: { access: "good", denied: true },
    on: { host: "shell" },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },

  // Sign-out (Erga's page, a POST from the shell's origin) ends the gate's cookies on the shell; its page then ends the
  // documents' member cookie in a frame of the accept host, and under Access goes on to Access's logout. R34, likely.
  {
    id: "signout",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: "sign-out", method: "POST" },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },
  // The same under Access. R34, R37, likely.
  {
    id: "signout.access",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: "sign-out", method: "POST" },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },

  // A removed person's browser is told so and its cookies end; it does not loop through sign-in. R13, judgment.
  {
    id: "oidc.removed",
    for: OIDC,
    at: { person: true, denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "removed" },
  },

  // ---------------------------------------------------------------- the shell: a person approves an agent

  // An authorization request that is not whole (no S256 challenge, a redirect that may not be used) goes nowhere: never
  // redirect to an unchecked address (RFC 6749 §4.1.2.1; RFC 9700 §2.1.1). R18, sure.
  {
    id: "oidc.authorize.bad",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: ["authorize", "approve"], query: "bad" },
    do: { status: 400, says: "client" },
  },
  // The same under Access. R18, sure.
  {
    id: "access.authorize.bad",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: ["authorize", "approve"], query: "bad" },
    do: { status: 400, says: "client" },
  },
  // The person approves (Erga asks, the gate signs): a 60-second code bound to the person, the grant, the client, its
  // redirect and the challenge, to the client's redirect (RFC 6749 §4.1.2, RFC 7636). R19, sure.
  {
    id: "oidc.approve",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: "approve", method: "POST", query: "good" },
    to: { sends: ["code"] },
    do: { goes: "client" },
  },
  // The same under Access. R19, R37, sure.
  {
    id: "access.approve",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: "approve", method: "POST", query: "good" },
    to: { sends: ["code"] },
    do: { goes: "client" },
  },

  // Approving needs a person, in every deployment (open too): a page signs in first and comes back. R19, R6, sure.
  {
    id: "authorize.signin",
    for: OIDC,
    at: { person: false },
    on: { host: "shell", route: ["authorize", "approve"], method: "GET", page: true },
    do: { goes: "sign-in" },
  },
  // Otherwise no person, no approval: 401. R19, R7, sure.
  {
    id: "authorize.none",
    for: OIDC,
    at: { person: false },
    on: { host: "shell", route: ["authorize", "approve"] },
    do: { status: 401, says: "sign-in" },
  },
  // The same under Access, with no assertion. R19, R15, sure.
  {
    id: "access.authorize.none",
    for: ACCESS,
    at: { access: "none" },
    on: { host: "shell", route: ["authorize", "approve"] },
    do: { status: 401, says: "sign-in" },
  },

  // ---------------------------------------------------------------- the shell: a person

  // A person's page of Erga that came with no member cookie gets one, for every identity provider (Access has no
  // callback). R28, R37, sure.
  {
    id: "oidc.person.member",
    for: OIDC,
    at: { person: true, member: false },
    on: { host: "shell", route: ["app", "authorize"], method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  // Everything else a person asks of the shell goes to Erga as that person. R6, sure.
  { id: "oidc.person", for: OIDC, at: { person: true }, on: { host: "shell" }, do: { forward: "person" } },
  // Under Access, a page with no member cookie gets one. R28, R37, sure.
  {
    id: "access.person.member",
    for: ACCESS,
    at: { access: "good", member: false },
    on: { host: "shell", route: ["app", "authorize"], method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  // Under Access, the verified assertion is the person. R14, sure.
  { id: "access.person", for: ACCESS, at: { access: "good" }, on: { host: "shell" }, do: { forward: "person" } },

  // ---------------------------------------------------------------- the shell: nobody

  // Files that anyone may fetch need no proof. R17, likely.
  { id: "public", on: { host: "shell", route: "public", method: "GET" }, do: { forward: "none" } },
  // Open: nobody goes on as nobody. R5, sure.
  { id: "open.none", for: { open: true }, on: { host: "shell" }, do: { forward: "none" } },
  // A page load with no proof starts the sign-in, and comes back to the page after. R6, sure.
  { id: "oidc.page", for: { open: false, idp: "oidc" }, on: { host: "shell", method: "GET", page: true }, do: { goes: "sign-in" } },
  // A script or a write with no proof, or anything under Access with no assertion: 401, never a redirect (RFC 6750 §3).
  // R7, R15, sure.
  { id: "shell.none", for: MO, on: { host: "shell" }, do: { status: 401, says: "sign-in" } },

  // ---------------------------------------------------------------- the accept host

  // Same-site deployments have no hand-off: the accept host does not exist. R25, sure.
  { id: "accept.same", for: { site: "same" }, on: { host: "accept" }, do: { status: 404 } },
  // A ticket whose nonce hash is this browser's nonce gives the member cookie for the documents' site and leaves the
  // mark (in the nonce's cookie), then goes back to the document. R30, sure.
  {
    id: "accept.good",
    at: { nonce: "nonce" },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    to: { sets: ["member", "mark"] },
    do: { goes: "back" },
  },
  // Any other ticket (leaked into another browser, replayed after its nonce, expired, forged) gives nothing. R30, sure.
  { id: "accept.bad", on: { host: "accept", route: "accept" }, to: { ends: ["nonce"] }, do: { status: 400, says: "ticket" } },
  // Sign-out's frame on the documents' site: the member cookie and the mark end there. R34, judgment.
  { id: "accept.signout", on: { host: "accept", route: "sign-out" }, to: { ends: ["member", "nonce"] }, do: { status: 200 } },
  // Nothing else lives on the accept host, so no document's script runs where a ticket lands. R32, sure.
  { id: "accept.other", on: { host: "accept" }, do: { status: 404 } },

  // ---------------------------------------------------------------- documents' pages

  // A member cookie lets a browser see documents' pages; it names nobody, so a document learns nothing. R24, sure.
  { id: "content.member", at: { member: true }, on: { host: "content" }, do: { forward: "member" } },
  // Open: documents' pages go on as nobody. R5, sure.
  { id: "content.open", for: { open: true }, on: { host: "content" }, do: { forward: "none" } },
  // Cross-site, a page load that just finished a hand-off and still has no member cookie means this browser drops
  // it: say so, never loop. R26, sure.
  {
    id: "content.loop",
    for: { site: "cross" },
    at: { nonce: "mark" },
    on: { host: "content", method: "GET", page: true },
    do: { status: 401, says: "cookies" },
  },
  // Cross-site, a page load with no member cookie starts the hand-off: a nonce for this browser, and the vouch with
  // its hash. R25, sure.
  {
    id: "content.handoff",
    for: { site: "cross" },
    on: { host: "content", method: "GET", page: true },
    to: { sets: ["nonce"] },
    do: { goes: "vouch" },
  },
  // Same-site, a page load with no member cookie goes to sign in, and back to the document. R6, R28, judgment.
  { id: "content.signin", for: { site: "same" }, on: { host: "content", method: "GET", page: true }, do: { goes: "sign-in" } },
  // A script or a write with no member cookie gets 401. R27, sure.
  { id: "content.none", on: { host: "content" }, do: { status: 401, says: "member" } },
] as const satisfies readonly GateRow[];
