// The gate's intent machine (gate-machine-opus-1): what the one check in front of every request to Erga should do, in
// every deployment. Written from the goals and the threat model (REPORT.md, phases 1 to 3) before the implementation
// was read. Phase 4 changed only the rows marked "(phase 4: Cn)"; REPORT.md gives each change's reason, which is
// never "the code does this".
//
// The client keeps the state (shared/machine.ts): `at` is what the request carries, and a credential counts only when
// its signature is the edge key's, it is of its own kind, and it has not expired. `on` is the request. `to` is what
// the answer sets, ends and sends; `do` is the answer. The first row that fits answers. Every row has a sentence above
// it that says why it exists, then `R<n>` (its requirement in REPORT.md) and its confidence: sure, likely, judgment.
//
// Vocabulary: dev/machines/VOCABULARY.md. The additions, each declared here with its meaning (no existing word is
// redefined):
//
//   for.idp     for an open deployment, "oidc" means the gate's sign-in with Erga's providers (GitHub, Google).
//   at.member   (no new value) on the shell, the shell's own copy of the member cookie, SameSite=None, which the vouch
//               reads in a frame (a Lax cookie never comes with that request); on a content or accept host, the
//               content site's member cookie.
//   at.signin   "none" | "good": the request carries a valid sign-in cookie (state and PKCE verifier of a sign-in in
//               progress, 10 minutes) on the shell.
//   at.access   "none" | "good" | "bad": Cloudflare Access's assertion of who the person is. "good": verified, for this
//               deployment's team and audience, unexpired. "bad": present but not that. Counts only under idp "access".
//   at.bearer   adds "other": a value the edge key signed, but of another kind (a shell cookie, a refresh token, a
//               code, a ticket) presented as an agent token. It must count as nothing.
//   at.denied   (no new value) the identity that the credential the request would count names is on the deny list.
//               For a callback that has been exchanged, the identity the issuer gave.
//   on.route    the kinds this table uses, with their paths:
//                 health    the platform's health report (GET /api/health)
//                 metadata  RFC 8414 / RFC 9728 metadata (/.well-known/oauth-*)
//                 register  RFC 7591 dynamic client registration (/oauth/register)
//                 token     the token endpoint (/oauth/token)
//                 device    RFC 8628 start and poll, which Erga's server keeps (POST /oauth/device_authorization[/poll])
//                 public    what an agent's machine fetches before it has a token (/llms.txt, /bridge/*)
//                 signin    the gate's start of a sign-in (/_edge/sign-in)
//                 callback  the issuer's return (/_edge/callback)
//                 signout   Erga's sign-out, whose answer asks the gate to end its cookies (shell); the content site's
//                           sign-out, which the sign-out page loads in a frame (accept host: /_edge/sign-out)
//                 vouch     the shell signs a ticket for a content browser's nonce (/_edge/vouch)
//                 accept    the accept host takes a ticket (/_edge/accept)
//                 authorize a person's approval page for an agent (GET /oauth/authorize): Erga's page
//                 grant     the approval (POST /oauth/authorize), whose answer from Erga asks the gate to sign a code
//                 paste     a person makes a token on the tokens page; Erga's answer asks the gate to sign it
//                 app       anything else: Erga's pages and API
//   on.method   "GET" | "POST".
//   on.query    adds "foreign": a value the edge key signed, unexpired, but bound to another browser (a ticket for
//               another nonce, a callback whose state isn't this browser's sign-in); "exchanged": the platform's own
//               code exchange answered with the issuer's identity for this sign-in; "error": the issuer's error answer
//               (the person canceled); "none": no value.
//   on.form     "none" | "unread" (the gate has not read the body yet) | "code" (a valid code, its PKCE verifier, its
//               client and redirect) | "refresh" (a valid refresh token of its client) | "bad" (anything else).
//   to.sends    adds "client": a registered client's ID (stateless: the gate makes it and keeps nothing).
//   do.goes     where a redirect leads (a 302, or a page that goes on by itself): "idp" (the issuer's authorize
//               endpoint), "back" (where the sign-in started, on this site only), "signin" (the start of a sign-in:
//               the gate's, or Erga's page of providers), "vouch" (the shell's vouch, with the nonce's hash), "accept"
//               (the accept host, with the ticket), "doc" (the document the hand-off started from), "client" (the
//               agent's registered redirect, or Erga's device page).
//   do.ask      "body": read the request's body and call again; "exchange": exchange the callback's code at the
//               issuer (with the sign-in's PKCE verifier) and call again with the identity.

