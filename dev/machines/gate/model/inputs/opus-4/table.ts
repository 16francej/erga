// The gate's intent machine (gate-machine-opus-4): what the one check in front of every request to Erga should do,
// as rows of shared/machine.ts. The client keeps the state: `at` is what a request carries that opens (a signed value,
// unexpired by the gate's clock), `on` is the request (and, for the two second passes, what the platform or Erga
// answered), `to` is what the answer sets, ends and sends, and `do` is the answer. The rows are read from top to
// bottom; the first that fits answers. REPORT.md holds the requirements (R1...) that each row names, the threat model,
// and what phase 4 changed and why (the comment of a changed row says "phase 4").
//
// Vocabulary: dev/machines/VOCABULARY.md, plus the additions declared below (ADDITIONS). No word of it is redefined.
// A redirect is `status: 302` whether it is a 302 or a page that goes on by itself (the hand-off's hop): both send
// the browser to `goes`.

import type { Row } from "../../../../../../shared/machine.ts";

// ---------------------------------------------------------------- vocabulary additions

/** The words this table adds to dev/machines/VOCABULARY.md, with their meanings. */
export const ADDITIONS = {
  "at.signin": "The request has a valid sign-in cookie (a sign-in in progress that the gate started in this browser, 10 minutes).",
  "at.access":
    'Cloudflare Access\'s proof on the request: "none"; "good", a JWT the team signed, for this application\'s audience, unexpired (the mount checks it); "bad", anything else, a header the client wrote itself among them.',
  "at.denied (reach)":
    "Not a new meaning, only its reach: `denied` is about the person the request would act as: the subject of the credential that counts (shell cookie, Access proof, bearer, a grant in the form), the person a member cookie or ticket came from, or the person the identity provider's answer names at the callback.",
  "on.answer":
    'The callback\'s second pass: what the platform\'s code exchange gave. "none": the first pass. "good": a person, from an ID token that the issuer gave this client over TLS (iss, aud, exp checked). "bad": nothing (the issuer refused).',
  "on.asks":
    'What Erga\'s answer asks of the gate, on the shell (only the gate signs): "none"; "code" (a person approved an agent at /oauth/authorize); "deny" (refused it); "token" (a person makes an agent token on the page); "out" (sign-out).',
  "on.route kinds":
    "health (/api/health, where the deployment names it); metadata (/.well-known/oauth-*); register (/oauth/register); token (/oauth/token); device (/oauth/device_authorization and its poll); open (files that are everyone's: /llms.txt, the bridge's installer); authorize (/oauth/authorize); sign-in, callback, vouch (the gate's paths on the shell); accept, sign-out (the gate's paths on the accept host); edge (any other /_edge/ path); app (any other path of the shell or of a document's host); public (any path of a custom or other host).",
  "on.query kinds":
    'sign-in: "good" (names an issuer of this deployment) or "bad". callback: "good" (its state is this browser\'s sign-in, with a code), "error" (its state is this browser\'s sign-in, and the issuer sent an error), "stray" (a state that isn\'t this browser\'s sign-in), "bad" (none). vouch: "good" (a nonce\'s hash and a return on a document\'s host) or "bad". accept: "good" (a ticket that verifies, whose hash is a nonce this browser holds, and a return on a document\'s host), "stray" (a ticket that verifies, for a nonce this browser doesn\'t hold), "bad". authorize: "good" (response_type code, a client, an allowed redirect address, an S256 challenge) or "bad".',
  "on.form kinds":
    '"none": the body isn\'t read yet (first pass). token: "code" (a code that verifies, for this client and redirect, with the verifier of its challenge), "refresh" (a refresh grant that verifies, for this client), "bad". register: "good" (redirect addresses that are loopback, a known app\'s, the device page, or the deploy\'s list) or "bad".',
  "to.sends": 'Adds "client" (a client registration: its client_id).',
  "do.goes":
    'Where a redirect leads: "idp" (the issuer\'s authorization endpoint), "signin" (the gate\'s sign-in, or Erga\'s page of providers, or behind Access a page of the shell that Access guards, with this address to come back to), "return" (the address the flow started at, on this deployment), "home" ("/"), "vouch", "accept", "client" (the agent app\'s redirect address).',
} as const;

