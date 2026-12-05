// The gate's intent machine (gate-machine-opus-2): what the one check in front of every request to Erga should do.
// Written from the goals (REPORT.md: requirements R1..R33, threat model) before reading gate/; phase 4 changed the
// rows that REPORT.md lists ("What phase 4 changed"), each for a reason other than "the code does this". The client
// keeps the state: a row's `at` is what the request shows (the credentials that open), `on` is the request, `to` is
// what the answer sets, ends and sends, `do` is the answer. The first row that fits answers (shared/machine.ts).
//
// Words: dev/machines/VOCABULARY.md, plus the additions declared in ADDITIONS below. Each row's requirement and
// confidence are in META, and in the comment above it.

import type { Row } from "../../../../../../shared/machine.ts";
import { rowsFor } from "../../../../check.ts";

// ---------------------------------------------------------------- vocabulary additions (declared, not redefined)

/** Words this table adds to dev/machines/VOCABULARY.md, with their meaning. */
export const ADDITIONS = {
  "at.signin":
    "true: the request has a valid, unexpired sign-in cookie (the state and PKCE verifier of a sign-in this browser started, 10 minutes).",
  "at.access":
    'The Cloudflare Access assertion (Cf-Access-Jwt-Assertion): "none", "good" (signature valid for the deployment\'s Access team and audience, unexpired), or "bad". Under idp "oidc" no assertion is "good": there is no team to verify it against.',
  "at.member (which cookie)":
    "member keeps its meaning (a valid member cookie, naming nobody). On a document's host and the accept host it is the content site's member cookie; on the shell it is the shell's own copy, the one a document's frame can carry to the vouch (SameSite=None; same site: the one cookie for the parent domain).",
  "at.denied (scope)":
    "denied keeps its meaning (the person is on the deny list). It reads the person that the request names: its shell cookie, its Access assertion, its bearer token, the code or refresh in its form, or the identity in the platform's answer to a callback. A member cookie names nobody, so it can't be denied.",
  "on.from":
    'Where the request comes from (Sec-Fetch-Site, else Origin): "same" (the same origin), "site" (another origin of the same site: a document\'s origin in a same-site deployment), "cross" (another site), "none" (no such header: a typed address, a bookmark, a program).',
  "on.answer":
    'The platform\'s answer to the gate\'s `ask`, when it calls the gate again: "none" (no answer: the client\'s own request), "good" (the code exchange gave an ID token with the deployment\'s issuer and audience, unexpired, with a subject), "bad" (any other outcome).',
  "on.route kinds":
    "health (the health check), metadata (/.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource), register (dynamic client registration), token (the token endpoint), device (the device authorization endpoint and its poll, RFC 8628 §3.1, §3.4), authorize (the authorization endpoint, GET), approve (a person's approval of an authorization request: its POST, which a device's sign-in uses too), sign-in, callback, vouch, accept (the gate's own browser paths), sign-out (the person's sign-out; on the accept host, its hidden frame), public (paths that members-only still serves to anyone: the agents' manual, the bridge's installer), app (every other path: Erga's pages and API).",
  "on.query":
    'authorize, approve: "good" (response_type code, a client id, a redirect_uri the gate allows, an S256 code_challenge), else "bad". callback: "good" (a code, and a state equal to the sign-in cookie\'s), "error" (that state, and the identity provider\'s error instead of a code), else "bad". vouch: "good" (a nonce hash, and a return address on a document\'s host), else "bad". accept: "good" (a ticket with a valid signature, unexpired, whose nonce hash is the hash of this request\'s nonce cookie, and a return address on a document\'s host), else "bad". Other routes: "none".',
  "on.form":
    'register: "good" (redirect URIs the gate allows: loopback, or listed), else "bad". token: "code" (a valid code, its client id, its redirect_uri, and a code_verifier whose S256 is its challenge), "refresh" (a valid refresh token of that client), else "bad". Other routes: "none".',
  "to.sends": 'Adds "client" (the client id that registration returns).',
  "do.goes":
    '"idp" (the identity provider\'s authorization endpoint), "chooser" (Erga\'s own page of sign-in providers, in an open deployment), "return" (the shell path the sign-in started from, same origin only), "vouch" (the shell\'s vouch), "accept" (the accept host), "back" (the document\'s page the hand-off started from), "client" (the client\'s registered redirect_uri). With status 302 a redirect; with status 200 a page that goes on by itself (a hand-off\'s step).',
  "do.ask": '"exchange": trade the callback\'s code (with the PKCE verifier) for an ID token at the identity provider.',
} as const;