import type { Row } from "../../../../../../shared/machine.ts";

export type Setup = { readonly open: boolean; readonly idp: "oidc" | "access"; readonly site: "same" | "cross" };

export type Carry = {
  readonly person: boolean;
  readonly access: "none" | "good" | "bad";
  readonly signin: "none" | "good";
  readonly member: boolean;
  readonly bearer: "none" | "good" | "bad" | "other";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
};

export type Route =
  | "health"
  | "metadata"
  | "register"
  | "token"
  | "device"
  | "public"
  | "signin"
  | "callback"
  | "signout"
  | "vouch"
  | "accept"
  | "authorize"
  | "grant"
  | "paste"
  | "app";

export type Ask = {
  readonly host: "shell" | "content" | "accept" | "custom" | "other";
  readonly route: Route;
  readonly method: "GET" | "POST";
  readonly page: boolean;
  readonly query: "none" | "good" | "bad" | "foreign" | "exchanged" | "error";
  readonly form: "none" | "unread" | "code" | "refresh" | "bad";
};

export type Cred = "shell" | "member" | "sign-in" | "nonce" | "mark" | "ticket" | "code" | "token" | "refresh" | "client";
export type To = { readonly sets?: readonly Cred[]; readonly ends?: readonly Cred[]; readonly sends?: readonly Cred[] };
export type Place = "idp" | "back" | "signin" | "vouch" | "accept" | "doc" | "client";
export type Do =
  | { readonly forward: "person" | "agent" | "member" | "none" }
  | { readonly status: number; readonly goes?: Place; readonly says?: string }
  | { readonly ask: "body" | "exchange" };

export type GateRow = Row<Carry, Ask, To, Do, Setup>;

/** The routes that only the shell answers: the agents' addresses, the sign-in, and a person's approvals. */
export const SHELL_ONLY = [
  "metadata",
  "register",
  "token",
  "device",
  "public",
  "signin",
  "callback",
  "vouch",
  "authorize",
  "grant",
  "paste",
] as const;
/** The routes whose answer a person's approval makes a credential of: never an agent's. */
export const APPROVALS = ["authorize", "grant", "paste"] as const;

const oidc = { idp: "oidc" } as const;
const access = { open: false, idp: "access" } as const;
const members = { open: false } as const;
const cross = { site: "cross" } as const;
const crossMembers = { open: false, site: "cross" } as const;