// ---------------------------------------------------------------- the types

/** The deployment. Open deployments sign in with GitHub or Google: idp "oidc" (issuers that the gate drives). */
export type Setup = { readonly open: boolean; readonly idp: "oidc" | "access"; readonly site: "same" | "cross" };

/** What the request carries that opens. */
export type Carried = {
  readonly person: boolean;
  readonly member: boolean;
  readonly bearer: "none" | "good" | "bad";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
  readonly signin: boolean;
  readonly access: "none" | "good" | "bad";
};

export type Host = "shell" | "content" | "accept" | "custom" | "other";
export type Route =
  | "health"
  | "metadata"
  | "register"
  | "token"
  | "device"
  | "open"
  | "authorize"
  | "sign-in"
  | "callback"
  | "vouch"
  | "accept"
  | "sign-out"
  | "edge"
  | "app"
  | "public";
export type Method = "GET" | "POST";
export type Query = "none" | "good" | "bad" | "stray" | "error";
export type Form = "none" | "good" | "bad" | "code" | "refresh";
export type Asks = "none" | "code" | "deny" | "token" | "out";

/** The request. */
export type Request = {
  readonly host: Host;
  readonly route: Route;
  readonly method: Method;
  readonly page: boolean;
  readonly query: Query;
  readonly form: Form;
  readonly answer: "none" | "good" | "bad";
  readonly asks: Asks;
};

export type Cookie = "shell" | "member" | "sign-in" | "nonce" | "mark";
export type Signed = "ticket" | "code" | "token" | "refresh" | "client";
/** What the answer sets, clears and sends. (`nonce` and `mark` are one cookie: setting the mark ends the nonce.) */
export type To = { readonly sets?: readonly Cookie[]; readonly ends?: readonly Cookie[]; readonly sends?: readonly Signed[] };
export type Caller = "person" | "agent" | "member" | "none";
export type Goes = "idp" | "signin" | "return" | "home" | "vouch" | "accept" | "client";
/** The answer: forward to Erga as a caller, answer by itself, or ask the platform to read the body or call out. */
export type Do =
  | { readonly forward: Caller }
  | { readonly status: number; readonly goes?: Goes; readonly says?: string }
  | { readonly ask: "form" | "exchange" };

export type GateRow = Row<Carried, Request, To, Do, Setup>;

const MO = { open: false } as const;
/** The person's proof: the shell cookie where the gate signs people in, Access's proof behind Access. */
const SHELL_PROOF = { idp: "oidc", person: true } as const;
const ACCESS_PROOF = { idp: "access", access: "good" } as const;

/**
 * A row about a signed-in person, twice: with the shell cookie (OIDC, and open deployments), and with Access's proof
 * (behind Access, where the gate has no shell cookie, and a shell cookie counts for nothing). The second's id ends in
 * ".access". (phase 4: Access's proof counts on each request; see REPORT.md, change C2.)
 */
function person<const R extends Omit<GateRow, "for" | "at"> & { for?: { open?: boolean; site?: "same" | "cross" }; at?: Partial<Carried> }>(
  row: R
) {
  return [
    { ...row, for: { ...row.for, idp: SHELL_PROOF.idp }, at: { ...row.at, person: true } },
    { ...row, id: `${row.id}.access`, for: { ...row.for, idp: ACCESS_PROOF.idp }, at: { ...row.at, access: "good" } },
  ] as const;
}

// ---------------------------------------------------------------- the rows