// ---------------------------------------------------------------- the types

/** The deployment: fixed for a gate. */
export interface Setup {
  readonly open: boolean;
  readonly idp: "oidc" | "access";
  readonly site: "same" | "cross";
}

/** What the request shows: each credential counts only when its signature is right and it has not expired. */
export interface Shows {
  readonly person: boolean;
  readonly member: boolean;
  readonly bearer: "none" | "good" | "bad";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
  readonly signin: boolean;
  readonly access: "none" | "good" | "bad";
}

export type Host = "shell" | "content" | "accept" | "custom" | "other";
export type Route =
  | "health"
  | "metadata"
  | "register"
  | "token"
  | "device"
  | "authorize"
  | "approve"
  | "sign-in"
  | "callback"
  | "vouch"
  | "accept"
  | "sign-out"
  | "public"
  | "app";
export type Query = "none" | "good" | "bad" | "error";
export type Form = "none" | "good" | "bad" | "code" | "refresh";

/** The request. */
export interface Req {
  readonly host: Host;
  readonly route: Route;
  readonly method: "GET" | "POST";
  readonly page: boolean;
  readonly query: Query;
  readonly form: Form;
  readonly from: "same" | "site" | "cross" | "none";
  readonly answer: "none" | "good" | "bad";
}

export type Cookie = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type Signed = "ticket" | "code" | "token" | "refresh" | "client";
export type Who = "person" | "agent" | "member" | "none";
export type Place = "idp" | "chooser" | "return" | "vouch" | "accept" | "back" | "client";

/** What the answer sets, clears and sends. */
export interface To {
  readonly sets?: readonly Cookie[];
  readonly ends?: readonly Cookie[];
  readonly sends?: readonly Signed[];
}
/** The answer: pass it on to Erga with who calls, or answer by itself, or ask the platform first. */
export interface Do {
  readonly forward?: Who;
  readonly status?: number;
  readonly goes?: Place;
  readonly says?: string;
  readonly ask?: "exchange";
}

export type GateRow = Row<Shows, Req, To, Do, Setup>;

// ---------------------------------------------------------------- the rows

const MEMBERS = { open: false } as const;
const OPEN = { open: true } as const;
/** The gate's own OIDC sign-in: the organization's issuer, or (open) the providers Erga's chooser lists. */
const OIDC = { idp: "oidc" } as const;
const OIDC_MEMBERS = { open: false, idp: "oidc" } as const;
const ACCESS = { open: false, idp: "access" } as const;
const CROSS = { site: "cross" } as const;
/** A browser's own navigation to a page of the shell: one that may be sent elsewhere. */
const PAGE_GET = { host: "shell", page: true, method: "GET" } as const;
/** The shell's routes whose request goes on to Erga, where a credential in the request is read. */
const ON_TO_ERGA = ["app", "public", "authorize", "approve", "sign-out", "device"] as const;
/** A POST from the shell's own page: browsers send Origin with every POST, so no Origin is no person's click. */
const OWN = "same";