export const GATE = [
  // ------------------------------------------------------------ hosts and checks that hold in every deployment

  // The platform's health probe must answer whatever the request carries, or a removed cookie or a stale token could
  // fail a deploy's check. Only on the shell: nothing probes a document's host. R3 · sure (phase 4: C3)
  { id: "health", on: { host: "shell", route: "health", method: "GET" }, do: { forward: "none" } },
  // The gate's own paths answer on no host but their own: a published site or a stray host never starts a sign-in or
  // takes a ticket. R21 · likely (phase 4: C15)
  { id: "elsewhere.edge", on: { host: ["custom", "other"], route: ["signin", "callback", "vouch", "accept"] }, do: { status: 404 } },
  // A published custom domain is a public site of someone's: no Erga credential counts there, none is set. R18 · sure
  { id: "custom", on: { host: "custom" }, do: { forward: "none" } },
  // In an open deployment anyone comes in as nobody anyway: a host the gate doesn't name gets around nothing, and a
  // custom domain can be one the deploy hasn't named yet. R2, R19 · likely (phase 4: C5)
  { id: "other.open", for: { open: true }, on: { host: "other" }, do: { forward: "none" } },
  // Members-only, a host the deployment doesn't name (the platform's default name, a forged Host) gets nothing of Erga:
  // else it is a way around the sign-in. R19 · judgment
  { id: "other", on: { host: "other" }, do: { status: 404, says: "unknown-host" } },

  // ------------------------------------------------------------ the agents' open addresses (every deployment)

  // An agent discovers the authorization server before it has any token, and a stale token must not hide it. R17 · sure
  { id: "metadata", on: { host: "shell", route: "metadata" }, do: { status: 200 } },
  // Dynamic registration needs no person; the gate keeps no state, so the client's ID is made and kept nowhere. R17 · likely
  { id: "register", on: { host: "shell", route: "register", method: "POST" }, to: { sends: ["client"] }, do: { status: 201 } },
  // The gate can't read a body by itself: it asks the platform for the token request's form first. R12 · sure
  { id: "token.read", on: { host: "shell", route: "token", method: "POST", form: "unread" }, do: { ask: "body" } },
  // A code or refresh token of a removed person gives nothing: their agents stop at once. R16 · sure
  {
    id: "token.denied",
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", form: ["code", "refresh"] },
    do: { status: 400, says: "invalid_grant" },
  },
  // A valid code with its PKCE verifier, client and redirect gives a token and a refresh token. R12 · sure
  {
    id: "token.code",
    on: { host: "shell", route: "token", method: "POST", form: "code" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },
  // A valid refresh token gives a new pair: the agent keeps working without a person, until the grant's end. R15 · sure
  {
    id: "token.refresh",
    on: { host: "shell", route: "token", method: "POST", form: "refresh" },
    to: { sends: ["token", "refresh"] },
    do: { status: 200 },
  },
  // Anything else at the token endpoint (a forged, expired, foreign or unbound value) is refused as OAuth says. R12 · sure
  { id: "token.bad", on: { host: "shell", route: "token", method: "POST" }, do: { status: 400, says: "invalid_grant" } },
  // Registration and the token endpoint take only POST: a GET could leak a code into logs and history. R12 · likely
  { id: "agents.method", on: { host: "shell", route: ["register", "token"], method: "GET" }, do: { status: 405 } },
  // Device-code start and poll are Erga's (it keeps the pending rows); an agent with no browser reaches them with no
  // person, in every deployment, and a stale token doesn't stop it. R17 · sure (phase 4: C14)
  { id: "device", on: { host: "shell", route: "device", method: "POST" }, do: { forward: "none" } },

  // ------------------------------------------------------------ each route on its own host

  // A document's origin runs anyone's script: it answers none of the shell's routes, so no credential of the shell can
  // be minted or delivered there. R21 · likely
  { id: "content.misplaced", on: { host: "content", route: [...SHELL_ONLY, "accept"] }, do: { status: 404 } },
  // Same-site there is no accept host. R11 · likely
  { id: "accept.same", for: { site: "same" }, on: { host: "accept" }, do: { status: 404 } },
  // The accept host takes tickets and the content site's sign-out, nothing else. R21 · likely
  {
    id: "accept.misplaced",
    on: {
      host: "accept",
      route: [
        "health",
        "metadata",
        "register",
        "token",
        "device",
        "public",
        "signin",
        "callback",
        "vouch",
        "authorize",
        "grant",
        "paste",
        "app",
      ],
    },
    do: { status: 404 },
  },
  // The shell has no accept: a ticket is delivered only to the accept host, which has no documents. R9 · likely
  { id: "shell.accept", on: { host: "shell", route: "accept" }, do: { status: 404 } },
  // An open deployment has no members-only content, so no hand-off. R2 · judgment (phase 4: question Q3)
  { id: "handoff.open", for: { open: true }, on: { route: ["vouch", "accept"] }, do: { status: 404 } },
  // Same-site, the sign-in sets the member cookie for the content site itself: no hand-off routes. R11 · likely
  { id: "handoff.same", for: { site: "same" }, on: { route: ["vouch", "accept"] }, do: { status: 404 } },
  // Under Access, Access signs people in: a gate sign-in or callback there would be a second identity provider that
  // the deployment didn't choose (mix-up). R6 · sure
  { id: "access.edge", for: access, on: { route: ["signin", "callback"] }, do: { status: 404 } },

  // ------------------------------------------------------------ the sign-in (the gate's: OIDC, and open deployments)

  // Starting a sign-in binds it to this browser: state and PKCE verifier in a short sign-in cookie. R5 · sure
  { id: "signin", for: oidc, on: { host: "shell", route: "signin" }, to: { sets: ["sign-in"] }, do: { status: 302, goes: "idp" } },
  // A removed person who signs in again at the issuer gets no proof of any kind. R16 · sure
  {
    id: "callback.denied",
    for: oidc,
    at: { signin: "good", denied: true },
    on: { host: "shell", route: "callback", query: "exchanged" },
    to: { ends: ["sign-in"] },
    do: { status: 403, says: "removed" },
  },
  // The issuer's identity for this browser's own sign-in becomes the shell cookie, with the member cookie (same-site:
  // the content site's own; cross-site: the shell's copy that the vouch reads). R5, R7, R11 · sure (phase 4: C2)
  {
    id: "callback.done",
    for: oidc,
    at: { signin: "good" },
    on: { host: "shell", route: "callback", query: "exchanged" },
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "back" },
  },
  // A callback whose state is this browser's sign-in asks the platform to exchange the code (with the verifier). R5 · sure
  {
    id: "callback.exchange",
    for: oidc,
    at: { signin: "good" },
    on: { host: "shell", route: "callback", query: "good" },
    do: { ask: "exchange" },
  },
  // The person canceled at the issuer, in an open deployment: back to Erga's page of providers, where a person has to
  // choose again (no loop), with this sign-in ended. R5, P9 · likely (phase 4: C11)
  {
    id: "callback.cancel",
    for: { open: true, idp: "oidc" },
    at: { signin: "good" },
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "signin" },
  },
  // Members-only, the gate's sign-in goes straight to the issuer: after its error the gate shows a page, or an issuer
  // that answers every request with an error would send the browser around for ever. P9 · likely (phase 4: C11)
  {
    id: "callback.error",
    for: { open: false, idp: "oidc" },
    at: { signin: "good" },
    on: { host: "shell", route: "callback", query: "error" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "sign-in-canceled" },
  },
  // Any other callback (no sign-in cookie, another browser's state, a forged or expired one, a code the issuer
  // refuses) sets nothing: that is what stops login CSRF and session swapping. R5 · sure
  {
    id: "callback.bad",
    for: oidc,
    on: { host: "shell", route: "callback" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "bad-sign-in" },
  },

  // ------------------------------------------------------------ the hand-off's vouch (shell, cross-site)

  // A removed person's member copy vouches for nothing. R16 · judgment (it needs the copy to carry who it was for)
  {
    id: "vouch.denied",
    for: crossMembers,
    at: { member: true, denied: true },
    on: { host: "shell", route: "vouch" },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },
  // The vouch runs in the shell's frame after a page of another site, so no Lax cookie comes with it: the shell's
  // SameSite=None member copy is its proof. It signs a ticket for this browser's nonce, to the accept host only.
  // R9 · sure (phase 4: C2)
  {
    id: "vouch",
    for: crossMembers,
    at: { member: true },
    on: { host: "shell", route: "vouch", query: "good" },
    to: { sends: ["ticket"] },
    do: { status: 302, goes: "accept" },
  },
  // A vouch with no valid nonce or document address signs nothing. R9 · sure
  {
    id: "vouch.bad",
    for: crossMembers,
    at: { member: true },
    on: { host: "shell", route: "vouch" },
    do: { status: 400, says: "bad-nonce" },
  },
  // No member copy: a page goes to sign in (a tab can; a frame shows the issuer's refusal), with the gate's sign-in. R1 · likely (phase 4: C12)
  {
    id: "vouch.page",
    for: { ...crossMembers, idp: "oidc" },
    on: { host: "shell", route: "vouch", page: true },
    do: { status: 302, goes: "signin" },
  },
  // Else the vouch refuses: Access bypasses this path, and a script can't follow a sign-in. R1, R25 · sure (phase 4: C12)
  { id: "vouch.none", for: crossMembers, on: { host: "shell", route: "vouch" }, do: { status: 401, says: "sign-in" } },

  // ------------------------------------------------------------ agents' tokens (shell)

  // An agent never makes a token: a request with any bearer can't approve an agent, mint a code or make a pasted
  // token. R13 · sure (phase 4: C7)
  {
    id: "agent.approval",
    at: { bearer: ["good", "bad", "other"] },
    on: { host: "shell", route: [...APPROVALS] },
    do: { status: 403, says: "not-for-agents" },
  },
  // A removed person's agent stops at once, though its token has not expired. R16 · sure
  { id: "bearer.denied", at: { bearer: "good", denied: true }, on: { host: "shell" }, do: { status: 401, says: "invalid_token" } },
  // A good token is an agent acting for its person; Erga checks the grant behind it. R14 · sure
  { id: "bearer.good", at: { bearer: "good" }, on: { host: "shell" }, do: { forward: "agent" } },
  // A bad, expired or wrong-kind token is refused with 401: never a fallback to the browser's cookies, never a
  // redirect an agent can't follow. R14, R4 · sure (phase 4: C6, the shell only)
  { id: "bearer.bad", at: { bearer: ["bad", "other"] }, on: { host: "shell" }, do: { status: 401, says: "invalid_token" } },

  // ------------------------------------------------------------ a person on the shell

  // A removed person's shell cookie stops at once, and is ended with the member copy. R16 · sure
  {
    id: "person.denied",
    for: oidc,
    at: { person: true, denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "removed" },
  },
  // A removed person passes Access (its policy is not Erga's), but the gate's deny list still stops them. R16, R24 · sure
  {
    id: "access.denied",
    for: access,
    at: { access: "good", denied: true },
    on: { host: "shell" },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },
  // An Access assertion that doesn't verify (another team, another audience, expired, forged on a path Access
  // bypasses) counts as nothing, and is refused rather than sent around. R24 · likely
  { id: "access.bad", for: access, at: { access: "bad" }, on: { host: "shell" }, do: { status: 401, says: "bad-access" } },
  // Signing out: Erga's answer ends the shell cookie and the member copy (the sign-out page then loads the content
  // site's sign-out, and under Access goes to Access's own). R20 · likely (phase 4: C8)
  {
    id: "signout.person",
    for: oidc,
    at: { person: true },
    on: { host: "shell", route: "signout" },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },
  // The same under Access. R20 · likely (phase 4: C8)
  {
    id: "signout.access",
    for: access,
    at: { access: "good" },
    on: { host: "shell", route: "signout" },
    to: { ends: ["shell", "member"] },
    do: { forward: "person" },
  },
  // In an open deployment a browser with no sign-in can sign out too: it ends whatever is left. R20 · likely (phase 4: C8)
  {
    id: "signout.open",
    for: { open: true },
    on: { host: "shell", route: "signout" },
    to: { ends: ["shell", "member"] },
    do: { forward: "none" },
  },
  // Erga's approval, for a person signed in in this browser, becomes a code bound to the client, its redirect and its
  // PKCE challenge. R12, R13 · sure (phase 4: C1, open deployments too)
  {
    id: "grant",
    for: oidc,
    at: { person: true },
    on: { host: "shell", route: "grant" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },
  // The same under Access. R12, R13 · sure
  {
    id: "grant.access",
    for: access,
    at: { access: "good" },
    on: { host: "shell", route: "grant" },
    to: { sends: ["code"] },
    do: { status: 302, goes: "client" },
  },
  // A person makes a token to paste: Erga decides, the gate signs it. R12, R13 · sure (phase 4: C9)
  {
    id: "paste",
    for: oidc,
    at: { person: true },
    on: { host: "shell", route: "paste" },
    to: { sends: ["token"] },
    do: { forward: "person" },
  },
  // The same under Access. R12, R13 · sure (phase 4: C9)
  {
    id: "paste.access",
    for: access,
    at: { access: "good" },
    on: { host: "shell", route: "paste" },
    to: { sends: ["token"] },
    do: { forward: "person" },
  },
  // A person's page that came without the member copy gets it again: under Access there is no callback to set it,
  // and a browser that lost it could not open a document. R9, liveness · sure (phase 4: C2)
  {
    id: "person.member",
    for: oidc,
    at: { person: true, member: false },
    on: { host: "shell", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  // The same under Access. R9, liveness · sure (phase 4: C2)
  {
    id: "access.member",
    for: access,
    at: { access: "good", member: false },
    on: { host: "shell", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },
  // A signed-in person reaches Erga as themself. R1 · sure
  { id: "person", for: oidc, at: { person: true }, on: { host: "shell" }, do: { forward: "person" } },
  // Under Access, the verified assertion is the person, on every request. R1, R24 · likely
  { id: "access.person", for: access, at: { access: "good" }, on: { host: "shell" }, do: { forward: "person" } },
  // The approval page needs a person, in every deployment: a page signs in first and comes back. R12, R25 · sure (phase 4: C1)
  { id: "authorize.page", for: oidc, on: { host: "shell", route: "authorize", page: true }, do: { status: 302, goes: "signin" } },
  // Else the approval page refuses. R12, R25 · sure (phase 4: C1)
  { id: "authorize.none", on: { host: "shell", route: "authorize" }, do: { status: 401, says: "sign-in" } },
  // What an agent's machine fetches before it has a token loads with no person, and names nobody. R17 · likely (phase 4: C4)
  { id: "public.none", for: members, on: { host: "shell", route: "public" }, do: { forward: "none" } },
  // An approval with no person mints nothing, in every deployment, whatever Erga's answer would say. R12 · likely (phase 4: C16)
  { id: "grant.none", on: { host: "shell", route: "grant" }, do: { status: 403, says: "no-person" } },
  // Members-only, a token to paste with no person is refused before Erga. R12 · likely
  { id: "paste.none", for: members, on: { host: "shell", route: "paste" }, do: { status: 403, says: "no-person" } },
  // Anyone reaches an open Erga, and the gate names nobody. R2 · sure (phase 4: C1)
  { id: "open.none", for: { open: true }, on: { host: "shell" }, do: { forward: "none" } },
  // Members-only, a page with no person signs in, and comes back to where it was. R1, R25 · sure
  {
    id: "shell.page",
    for: { ...members, idp: "oidc" },
    on: { host: "shell", page: true, route: ["app", "signout"] },
    do: { status: 302, goes: "signin" },
  },
  // Anything else with no person is refused: a script can't follow a sign-in, and Access should have stopped it. R1, R25 · sure
  { id: "shell.none", for: members, on: { host: "shell" }, do: { status: 401, says: "sign-in" } },

  // ------------------------------------------------------------ the hand-off's accept host (cross-site)

  // The content site's sign-out, in a hidden frame of the sign-out page: the member cookie and the nonce or mark end,
  // so a shared computer keeps no access after its person signs out. R20 · judgment (phase 4: C13)
  { id: "signout.content", for: cross, on: { host: "accept", route: "signout" }, to: { ends: ["member", "nonce"] }, do: { status: 200 } },
  // A ticket for a person removed since it was signed opens nothing. R16 · judgment (it needs the ticket to carry who)
  {
    id: "accept.denied",
    for: crossMembers,
    at: { denied: true },
    on: { host: "accept", route: "accept", query: "good" },
    to: { ends: ["nonce"] },
    do: { status: 403, says: "removed" },
  },
  // A ticket bound to this browser's nonce gives the member cookie, ends the nonce (so the ticket opens one hand-off),
  // and leaves the mark that stops a loop. R9, R10 · sure
  {
    id: "accept",
    for: crossMembers,
    at: { nonce: "nonce" },
    on: { host: "accept", route: "accept", query: "good" },
    to: { sets: ["member", "mark"], ends: ["nonce"] },
    do: { status: 302, goes: "doc" },
  },
  // A ticket without its nonce (leaked, replayed, another browser's, expired, forged) opens nothing. R9 · sure
  {
    id: "accept.bad",
    for: crossMembers,
    on: { host: "accept", route: "accept" },
    to: { ends: ["nonce"] },
    do: { status: 400, says: "bad-ticket" },
  },

  // ------------------------------------------------------------ a document's content origin

  // A removed person's member cookie stops too. R16 · judgment (it needs the member cookie to carry who it was for)
  {
    id: "member.denied",
    at: { member: true, denied: true },
    on: { host: "content" },
    to: { ends: ["member"] },
    do: { status: 403, says: "removed" },
  },
  // A member cookie says a member is here, and names nobody to Erga. R1 · sure
  { id: "member", at: { member: true }, on: { host: "content" }, do: { forward: "member" } },
  // An open deployment's documents are anyone's to reach, as nobody. R2 · sure
  { id: "open.content", for: { open: true }, on: { host: "content" }, do: { forward: "none" } },
  // Cross-site, a hand-off that just finished but left no member cookie (the browser refused it) shows an error rather
  // than starting again: no loop. R10 · sure
  {
    id: "content.mark",
    for: crossMembers,
    at: { nonce: "mark" },
    on: { host: "content", page: true },
    do: { status: 403, says: "cookies-blocked" },
  },
  // Cross-site, a content page with no member cookie starts the hand-off: a nonce cookie here, then the shell's vouch.
  // R9 · sure
  {
    id: "content.handoff",
    for: crossMembers,
    on: { host: "content", page: true },
    to: { sets: ["nonce"] },
    do: { status: 302, goes: "vouch" },
  },
  // Anything else with no member is refused. Same-site, the content opens in the shell's frame, where no sign-in can
  // run; the shell's next page gives the member cookie again. R1, R25 · sure (phase 4: C10)
  { id: "content.none", for: members, on: { host: "content" }, do: { status: 401, says: "sign-in" } },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE)[number]["id"];