export const GATE = [
  // ---- before anything else

  // The deployer's health check must pass whatever the request carries: the report goes on to Erga as nobody, and
  // names nobody. (R30, sure; phase 4: forwarded, not answered by the gate, C9)
  { id: "health", for: MO, on: { host: "shell", route: "health", method: "GET" }, do: { forward: "none" } },

  // A published custom domain serves a public site written by anyone: no credential counts there, nothing is set.
  // (R27, sure)
  { id: "public.site", on: { host: "custom" }, do: { forward: "none" } },
  // Any other host: an open deployment lets it through as nobody (Erga answers it) ... (R2, R28, likely)
  { id: "other.open", for: { open: true }, on: { host: "other" }, do: { forward: "none" } },
  // ... a members-only one answers nothing there: a second address of the same Worker (workers.dev) must not be a
  // way around the sign-in. (R4, R28, sure; phase 4, C7)
  { id: "other.closed", for: MO, on: { host: "other" }, do: { status: 404 } },

  // ---- the agents' open addresses on the shell: no cookie counts on them

  // An agent with nothing yet must be able to discover the authorization server (RFC 8414, RFC 9728). (R17, sure)
  { id: "metadata", on: { host: "shell", route: "metadata" }, do: { status: 200 } },
  // Registration and the token endpoint take a POST. (R18, R19, sure)
  { id: "agents.method", on: { host: "shell", route: ["register", "token"], method: "GET" }, do: { status: 405 } },
  // The gate reads no body: it asks the platform for it, and decides on the second pass. (R34, sure)
  { id: "agents.read", on: { host: "shell", route: ["register", "token"], form: "none" }, do: { ask: "form" } },
  // Open registration (RFC 7591) keeps nothing; it only refuses redirect addresses that authorize would refuse.
  // (R18, sure; phase 4: no signed binding, C10)
  { id: "register.good", on: { host: "shell", route: "register", form: "good" }, to: { sends: ["client"] }, do: { status: 201 } },
  // Any other registration (an address that authorize would refuse, or no usable body) gets nothing. (R18, sure)
  { id: "register.bad", on: { host: "shell", route: "register" }, do: { status: 400 } },
  // A removed person's grants mint nothing more. (R24, sure)
  { id: "token.denied", at: { denied: true }, on: { host: "shell", route: "token", form: ["code", "refresh"] }, do: { status: 400 } },
  // A code with the verifier of its challenge, or a refresh grant: a token and a refresh that ends with the grant, so
  // no chain of refreshes outlives the person's approval. (R19, R20, R22, sure)
  {
    id: "token.grant",
    on: { host: "shell", route: "token", form: ["code", "refresh"] },
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },
  // Anything else mints nothing; a cookie never counts at the token endpoint. (R22, sure)
  { id: "token.bad", on: { host: "shell", route: "token" }, do: { status: 400 } },

  // ---- the gate's sign-in (where it drives one: OIDC and open deployments)

  // Behind Access, Access signs people in before the gate: the gate has no sign-in or callback. (R6, sure; phase 4, C2)
  { id: "edge.access", for: { idp: "access" }, on: { host: "shell", route: ["sign-in", "callback"] }, do: { status: 404 } },
  // A sign-in names one of the deployment's issuers. (R5, sure)
  { id: "signin.bad", on: { host: "shell", route: "sign-in", query: "bad" }, do: { status: 404 } },
  // The start: state and a PKCE verifier in a short-lived cookie of this browser, and off to the issuer. A person
  // already signed in may sign in again (as someone else). (R5, R7, sure; phase 4: no shortcut when signed in, C11)
  { id: "signin.start", on: { host: "shell", route: "sign-in" }, to: { sets: ["sign-in"] }, do: { status: 302, goes: "idp" } },
  // A callback whose state isn't this browser's sign-in signs nobody in: login CSRF, or a stale tab. It leaves the
  // browser's own sign-in in progress alone, so a stray callback can't cancel it. (R5, R7, P2, sure; phase 4, C12)
  { id: "callback.stray", on: { host: "shell", route: "callback", query: ["stray", "bad", "none"] }, do: { status: 400 } },
  // The issuer refused this browser's sign-in, in an open deployment: back to the page of providers, which says so and
  // starts nothing by itself. (R5, R32, likely; phase 4, C13)
  {
    id: "callback.error.open",
    for: { open: true },
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "signin" },
  },
  // Members-only: say so here, and end the sign-in. A redirect home would start the same refused sign-in again, around
  // and around (finding F3). (R5, R32, sure)
  { id: "callback.error", on: { host: "shell", route: "callback", query: "error" }, to: { ends: ["sign-in"] }, do: { status: 400 } },
  // The state is this browser's: the platform trades the code with the sign-in's verifier. (R5, R34, sure)
  { id: "callback.exchange", on: { host: "shell", route: "callback", query: "good", answer: "none" }, do: { ask: "exchange" } },
  // A removed person passes their issuer, not the gate: no cookie of any kind. (R24, sure)
  {
    id: "callback.denied",
    at: { denied: true },
    on: { host: "shell", route: "callback", query: "good", answer: "good" },
    to: { ends: ["sign-in"] },
    do: { status: 403 },
  },
  // Signed in: the shell cookie, and the member cookie (same-site: on the shell's domain, for the documents' hosts;
  // other site: the copy only the vouch reads), and back where the sign-in started. (R5, R8, R12, R13, sure)
  {
    id: "callback.done",
    on: { host: "shell", route: "callback", query: "good", answer: "good" },
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "return" },
  },
  // The exchange gave nobody: nobody signs in, and the sign-in ends. (R5, R7, sure)
  { id: "callback.unverified", on: { host: "shell", route: "callback" }, to: { ends: ["sign-in"] }, do: { status: 400 } },

  // ---- the hand-off, shell side: the vouch (content on another site)

  // Same-site has no hand-off. (R13, sure)
  { id: "vouch.same", for: { site: "same" }, on: { host: "shell", route: "vouch" }, do: { status: 404 } },
  // A removed person's browser gets no ticket. (R24, sure)
  { id: "vouch.denied", at: { member: true, denied: true }, on: { host: "shell", route: "vouch" }, do: { status: 403 } },
  // A vouch must name a nonce and a document's address, or it would send a ticket elsewhere. (R14, R15, sure)
  { id: "vouch.bad", at: { member: true }, on: { host: "shell", route: "vouch", query: "bad" }, do: { status: 400 } },
  // A member's browser loading the vouch as a page: a ticket for its nonce, to the accept host only. The proof is the
  // member copy on the shell (SameSite=None: the vouch runs in another site's frame, where no Lax cookie goes), not
  // the shell cookie, which stays Lax. (R13, R14, sure; phase 4: member copy, C4)
  {
    id: "vouch.ticket",
    at: { member: true },
    on: { host: "shell", route: "vouch", page: true },
    to: { sends: ["ticket"] },
    do: { status: 302, goes: "accept" },
  },
  // No member here and a page: sign in first, and come back to the vouch. Behind Access too: there "signin" is a page
  // of the shell that Access guards, which comes back here (finding F5). (R31, sure; Access: judgment)
  { id: "vouch.signin", on: { host: "shell", route: "vouch", page: true }, do: { status: 302, goes: "signin" } },
  // Else nothing: a script never gets a ticket. (R13, judgment)
  { id: "vouch.nobody", on: { host: "shell", route: "vouch" }, do: { status: 401 } },

  // Any other path of the gate's on the shell. (R4, sure)
  { id: "edge.other", on: { host: "shell", route: ["edge", "accept", "sign-out"] }, do: { status: 404 } },

  // ---- an agent's token on the shell

  // A bad or expired token is refused (RFC 6750 §3.1), never read as "no token" and never passed on to a cookie.
  // (R23, sure; phase 4: on every address that counts a caller, C8)
  { id: "bearer.bad", at: { bearer: "bad" }, on: { host: "shell", route: ["app", "authorize", "open", "device"] }, do: { status: 401 } },
  // A removed person's agents stop at once. (R24, sure)
  {
    id: "bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell", route: ["app", "authorize", "open", "device"] },
    do: { status: 401 },
  },
  // A good token decides alone: the agent, whatever cookie comes with it. (R22, R23, sure)
  { id: "bearer.agent", at: { bearer: "good" }, on: { host: "shell", route: ["app", "open"] }, do: { forward: "agent" } },

  // ---- a signed-in person on the shell (no token)

  // A removed person's proof stops working at once. (R24, sure)
  ...person({
    id: "shell.denied",
    at: { bearer: "none", denied: true },
    on: { host: "shell", route: ["app", "authorize", "open", "device"] },
    do: { status: 401 },
  }),
  // The device flow's start and poll need storage that the gate hasn't: they go on to Erga as nobody, which keeps the
  // device codes; the token itself comes from the code flow, at the gate. (R21, R33, sure; phase 4, C6. After the removed
  // person's refusal: a removed person's proof gets nothing anywhere, R24)
  { id: "device", on: { host: "shell", route: "device", method: "POST" }, do: { forward: "none" } },
  // An authorize request that isn't whole is refused here, never redirected to an address nobody checked (RFC 6749
  // §4.1.2.1). (R15, R19, sure)
  ...person({ id: "authorize.bad", at: { bearer: "none" }, on: { host: "shell", route: "authorize", query: "bad" }, do: { status: 400 } }),
  // Erga approved, on the person's POST from its own page: the gate signs a code for the grant, bound to the client,
  // the redirect and the challenge, and sends the browser back to the app. (R19, R22, sure; phase 4: Erga decides, the
  // gate signs, C5)
  ...person({
    id: "authorize.code",
    at: { bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", asks: "code" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  }),
  // Erga refused: the app hears access_denied. (R19, sure)
  ...person({
    id: "authorize.deny",
    at: { bearer: "none" },
    on: { host: "shell", route: "authorize", method: "POST", asks: "deny" },
    do: { status: 302, goes: "client" },
  }),
  // A whole authorize request from a signed-in person: Erga shows the approval and decides. (R19, sure; phase 4, C5)
  ...person({ id: "authorize.person", at: { bearer: "none" }, on: { host: "shell", route: "authorize" }, do: { forward: "person" } }),
  // A person makes an agent token on the page (their POST): the gate signs it. (R22, sure)
  ...person({
    id: "shell.token",
    at: { bearer: "none" },
    on: { host: "shell", route: "app", method: "POST", asks: "token" },
    to: { sends: ["token"] },
    do: { forward: "person" },
  }),
  // Sign-out ends the gate's cookies on the shell (and the member copy). (R11, sure; phase 4: Erga's page asks, C3)
  ...person({
    id: "shell.out",
    at: { bearer: "none" },
    on: { host: "shell", route: "app", asks: "out" },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  }),
  // A person's page that came with no member cookie gets one: a browser that lost it, and behind Access every first
  // page (there is no callback). (R12, R13, R31, sure; phase 4, C2)
  ...person({
    id: "shell.member",
    at: { bearer: "none", member: false },
    on: { host: "shell", route: "app", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  }),
  // A signed-in person reaches Erga as themselves. (R1, R8, sure)
  ...person({ id: "shell.person", at: { bearer: "none" }, on: { host: "shell", route: ["app", "open"] }, do: { forward: "person" } }),

  // ---- nobody signed in, on the shell

  // The files that are everyone's go on as nobody. (R4, sure)
  { id: "open.none", on: { host: "shell", route: "open", method: "GET" }, do: { forward: "none" } },
  // An approval needs a person: a page goes to sign in, and back. (R19, R31, sure)
  {
    id: "authorize.signin",
    for: { idp: "oidc" },
    on: { host: "shell", route: "authorize", page: true },
    do: { status: 302, goes: "signin" },
  },
  // Nobody signed in, and a script (or behind Access, which guards authorize itself): refused. (R19, sure)
  { id: "authorize.nobody", on: { host: "shell", route: "authorize" }, do: { status: 401 } },
  // Sign-out on an open deployment with nobody signed in still ends the cookies. (R11, sure; phase 4, C1)
  {
    id: "shell.out.open",
    for: { open: true },
    on: { host: "shell", route: "app", asks: "out" },
    to: { ends: ["shell", "member"] },
    do: { forward: "none" },
  },
  // Anyone else on an open deployment's shell goes on to Erga as nobody. (R2, sure; phase 4, C1)
  { id: "shell.open", for: { open: true }, on: { host: "shell" }, do: { forward: "none" } },
  // Members-only, a page: off to sign in, and back to this address. (R4, R31, sure)
  { id: "shell.signin", for: { ...MO, idp: "oidc" }, on: { host: "shell", page: true }, do: { status: 302, goes: "signin" } },
  // Anything else, and behind Access (where Access signs in before the gate, so a request with no proof here came on
  // a path Access lets through): refused. (R4, R6, sure; phase 4, C2)
  { id: "shell.nobody", on: { host: "shell" }, do: { status: 401 } },

  // ---- the hand-off, accept side (content on another site)

  // Same-site has no accept host. (R13, sure)
  { id: "accept.same", for: { site: "same" }, on: { host: "accept" }, do: { status: 404 } },
  // A removed person's ticket opens nothing. (R24, sure)
  { id: "accept.denied", at: { denied: true }, on: { host: "accept", route: "accept", query: "good" }, do: { status: 403 } },
  // The ticket's nonce is this browser's: the member cookie for the documents' site, and the mark (in the nonce's
  // cookie, so the nonce is used up), and back to the document. (R13, R14, R16, sure)
  {
    id: "accept.member",
    on: { host: "accept", route: "accept", query: "good" },
    to: { sets: ["member", "mark"] },
    do: { status: 302, goes: "return" },
  },
  // A ticket whose nonce this browser doesn't hold is a leaked or replayed one; a bad one is nothing. (R14, R15, sure)
  { id: "accept.refused", on: { host: "accept", route: "accept" }, do: { status: 400 } },
  // Sign-out's frame on the accept host, in an open deployment: the documents' member cookie and the mark end, for
  // anyone. (R11, sure; phase 4, C3)
  {
    id: "accept.out",
    for: { open: true },
    on: { host: "accept", route: "sign-out" },
    to: { ends: ["member", "nonce"] },
    do: { status: 200 },
  },
  // Members-only: only a browser that holds the member cookie gets it ended, so the frame tells nobody anything.
  // (R11, sure; phase 4, C3)
  {
    id: "accept.out.member",
    at: { member: true },
    on: { host: "accept", route: "sign-out" },
    to: { ends: ["member", "nonce"] },
    do: { status: 200 },
  },
  // The accept host has no other address. (R13, sure)
  { id: "accept.other", on: { host: "accept" }, do: { status: 404 } },

  // ---- a document's host

  // The gate's own paths never reach a document's host. (R4, sure)
  {
    id: "content.edge",
    on: { host: "content", route: ["sign-in", "callback", "vouch", "accept", "sign-out", "edge"] },
    do: { status: 404 },
  },
  // A removed person's member cookie stops working. (R24, likely)
  { id: "content.denied", at: { member: true, denied: true }, on: { host: "content" }, do: { status: 403 } },
  // A member reaches the documents, as a member who names nobody: a document's script can't learn or act as the
  // person. (R9, R10, sure)
  { id: "content.member", at: { member: true }, on: { host: "content" }, do: { forward: "member" } },
  // Open deployment: anyone, as nobody. (R2, sure)
  { id: "content.open", for: { open: true }, on: { host: "content" }, do: { forward: "none" } },
  // The hand-off just finished and the member cookie still isn't here: this browser drops it. Stop, rather than loop.
  // (R32, sure)
  { id: "content.loop", for: { site: "cross" }, at: { nonce: "mark" }, on: { host: "content", page: true }, do: { status: 401 } },
  // Other site, a page: a nonce in a cookie of the documents' site, and on to the shell's vouch. (R13, sure; phase 4:
  // the nonce is set here, not on the accept host, C4)
  {
    id: "content.handoff",
    for: { site: "cross" },
    on: { host: "content", page: true },
    to: { sets: ["nonce"] },
    do: { status: 302, goes: "vouch" },
  },
  // Same-site, a page: sign in at the shell, which sets the member cookie on the shared domain, and come back. A page
  // that only says "sign in, then open the document again" sends the person elsewhere to fix it (AGENTS.md rule 4;
  // finding F6). (R12, R31, likely)
  { id: "content.signin", for: { site: "same" }, on: { host: "content", page: true }, do: { status: 302, goes: "signin" } },
  // A script or an API call with no member cookie. (R9, sure)
  { id: "content.nobody", on: { host: "content" }, do: { status: 401 } },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE)[number]["id"];