export const ROWS = [
  // R2. The health check answers in every deployment, whatever the request carries: a monitor has no credential.
  { id: "health", on: { route: "health" }, do: { forward: "none" } },
  // R28. A host the deployment doesn't serve is refused, so no answer builds an address or a cookie on a host name
  // that the client chose.
  { id: "host.other", on: { host: "other" }, do: { status: 421, says: "host" } },
  // R3. A published custom domain is a public site: Erga serves it to anyone, and no credential the request carries
  // reaches it as an identity.
  { id: "custom", on: { host: "custom" }, do: { forward: "none" } },

  // ---- the agents' open endpoints, on the shell (R18): an agent's app has no credential yet

  // R18. An agent discovers the authorization server and the protected resource before it has any credential.
  { id: "metadata", on: { host: "shell", route: "metadata" }, do: { status: 200 } },
  // R18. Registration is open (RFC 7591): a client id grants nothing until a person approves it in a browser.
  {
    id: "register",
    on: { host: "shell", route: "register", method: "POST", form: "good" },
    to: { sends: ["client"] },
    do: { status: 201 },
  },
  // R18, R21. A registration with a redirect URI that could hand a code to another party is refused.
  { id: "register.bad", on: { host: "shell", route: "register" }, do: { status: 400, says: "invalid_client_metadata" } },
  // R20, R12. A valid code with its verifier gives a token and a refresh, unless its person was removed since.
  {
    id: "token.code",
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "code" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },
  // R22, R12. A refresh gives a new token (and a refresh that keeps the grant's end), unless its person was removed.
  {
    id: "token.refresh",
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", form: "refresh" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },
  // R6, R12, R20. Anything else at the token endpoint gives nothing: a forged, expired or replayed grant, a wrong
  // verifier or client, or a removed person.
  { id: "token.bad", on: { host: "shell", route: "token" }, do: { status: 400, says: "invalid_grant" } },

  // ---- an agent's token, wherever the shell's request goes on to Erga

  // R23. A wrong or expired token is refused, even beside a valid cookie: the explicit credential failed, and the
  // agent must learn that it should refresh.
  { id: "bearer.bad", at: { bearer: "bad" }, on: { host: "shell", route: ON_TO_ERGA }, do: { status: 401, says: "invalid_token" } },
  // R12. A removed person's agents stop at once, though their tokens are still within their hour.
  {
    id: "bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell", route: ON_TO_ERGA },
    do: { status: 401, says: "invalid_token" },
  },
  // R19. An agent's token never approves an agent: only a person in a browser does.
  {
    id: "bearer.approves",
    at: { bearer: "good" },
    on: { host: "shell", route: ["authorize", "approve"] },
    do: { status: 401, says: "invalid_token" },
  },
  // R18. A valid token reaches Erga as its agent, acting for the person who approved it.
  { id: "bearer", at: { bearer: "good" }, on: { host: "shell", route: ["app", "public", "sign-out"] }, do: { forward: "agent" } },

  // ---- a removed person in a browser (R12)

  // R12. A removed person's shell cookie stops working on every path that reads it, and the answer clears it. (Not on
  // the sign-in's own paths, which read no shell cookie: the browser may still sign in as someone else.)
  {
    id: "denied",
    for: OIDC,
    at: { person: true, denied: true },
    on: { host: "shell", route: [...ON_TO_ERGA, "vouch"] },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "removed" },
  },
  // R12. Under Access the gate can't end Access's session, but it refuses the removed person on every path.
  {
    id: "denied.access",
    for: ACCESS,
    at: { access: "good", denied: true },
    on: { host: "shell", route: [...ON_TO_ERGA, "vouch"] },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },

  // R18. A device's sign-in starts and polls with no credential; its codes and their state are Erga's (the gate keeps
  // none), and its grant is a code that a person approves in a browser like any other.
  { id: "device", on: { host: "shell", route: "device" }, do: { forward: "none" } },

  // ---- the gate's own OIDC sign-in (R8, R9)

  // R8, R25. An explicit sign-in starts a fresh one in this browser (also to switch accounts): state and PKCE in a
  // short-lived cookie that only this browser holds.
  {
    id: "signin",
    for: OIDC,
    on: { host: "shell", route: "sign-in", method: "GET" },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },
  // R8, R9. A callback whose state matches this browser's sign-in cookie: the gate can't call the identity provider,
  // so it asks the platform to exchange the code with the verifier, and to call it again with the result.
  {
    id: "callback.ask",
    for: OIDC,
    at: { signin: true },
    on: { host: "shell", route: "callback", query: "good", answer: "none" },
    do: { ask: "exchange" },
  },
  // R12. The identity provider vouched for a person who was removed: no shell cookie.
  {
    id: "callback.denied",
    for: OIDC,
    at: { signin: true, denied: true },
    on: { host: "shell", route: "callback", query: "good", answer: "good" },
    to: { ends: ["sign-in"] },
    do: { status: 403, says: "removed" },
  },
  // R8, R10, R14, R16. The sign-in gives the shell cookie and the shell's member cookie (the one a document's frame can
  // carry to the vouch; same site, the parent domain's), and the browser returns to where it started.
  {
    id: "callback",
    for: OIDC,
    at: { signin: true },
    on: { host: "shell", route: "callback", query: "good", answer: "good" },
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "return" },
  },
  // R31. Open: the identity provider said no (the person canceled). Erga's chooser says so and sends nobody on.
  {
    id: "callback.error.open",
    for: { ...OIDC, ...OPEN },
    at: { signin: true },
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "chooser" },
  },
  // R31. Members only: the identity provider said no. That sign-in is over; a page says so, never a redirect that
  // starts the sign-in again (the provider would say no again, in a loop).
  {
    id: "callback.error",
    for: OIDC,
    at: { signin: true },
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "sign-in" },
  },
  // R8. Any other callback fails with a page, and leaves this browser's own sign-in in progress alone: a callback from
  // another browser (login CSRF), a wrong or replayed state, a failed exchange.
  { id: "callback.bad", for: OIDC, on: { host: "shell", route: "callback" }, do: { status: 400, says: "sign-in" } },
  // R11. Under Access the gate runs no sign-in of its own.
  { id: "access.no-signin", for: ACCESS, on: { host: "shell", route: ["sign-in", "callback"] }, do: { status: 404 } },

  // ---- sign-out (R27): Erga's page (it deletes the editor's offline copies first), whose answer asks the gate to
  // end its cookies

  // R27. The person's own sign-out ends the gate's cookies in this browser.
  {
    id: "signout",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: "sign-out", from: OWN },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },
  // R27, R11. Under Access too (a shell cookie left from an earlier OIDC setup ends with it); Erga's page then goes on
  // to Access's own sign-out.
  {
    id: "signout.access",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: "sign-out", from: OWN },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },
  // R27. Open: anyone may end the gate's cookies in their own browser.
  {
    id: "signout.open",
    for: OPEN,
    on: { host: "shell", route: "sign-out", from: OWN },
    to: { ends: ["shell", "member"] },
    do: { forward: "none" },
  },
  // R27. From another site or a document, nothing ends: Erga asks the person to confirm.
  { id: "signout.cross", for: OIDC, at: { person: true }, on: { host: "shell", route: "sign-out" }, do: { forward: "person" } },
  { id: "signout.cross.access", for: ACCESS, at: { access: "good" }, on: { host: "shell", route: "sign-out" }, do: { forward: "person" } },
  { id: "signout.cross.open", for: OPEN, on: { host: "shell", route: "sign-out" }, do: { forward: "none" } },

  // ---- the hand-off's vouch (R14, R16), on the shell

  // R14. Cross site: a document's frame comes to the vouch with no Lax cookie, so the shell's member cookie is its
  // proof. The answer is a ticket bound to the nonce's hash, for the accept host only.
  {
    id: "vouch",
    for: CROSS,
    at: { member: true },
    on: { host: "shell", route: "vouch", method: "GET", query: "good" },
    to: { sends: ["ticket"] },
    do: { status: 200, goes: "accept" },
  },
  // R16, R25. Same site: the shell sets the member cookie for the parent domain itself, and sends the browser back.
  {
    id: "vouch.same",
    for: { site: "same", idp: "oidc" },
    at: { person: true },
    on: { host: "shell", route: "vouch", method: "GET", query: "good" },
    to: { sets: ["member"] },
    do: { status: 302, goes: "back" },
  },
  {
    id: "vouch.same.access",
    for: { site: "same", idp: "access" },
    at: { access: "good" },
    on: { host: "shell", route: "vouch", method: "GET", query: "good" },
    to: { sets: ["member"] },
    do: { status: 302, goes: "back" },
  },
  // R25. A document opened in a browser with no sign-in: sign in first, then come back to the vouch.
  {
    id: "vouch.signin",
    for: OIDC_MEMBERS,
    on: { ...PAGE_GET, route: "vouch", query: "good" },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },
  { id: "vouch.signin.open", for: OPEN, on: { ...PAGE_GET, route: "vouch", query: "good" }, do: { status: 302, goes: "chooser" } },
  // R14, R26. A vouch with no nonce, a return address off the documents' hosts, or no proof: nothing.
  { id: "vouch.bad", on: { host: "shell", route: "vouch" }, do: { status: 400, says: "handoff" } },

  // ---- an agent's authorization (R19, R21)

  // R19. A person sees the client that asks, on Erga's consent page (which grants nothing by itself: the approval is
  // its POST).
  {
    id: "authorize",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: "authorize", method: "GET", query: "good" },
    do: { forward: "person" },
  },
  {
    id: "authorize.access",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: "authorize", method: "GET", query: "good" },
    do: { forward: "person" },
  },
  // R25. No person yet: sign in, and come back to the same request.
  {
    id: "authorize.signin",
    for: OIDC_MEMBERS,
    on: { ...PAGE_GET, route: "authorize", query: "good" },
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp" },
  },
  { id: "authorize.signin.open", for: OPEN, on: { ...PAGE_GET, route: "authorize", query: "good" }, do: { status: 302, goes: "chooser" } },
  // R21. A bad request is shown as an error, never sent to an address the gate can't trust.
  { id: "authorize.bad", on: { host: "shell", route: "authorize" }, do: { status: 400, says: "invalid_request" } },
  // R19, R20. The person's own approval, posted from the shell's own page: a code bound to the client, its
  // redirect_uri, its challenge and the person, sent to that redirect_uri.
  {
    id: "approve",
    for: OIDC,
    at: { person: true },
    on: { host: "shell", route: "approve", method: "POST", from: "same", query: "good" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },
  {
    id: "approve.access",
    for: ACCESS,
    at: { access: "good" },
    on: { host: "shell", route: "approve", method: "POST", from: "same", query: "good" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },
  // R19. Any other approval mints nothing: from another origin or a document, without a person, or a bad request.
  { id: "approve.bad", on: { host: "shell", route: "approve" }, do: { status: 403, says: "approval" } },

  // ---- Erga's own paths on the shell

  // R5, R14. A signed-in person's page reaches Erga as themself; when the shell's member cookie is missing (lost, or
  // under Access, where no callback set it), the answer sets it, so that the vouch can work.
  {
    id: "person.member",
    for: OIDC,
    at: { person: true, member: false },
    on: { ...PAGE_GET, route: "app" },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  { id: "person", for: OIDC, at: { person: true }, on: { host: "shell", route: ["app", "public"] }, do: { forward: "person" } },
  {
    id: "person.access.member",
    for: ACCESS,
    at: { access: "good", member: false },
    on: { ...PAGE_GET, route: "app" },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  { id: "person.access", for: ACCESS, at: { access: "good" }, on: { host: "shell", route: ["app", "public"] }, do: { forward: "person" } },
  // R5. The public paths answer anyone, as nobody.
  { id: "public", on: { host: "shell", route: "public" }, do: { forward: "none" } },
  // R4. Open: anyone reaches Erga, as nobody.
  { id: "open", for: OPEN, on: { host: "shell", route: "app" }, do: { forward: "none" } },
  // R25. Members only: a browser's page with no sign-in starts one, and returns to the same path.
  { id: "page.signin", for: OIDC_MEMBERS, on: { ...PAGE_GET, route: "app" }, to: { sets: ["sign-in"] }, do: { status: 302, goes: "idp" } },
  // R24. Members only: a script, an API call or a form post with no credential is refused, with a pointer to the
  // resource's metadata; it is never redirected.
  { id: "app.refuse", for: MEMBERS, on: { host: "shell", route: "app" }, do: { status: 401, says: "sign-in" } },

  // ---- a document's host (R13, R14, R15, R16)

  // R13. A member cookie lets the request reach the document as a member that names nobody: never as a person, and
  // never with an agent's token.
  { id: "content", at: { member: true }, on: { host: "content" }, do: { forward: "member" } },
  // R4. Open: anyone reaches a document's page, as nobody.
  { id: "content.open", for: OPEN, on: { host: "content" }, do: { forward: "none" } },
  // R15, R31. The hand-off just ended here and still no member cookie: the browser refuses it. Say so instead of
  // starting the hand-off again.
  {
    id: "content.mark",
    for: CROSS,
    at: { nonce: "mark" },
    on: { host: "content", page: true, method: "GET" },
    do: { status: 403, says: "cookies" },
  },
  // R14. Cross site: a page with no member cookie starts the hand-off with a fresh nonce, and goes to the shell's vouch.
  {
    id: "content.handoff",
    for: CROSS,
    on: { host: "content", page: true, method: "GET" },
    to: { sets: ["nonce"] },
    do: { status: 200, goes: "vouch" },
  },
  // R16, R25. Same site: off to the shell's vouch, which sets the member cookie itself; no nonce is needed.
  { id: "content.vouch", for: { site: "same" }, on: { host: "content", page: true, method: "GET" }, do: { status: 302, goes: "vouch" } },
  // R5, R24. A script on a document's host with no member cookie is refused, never redirected.
  { id: "content.refuse", on: { host: "content" }, do: { status: 401, says: "member" } },

  // ---- the accept host (R14, R27)

  // R14. A valid ticket, bound to this browser's nonce: the member cookie, the mark for the loop guard in place of the
  // nonce (so the ticket opens no second hand-off), and back to the document.
  {
    id: "accept",
    for: CROSS,
    at: { nonce: "nonce" },
    on: { host: "accept", route: "accept", query: "good" },
    to: { sets: ["member", "mark"], ends: ["nonce"] },
    do: { status: 200, goes: "back" },
  },
  // R27. Sign-out's hidden frame on the documents' site: only a frame there can end that site's member cookie (it is
  // partitioned under the shell's site), and the mark with it. It needs the cookie it ends (open: nothing to prove).
  {
    id: "accept.signout",
    for: CROSS,
    at: { member: true },
    on: { host: "accept", route: "sign-out", method: "GET" },
    to: { ends: ["member", "mark"] },
    do: { status: 200 },
  },
  {
    id: "accept.signout.open",
    for: { ...CROSS, ...OPEN },
    on: { host: "accept", route: "sign-out", method: "GET" },
    to: { ends: ["member", "mark"] },
    do: { status: 200 },
  },
  // R14. A forged, expired or leaked ticket, or one from another browser, opens nothing.
  { id: "accept.bad", for: CROSS, on: { host: "accept", route: "accept" }, do: { status: 400, says: "handoff" } },

  // R26. Anything else (another path on the accept host, the accept host of a same-site deployment, a hand-off path on
  // the shell) is not found.
  { id: "none", do: { status: 404 } },
] as const satisfies readonly GateRow[];

export type RowId = (typeof ROWS)[number]["id"];

/** Each row's requirement(s) and how sure the row is. `changed`: what phase 4 changed in it (REPORT.md). */
export const META: Record<RowId, { req: string; confidence: "sure" | "likely" | "judgment"; changed?: string }> = {
  health: { req: "R2", confidence: "sure" },
  "host.other": { req: "R28", confidence: "judgment" },
  custom: { req: "R3", confidence: "sure" },
  metadata: { req: "R18", confidence: "sure", changed: "C1" },
  register: { req: "R18", confidence: "likely", changed: "C1" },
  "register.bad": { req: "R18, R21", confidence: "likely", changed: "C1" },
  "token.code": { req: "R20, R12", confidence: "sure", changed: "C1" },
  "token.refresh": { req: "R22, R12", confidence: "sure", changed: "C1" },
  "token.bad": { req: "R6, R12, R20", confidence: "sure", changed: "C1" },
  "bearer.bad": { req: "R23", confidence: "likely", changed: "C6" },
  "bearer.denied": { req: "R12", confidence: "sure", changed: "C6" },
  "bearer.approves": { req: "R19", confidence: "sure", changed: "C6" },
  bearer: { req: "R18", confidence: "sure", changed: "C1, C6" },
  denied: { req: "R12", confidence: "sure", changed: "C10" },
  "denied.access": { req: "R12", confidence: "likely", changed: "C10" },
  device: { req: "R18", confidence: "likely", changed: "C2" },
  signin: { req: "R8, R25", confidence: "likely", changed: "C1" },
  "callback.ask": { req: "R8, R9", confidence: "sure", changed: "C1" },
  "callback.denied": { req: "R12", confidence: "sure", changed: "C1" },
  callback: { req: "R8, R10, R14, R16", confidence: "sure", changed: "C3" },
  "callback.error.open": { req: "R31", confidence: "likely", changed: "C5" },
  "callback.error": { req: "R31", confidence: "sure", changed: "C5" },
  "callback.bad": { req: "R8", confidence: "sure", changed: "C5" },
  "access.no-signin": { req: "R11", confidence: "judgment" },
  signout: { req: "R27", confidence: "likely", changed: "C4" },
  "signout.access": { req: "R27, R11", confidence: "likely", changed: "C4" },
  "signout.open": { req: "R27", confidence: "likely", changed: "C4" },
  "signout.cross": { req: "R27", confidence: "likely", changed: "C4" },
  "signout.cross.access": { req: "R27", confidence: "likely", changed: "C4" },
  "signout.cross.open": { req: "R27", confidence: "likely", changed: "C4" },
  vouch: { req: "R14", confidence: "sure", changed: "C3, C7" },
  "vouch.same": { req: "R16, R25", confidence: "judgment" },
  "vouch.same.access": { req: "R16, R25, R11", confidence: "judgment" },
  "vouch.signin": { req: "R25", confidence: "likely" },
  "vouch.signin.open": { req: "R25", confidence: "likely", changed: "C1" },
  "vouch.bad": { req: "R14, R26", confidence: "sure" },
  authorize: { req: "R19", confidence: "likely", changed: "C1, C11" },
  "authorize.access": { req: "R19, R11", confidence: "likely", changed: "C11" },
  "authorize.signin": { req: "R25", confidence: "likely" },
  "authorize.signin.open": { req: "R25", confidence: "likely", changed: "C1" },
  "authorize.bad": { req: "R21", confidence: "sure" },
  approve: { req: "R19, R20", confidence: "sure", changed: "C2, C8" },
  "approve.access": { req: "R19, R20, R11", confidence: "sure", changed: "C2, C8" },
  "approve.bad": { req: "R19", confidence: "sure" },
  "person.member": { req: "R5, R14", confidence: "likely", changed: "C3" },
  person: { req: "R5", confidence: "sure", changed: "C1" },
  "person.access.member": { req: "R5, R14, R11", confidence: "likely", changed: "C3" },
  "person.access": { req: "R5, R11", confidence: "sure" },
  public: { req: "R5", confidence: "likely" },
  open: { req: "R4", confidence: "sure", changed: "C1" },
  "page.signin": { req: "R25", confidence: "sure" },
  "app.refuse": { req: "R24", confidence: "sure" },
  content: { req: "R13", confidence: "sure", changed: "C1" },
  "content.open": { req: "R4", confidence: "likely", changed: "C1" },
  "content.mark": { req: "R15, R31", confidence: "likely" },
  "content.handoff": { req: "R14", confidence: "sure", changed: "C7" },
  "content.vouch": { req: "R16, R25", confidence: "judgment" },
  "content.refuse": { req: "R5, R24", confidence: "likely" },
  accept: { req: "R14", confidence: "sure", changed: "C7" },
  "accept.signout": { req: "R27", confidence: "likely", changed: "C4" },
  "accept.signout.open": { req: "R27", confidence: "likely", changed: "C4" },
  "accept.bad": { req: "R14", confidence: "sure", changed: "C9" },
  none: { req: "R26", confidence: "judgment" },
};

/** The deployments: every configuration (REPORT.md, "Deployments"). `real` says whether setup can make it today. */
export const SETUPS: readonly { readonly name: string; readonly setup: Setup; readonly real: boolean }[] = [
  { name: "open", setup: { open: true, idp: "oidc", site: "cross" }, real: true },
  { name: "oidc-same", setup: { open: false, idp: "oidc", site: "same" }, real: true },
  { name: "oidc-cross", setup: { open: false, idp: "oidc", site: "cross" }, real: true },
  { name: "access-cross", setup: { open: false, idp: "access", site: "cross" }, real: true },
  { name: "access-same", setup: { open: false, idp: "access", site: "same" }, real: false },
];

/** The rows that may answer (the first; the table has no `when`). */
export const rowsOf = (setup: Setup, shows: Shows, req: Req): GateRow[] => rowsFor(ROWS as readonly GateRow[], shows, req, setup);

/** The table's answer: the first row that fits. */
export function decide(setup: Setup, shows: Shows, req: Req): GateRow {
  const row = rowsOf(setup, shows, req)[0];
  if (!row) throw new Error("no row fits"); // `none` fits everything
  return row;
}
