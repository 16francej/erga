// Gate intent machine (gate-machine-neon-3).
//
// Designed from first principles in Phases 1-3 (pre-Phase-4 baseline frozen before reading gate/),
// then reconciled in Phase 4 ONLY for genuine Spec Errors (see REPORT.md "What Phase 4 Changed").
// Rows where the implementation violates security or liveness intent are intentionally KEPT as
// Code Findings, never weakened to match the code.
//
// Uses the exact Row shape from shared/machine.ts (`id`, `for`, `at`, `on`, `to`, `do`, `when`)
// and preserves every baseline word in dev/machines/VOCABULARY.md without redefining any of them.
//
// Declared vocabulary additions (beyond dev/machines/VOCABULARY.md):
//   for.oauth      boolean (default true in full deployments; false disables MCP OAuth server endpoints)
//   for.health     boolean (true when Config.health is enabled, e.g. Cloudflare Worker deployer probe)
//   at.access      "none" | "good" | "bad"
//                  Cryptographically verified Cloudflare Access JWT (team JWKS, iss, aud, exp).
//                  Kept separate from `at.person` (OIDC shell cookie) to prevent IdP mix-up.
//   at.signin      "none" | "good" | "bad"
//                  Short-lived (10m) HMAC-signed OIDC sign-in cookie (__Host-signin) holding state,
//                  PKCE code_verifier, validated return_to, and issuer name.
//   at.shellMember boolean
//                  Valid unexpired shell-side member cookie (__Host-member, SameSite=None on cross-site;
//                  Domain=<shell> member on same-site) used by cross-site iframe vouch and memberFor.
//   at.hasNonce    boolean
//                  Whether the browser sent any cookie named `nonce` at all (false on accept with a
//                  valid ticket identifies a browser that drops partitioned 3P frame cookies).
//   on.origin      "same" | "cross" | "none"
//                  Request origin relation from Sec-Fetch-Site / Origin for CSRF checks.
//   on.phase       "entry" | "resumed" | "after"
//                  "entry" when request enters gate(); "resumed" after platform fulfills `do.ask`
//                  (body read or OIDC exchange); "after" on response-phase `after()` via x-erga-gate.
//   on.result      "none" | "ok" | "denied" | "unverified" | "bad"
//                  Outcome returned by the platform on `phase: "resumed"` (e.g. OIDC exchange).
//   on.afterAsk    "none" | "code" | "deny" | "token" | "out" | "bad"
//                  What Erga's x-erga-gate header asks on `phase: "after"`.
//   do.headers     readonly ("no-store" | "no-referrer" | "no-frame" | "frame-shell" | "www-authenticate" | "cors")[]
//                  Mandatory response security headers (cache control, Referer suppression,
//                  clickjacking/framing limits, RFC 6750/9728 WWW-Authenticate, CORS).
//   to credentials Added credential names alongside baseline (shell, member, sign-in, nonce, mark,
//                  ticket, code, token, refresh):
//                  - "shell-member": shell-side __Host-member cookie (SameSite=None) for cross-site vouch
//                  - "client":       OAuth 2.1 client_id returned by /oauth/register (RFC 7591)
//
// Declared route kinds (on.route) and their paths:
//   "health"        /api/health (when for.health is true)
//   "public"        /llms.txt, /bridge/install.sh, /bridge/latest.json, /bridge/bridge.js (when for.oauth is true)
//   "sign-in"       /_edge/sign-in
//   "callback"      /_edge/callback
//   "vouch"         /_edge/vouch
//   "accept"        /_edge/accept
//   "sign-out"      /_edge/sign-out (accept host frame cleanup)
//   "metadata"      /.well-known/oauth-protected-resource, /.well-known/oauth-protected-resource/mcp,
//                   /.well-known/oauth-authorization-server
//   "register"      /oauth/register
//   "authorize"     /oauth/authorize
//   "token"         /oauth/token
//   "device"        /oauth/device_authorization, /oauth/device_authorization/poll (POST-only headless CLI)
//   "device-verify" /oauth/device, /oauth/device/done (human browser verification & completion)
//   "app"           all other paths (shell pages/API/MCP/logout/tokens, document content pages, custom sites)

import type { Row } from "../../../../../../shared/machine.ts";

export interface GateSetup {
  readonly open: boolean;
  readonly idp: "oidc" | "access";
  readonly site: "same" | "cross";
  readonly oauth: boolean;
  readonly health: boolean;
}

export interface GateState {
  readonly person: boolean;
  readonly member: boolean;
  readonly shellMember: boolean;
  readonly bearer: "none" | "good" | "bad";
  readonly denied: boolean;
  readonly nonce: "none" | "nonce" | "mark";
  readonly hasNonce: boolean;
  readonly access: "none" | "good" | "bad";
  readonly signin: "none" | "good" | "bad";
}

export type GateRoute =
  | "health"
  | "public"
  | "sign-in"
  | "callback"
  | "vouch"
  | "accept"
  | "sign-out"
  | "metadata"
  | "register"
  | "authorize"
  | "token"
  | "device"
  | "device-verify"
  | "app";

export type GateMethod = "GET" | "HEAD" | "POST" | "OPTIONS" | "OTHER";

export interface GateEvent {
  readonly host: "shell" | "content" | "accept" | "custom" | "other";
  readonly route: GateRoute;
  readonly method: GateMethod;
  readonly page: boolean;
  readonly query: "good" | "bad" | "error" | "none";
  readonly form: "none" | "code" | "refresh" | "register" | "bad";
  readonly origin: "same" | "cross" | "none";
  readonly phase: "entry" | "resumed" | "after";
  readonly result: "none" | "ok" | "denied" | "unverified" | "bad";
  readonly afterAsk: "none" | "code" | "deny" | "token" | "out" | "bad";
}

export type Credential =
  | "shell"
  | "member"
  | "shell-member"
  | "sign-in"
  | "nonce"
  | "mark"
  | "ticket"
  | "code"
  | "token"
  | "refresh"
  | "client";

export interface GateTo {
  readonly sets?: readonly Credential[];
  readonly ends?: readonly Credential[];
  readonly sends?: readonly Credential[];
}

export type HeaderGuard = "no-store" | "no-referrer" | "no-frame" | "frame-shell" | "www-authenticate" | "cors";

export type RedirectTarget = "idp" | "sign-in" | "vouch" | "accept" | "content" | "shell" | "client" | "chooser";

export type AskKind = "body" | "oidc-exchange";

export interface GateDo {
  readonly forward?: "person" | "agent" | "member" | "none";
  readonly status?: number;
  readonly goes?: RedirectTarget;
  readonly says?: string;
  readonly ask?: AskKind;
  readonly headers?: readonly HeaderGuard[];
}

export type GateRow = Row<GateState, GateEvent, GateTo, GateDo, GateSetup>;

export type Confidence = "sure" | "likely" | "judgment";

export interface RowMeta {
  readonly req: readonly string[];
  readonly confidence: Confidence;
}

export const VOCABULARY_ADDITIONS = {
  "for.oauth": "Whether MCP OAuth 2.1 authorization server routes are enabled (Config.oauth).",
  "for.health": "Whether the unauthenticated deployer health path is enabled (Config.health).",
  "at.access": 'Cloudflare Access JWT verification state ("none" | "good" | "bad"), separate from OIDC shell cookie.',
  "at.signin": 'OIDC sign-in cookie verification state ("none" | "good" | "bad"), 10m lifetime, binding state/PKCE/issuer.',
  "at.shellMember": "Valid unexpired shell-side member cookie (__Host-member on cross-site, Domain member on same-site).",
  "at.hasNonce": "Whether any cookie named nonce was sent (distinguishes cookie-dropping browsers on accept).",
  "on.origin": 'Request origin relation ("same" | "cross" | "none") from Sec-Fetch-Site / Origin.',
  "on.phase": 'Gate lifecycle phase ("entry" | "resumed" | "after") covering do.ask and response-phase after().',
  "on.result": 'Platform ask result on phase "resumed" ("none" | "ok" | "denied" | "unverified" | "bad").',
  "on.afterAsk": 'Erga x-erga-gate instruction on phase "after" ("none" | "code" | "deny" | "token" | "out" | "bad").',
  "do.headers": 'Mandatory security headers ("no-store" | "no-referrer" | "no-frame" | "frame-shell" | "www-authenticate" | "cors").',
  "to.shell-member": "Shell-side __Host-member cookie (SameSite=None, HttpOnly, Secure) read by cross-site iframe vouch.",
  "to.client": "OAuth 2.1 client_id returned by /oauth/register (RFC 7591).",
  "route.device-verify": "Human browser RFC 8628 verification/completion routes (/oauth/device, /oauth/device/done).",
  "route.app": "Catch-all application, API, MCP, document, and custom-site paths.",
} as const;

export const ROUTE_PATHS: Record<GateRoute, string> = {
  health: "/api/health (when for.health is true)",
  public: "/llms.txt, /bridge/install.sh, /bridge/latest.json, /bridge/bridge.js (when for.oauth is true)",
  "sign-in": "/_edge/sign-in",
  callback: "/_edge/callback",
  vouch: "/_edge/vouch",
  accept: "/_edge/accept",
  "sign-out": "/_edge/sign-out (accept host frame cleanup)",
  metadata: "/.well-known/oauth-protected-resource, /.well-known/oauth-protected-resource/mcp, /.well-known/oauth-authorization-server",
  register: "/oauth/register",
  authorize: "/oauth/authorize",
  token: "/oauth/token",
  device: "/oauth/device_authorization, /oauth/device_authorization/poll",
  "device-verify": "/oauth/device, /oauth/device/done",
  app: "all other paths (shell pages/API/MCP/logout/tokens, content documents, custom sites)",
};

export const GATE_ROWS = [
  // ---------------------------------------------------------------- Group 0: Response-phase after() (x-erga-gate)

  // Ignore response-phase after() instructions on any host other than shell, or when no ask header is present. [R13, R20 | sure]
  {
    id: "after.ignore.non-shell",
    on: { host: ["content", "accept", "custom", "other"], phase: "after" },
    do: { says: "noop" },
  },

  // Ignore response-phase after() when Erga asked nothing. [R20 | sure]
  {
    id: "after.ignore.none",
    on: { host: "shell", phase: "after", afterAsk: "none" },
    do: { says: "noop" },
  },

  // End shell and domain-scoped member cookies in same-site mode when Erga asks "out". [R12 | sure]
  {
    id: "after.out.same",
    for: { site: "same" },
    on: { host: "shell", phase: "after", afterAsk: "out" },
    to: { ends: ["shell", "member"] },
    do: { says: "out" },
  },

  // End shell and __Host-member cookies in cross-site mode when Erga asks "out". [R12 | sure]
  {
    id: "after.out.cross",
    for: { site: "cross" },
    on: { host: "shell", phase: "after", afterAsk: "out" },
    to: { ends: ["shell", "shell-member"] },
    do: { says: "out" },
  },

  // Block agents (or bad bearer) from minting codes, denials, or pasted tokens via after(). [R8, R20 | sure]
  {
    id: "after.no-agent",
    at: { bearer: ["good", "bad"] },
    on: { host: "shell", phase: "after", afterAsk: ["code", "deny", "token", "bad"] },
    do: { says: "noop" },
  },

  // Mint a 60s signed authorization code on POST /oauth/authorize for an authenticated non-denied OIDC person. [R20, R25 | sure]
  {
    id: "after.code.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", phase: "after", afterAsk: "code" },
    when: "grant ID is valid base64url (<=64 chars) and authorize query (client, allowed redirect_uri, PKCE S256) is valid",
    to: { sends: ["code"] },
    do: { status: 302, goes: "client", headers: ["no-store", "no-referrer"] },
  },

  // Mint a 60s signed authorization code on POST /oauth/authorize for an authenticated non-denied Access person. [R11, R20, R25 | sure]
  {
    id: "after.code.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", phase: "after", afterAsk: "code" },
    when: "grant ID is valid base64url (<=64 chars) and authorize query (client, allowed redirect_uri, PKCE S256) is valid",
    to: { sends: ["code"] },
    do: { status: 302, goes: "client", headers: ["no-store", "no-referrer"] },
  },

  // Redirect back to the validated client redirect_uri with access_denied on POST /oauth/authorize deny (OIDC). [R20 | sure]
  {
    id: "after.deny.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", phase: "after", afterAsk: "deny" },
    do: { status: 302, goes: "client", says: "access_denied", headers: ["no-store", "no-referrer"] },
  },

  // Redirect back to the validated client redirect_uri with access_denied on POST /oauth/authorize deny (Access). [R11, R20 | sure]
  {
    id: "after.deny.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", method: "POST", query: "good", phase: "after", afterAsk: "deny" },
    do: { status: 302, goes: "client", says: "access_denied", headers: ["no-store", "no-referrer"] },
  },

  // Mint a pasted agent token (capped at grantDays) in x-erga-token on a non-denied OIDC person's POST. [R20, R24 | sure]
  {
    id: "after.token.oidc",
    for: { idp: "oidc" },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell", method: "POST", phase: "after", afterAsk: "token" },
    when: "grant ID is valid base64url (<=64 chars) and requested end timestamp is in the future",
    to: { sends: ["token"] },
    do: { says: "token", headers: ["no-store", "no-referrer"] },
  },

  // Mint a pasted agent token (capped at grantDays) in x-erga-token on a non-denied Access person's POST. [R11, R20, R24 | sure]
  {
    id: "after.token.access",
    for: { idp: "access" },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell", method: "POST", phase: "after", afterAsk: "token" },
    when: "grant ID is valid base64url (<=64 chars) and requested end timestamp is in the future",
    to: { sends: ["token"] },
    do: { says: "token", headers: ["no-store", "no-referrer"] },
  },

  // Ignore any other invalid, unauthenticated, denied, non-POST, or malformed after() instruction. [R20, R23 | sure]
  {
    id: "after.ignore.other",
    on: { host: "shell", phase: "after" },
    do: { says: "noop" },
  },

  // ---------------------------------------------------------------- Group 1: Universal host, health & custom domain guards

  // Reject any request whose Host header is not a configured shell, content, accept, or custom host (fail closed). [R1 | sure]
  {
    id: "host.other",
    on: { host: "other" },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Reject gate-only /_edge/* paths on published custom domains so edge endpoints never leak there. [R3, R11 | sure]
  {
    id: "host.custom.edge",
    on: { host: "custom", route: ["sign-in", "callback", "vouch", "accept", "sign-out"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Always forward published custom domains publicly as nobody, stripping any credentials or identity headers. [R3 | sure]
  {
    id: "host.custom",
    on: { host: "custom" },
    do: { forward: "none" },
  },

  // Allow unauthenticated GET health probes on shell as nobody whenever Config.health is enabled. [R2 | sure]
  {
    id: "shell.health",
    for: { health: true },
    on: { host: "shell", route: "health", method: "GET" },
    do: { forward: "none" },
  },

  // ---------------------------------------------------------------- Group 2: Dedicated accept host (cross-site handoff & sign-out)

  // Disable the accept host completely in same-site deployments where no cross-site handoff exists. [R14 | sure]
  {
    id: "accept.same.disabled",
    for: { site: "same" },
    on: { host: "accept" },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Reject non-GET methods on the accept host. [R17 | sure]
  {
    id: "accept.method",
    for: { site: "cross" },
    on: { host: "accept", method: ["HEAD", "POST", "OPTIONS", "OTHER"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Clear cross-site content member and nonce/mark cookies in open mode when sign-out's hidden frame loads. [R12 | sure]
  {
    id: "accept.signout.open",
    for: { open: true, site: "cross" },
    on: { host: "accept", route: "sign-out", method: "GET" },
    to: { ends: ["member", "nonce", "mark"] },
    do: { status: 200, says: "ok", headers: ["no-store", "no-referrer"] },
  },

  // Clear cross-site content member and nonce/mark cookies in SSO mode only for a browser holding a valid member cookie. [R12 | sure]
  {
    id: "accept.signout.member",
    for: { open: false, site: "cross" },
    at: { member: true },
    on: { host: "accept", route: "sign-out", method: "GET" },
    to: { ends: ["member", "nonce", "mark"] },
    do: { status: 200, says: "ok", headers: ["no-store", "no-referrer"] },
  },

  // Reject cross-site sign-out cleanup on accept host when no valid member cookie is presented in SSO mode. [R12 | sure]
  {
    id: "accept.signout.unauth",
    for: { open: false, site: "cross" },
    at: { member: false },
    on: { host: "accept", route: "sign-out", method: "GET" },
    do: { status: 401, says: "unauthorized", headers: ["no-store"] },
  },

  // Never serve document content or any non-accept/sign-out route on the dedicated accept host. [R17 | sure]
  {
    id: "accept.route.other",
    for: { site: "cross" },
    on: {
      host: "accept",
      route: [
        "health",
        "public",
        "sign-in",
        "callback",
        "vouch",
        "metadata",
        "register",
        "authorize",
        "token",
        "device",
        "device-verify",
        "app",
      ],
    },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Refuse a handoff ticket whose subject was added to the deny list before accept completed. [R17, R23 | likely]
  {
    id: "accept.denied",
    for: { site: "cross" },
    at: { denied: true },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    to: { ends: ["member", "nonce"] },
    do: { status: 403, says: "denied", headers: ["no-store", "no-referrer"] },
  },

  // Complete cross-site handoff: bind signed ticket nonce to signed cookie nonce, set partitioned member + 20s mark, hop to bound content URL. [R17, R25 | sure]
  {
    id: "accept.ok",
    for: { site: "cross" },
    at: { nonce: "nonce", hasNonce: true, denied: false },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    when: "ticket is unexpired, sha256(signed nonce cookie) equals ticket nonce hash, no mark cookie is present, and bound target is on content",
    to: { sets: ["member", "mark"], ends: ["nonce"] },
    do: { status: 200, goes: "content", headers: ["no-store", "no-referrer", "frame-shell"] },
  },

  // Reject ticket replay after handoff already completed (mark present) without clearing the 20s loop-breaking mark. [R17 | sure]
  {
    id: "accept.replayed",
    for: { site: "cross" },
    at: { nonce: "mark" },
    on: { host: "accept", route: "accept", method: "GET" },
    do: { status: 400, says: "bad_request", headers: ["no-store", "no-referrer"] },
  },

  // Show the unsupported-browser page when a valid ticket arrives with zero nonce cookies (browser dropped partitioned 3P frame cookies). [R15, R17 | sure]
  {
    id: "accept.unsupported",
    for: { site: "cross" },
    at: { nonce: "none", hasNonce: false, denied: false },
    on: { host: "accept", route: "accept", method: "GET", query: "good" },
    do: { status: 400, says: "unsupported", headers: ["no-store", "no-referrer", "frame-shell"] },
  },

  // Reject any other accept attempt (missing/forged/expired ticket, wrong nonce cookie, invalid target) without setting member. [R17 | sure]
  {
    id: "accept.reject",
    for: { site: "cross" },
    on: { host: "accept", route: "accept", method: "GET" },
    do: { status: 400, says: "bad_request", headers: ["no-store", "no-referrer"] },
  },

  // ---------------------------------------------------------------- Group 3: Content host (untrusted document origins)

  // Reject /_edge/* paths on content hosts so documents never share edge endpoints. [R13, R17 | sure]
  {
    id: "content.edge.disabled",
    on: { host: "content", route: ["sign-in", "callback", "vouch", "accept", "sign-out"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Refuse a member cookie on content if its subject is on the deny list, and clear it. [R23 | judgment]
  {
    id: "content.denied",
    at: { member: true, denied: true },
    on: { host: "content" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // Forward content requests carrying a valid member cookie strictly as unnamed member (never person or agent). [R13, R14, R15 | sure]
  {
    id: "content.member",
    at: { member: true, denied: false },
    on: { host: "content" },
    do: { forward: "member" },
  },

  // Forward unauthenticated content requests in open deployments as nobody (no handoff needed). [R4 | sure]
  {
    id: "content.open",
    for: { open: true },
    at: { member: false },
    on: { host: "content" },
    do: { forward: "none" },
  },

  // Stop cross-site redirect loops when handoff just finished (signed 20s mark present) yet member cookie did not stick. [R15 | sure]
  {
    id: "content.cross.marked",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: "mark" },
    on: { host: "content", method: "GET", page: true },
    do: { status: 401, says: "unsupported", headers: ["no-store", "frame-shell"] },
  },

  // Start cross-site handoff for an unauthenticated page load on content: set partitioned 2m nonce cookie and hop to shell vouch with sha256(nonce). [R15, R25 | sure]
  {
    id: "content.cross.handoff",
    for: { open: false, site: "cross" },
    at: { member: false, nonce: ["none", "nonce"] },
    on: { host: "content", method: "GET", page: true },
    to: { sets: ["nonce"], sends: ["nonce"] },
    do: { status: 200, goes: "vouch", headers: ["no-store", "no-referrer", "frame-shell"] },
  },

  // Reject same-site content loads lacking a member cookie, and non-page/non-GET/bearer requests on cross-site content. [R8, R14, R15 | sure]
  {
    id: "content.unauth",
    for: { open: false },
    at: { member: false },
    on: { host: "content" },
    do: { status: 401, says: "unauthorized", headers: ["no-store"] },
  },

  // ---------------------------------------------------------------- Group 4: Shell OAuth 2.1 agent endpoints (when for.oauth is true)

  // Serve OAuth 2.1 protected-resource and authorization-server discovery metadata unauthenticated for GET/HEAD. [R18 | sure]
  {
    id: "oauth.metadata",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["GET", "HEAD"] },
    do: { status: 200, says: "metadata", headers: ["cors"] },
  },

  // Reject non-GET/HEAD methods on OAuth discovery metadata endpoints. [R18 | likely]
  {
    id: "oauth.metadata.method",
    for: { oauth: true },
    on: { host: "shell", route: "metadata", method: ["POST", "OPTIONS", "OTHER"] },
    do: { status: 405, says: "method_not_allowed" },
  },

  // Answer CORS preflight OPTIONS on /oauth/register. [R19 | sure]
  {
    id: "oauth.register.options",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "OPTIONS" },
    do: { status: 204, says: "ok", headers: ["no-store", "cors"] },
  },

  // Reject methods other than POST and OPTIONS on /oauth/register. [R19 | sure]
  {
    id: "oauth.register.method",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: ["GET", "HEAD", "OTHER"] },
    do: { status: 405, says: "method_not_allowed", headers: ["no-store"] },
  },

  // Ask the platform to read the JSON body of POST /oauth/register into x-erga-form. [R19 | sure]
  {
    id: "oauth.register.ask",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", phase: "entry" },
    do: { ask: "body" },
  },

  // Issue a client_id for a valid public-client dynamic registration whose redirect_uris are all allowlisted (loopback, known MCP apps, or Config.redirects). [R19 | sure]
  {
    id: "oauth.register.ok",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", phase: "resumed", form: "register" },
    when: "1..10 redirect_uris all match allowlist with no # fragment, and token_endpoint_auth_method is absent or none",
    to: { sends: ["client"] },
    do: { status: 201, says: "registered", headers: ["no-store", "cors"] },
  },

  // Reject malformed JSON, disallowed redirect_uris, or confidential client auth methods on /oauth/register. [R19 | sure]
  {
    id: "oauth.register.bad",
    for: { oauth: true },
    on: { host: "shell", route: "register", method: "POST", phase: "resumed" },
    do: { status: 400, says: "invalid_request", headers: ["no-store", "cors"] },
  },

  // Answer CORS preflight OPTIONS on /oauth/token. [R22 | sure]
  {
    id: "oauth.token.options",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "OPTIONS" },
    do: { status: 204, says: "ok", headers: ["no-store", "cors"] },
  },

  // Reject non-POST/OPTIONS methods on /oauth/token so codes and refresh tokens never appear in URLs. [R22 | sure]
  {
    id: "oauth.token.method",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: ["GET", "HEAD", "OTHER"] },
    do: { status: 405, says: "method_not_allowed", headers: ["no-store"] },
  },

  // Ask the platform to read the form body of POST /oauth/token into x-erga-form. [R22 | sure]
  {
    id: "oauth.token.ask",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", phase: "entry" },
    do: { ask: "body" },
  },

  // Refuse token exchange or refresh when the grant's person is on the deny list. [R22, R23 | sure]
  {
    id: "oauth.token.denied",
    for: { oauth: true },
    at: { denied: true },
    on: { host: "shell", route: "token", method: "POST", phase: "resumed", form: ["code", "refresh"] },
    do: { status: 400, says: "invalid_grant", headers: ["no-store"] },
  },

  // Exchange a valid 60s code with matching client_id, redirect_uri, and S256 PKCE verifier for a 1h token (tagged with exchange mark x) and 30d refresh grant. [R22, R24 | sure]
  {
    id: "oauth.token.code",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", phase: "resumed", form: "code" },
    when: "code is valid, unexpired, grant not ended, client_id and redirect_uri match, and S256(code_verifier) matches code_challenge",
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "tokens", headers: ["no-store"] },
  },

  // Exchange a valid unexpired refresh grant matching client_id for a fresh 1h token (capped at grant end u) preserving exchange mark x. [R22, R24 | sure]
  {
    id: "oauth.token.refresh",
    for: { oauth: true },
    at: { denied: false },
    on: { host: "shell", route: "token", method: "POST", phase: "resumed", form: "refresh" },
    when: "refresh token is valid, unexpired, purpose is r, client_id matches, and grant end u > now",
    to: { sends: ["token", "refresh"] },
    do: { status: 200, says: "tokens", headers: ["no-store"] },
  },

  // Reject any invalid token grant, PKCE failure, client/redirect mismatch, wrong credential kind, or unsupported grant_type. [R22, R24 | sure]
  {
    id: "oauth.token.bad",
    for: { oauth: true },
    on: { host: "shell", route: "token", method: "POST", phase: "resumed" },
    do: { status: 400, says: "invalid_grant", headers: ["no-store"] },
  },

  // ---------------------------------------------------------------- Group 5: Shell gate-owned /_edge/* routes

  // Never serve /_edge/accept or /_edge/sign-out on the shell host. [R17 | sure]
  {
    id: "shell.edge.wrong-host",
    on: { host: "shell", route: ["accept", "sign-out"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Disable OIDC /_edge/sign-in and /_edge/callback under Cloudflare Access (IdP isolation). [R11 | sure]
  {
    id: "access.oidc.disabled",
    for: { idp: "access" },
    on: { host: "shell", route: ["sign-in", "callback"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Disable /_edge/vouch in same-site deployments where no cross-site handoff exists. [R14 | sure]
  {
    id: "vouch.same.disabled",
    for: { site: "same" },
    on: { host: "shell", route: "vouch" },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Reject non-GET methods on shell /_edge/* routes. [R9, R10, R16 | sure]
  {
    id: "shell.edge.method",
    on: { host: "shell", route: ["sign-in", "callback", "vouch"], method: ["HEAD", "POST", "OPTIONS", "OTHER"] },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // Start OIDC sign-in: mint 10m host-only __Host-signin cookie (state, PKCE verifier, safe local next, issuer) and redirect to IdP. [R9 | sure]
  {
    id: "oidc.signin.start",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET", query: ["good", "none"] },
    when: "configured IdP matches query.idp (or sole configured IdP); next is sanitized to safe local shell path",
    to: { sets: ["sign-in"] },
    do: { status: 302, goes: "idp", headers: ["no-store", "no-referrer"] },
  },

  // Reject OIDC sign-in requests naming an unknown or missing IdP when multiple IdPs exist. [R9 | sure]
  {
    id: "oidc.signin.unknown-idp",
    for: { idp: "oidc" },
    on: { host: "shell", route: "sign-in", method: "GET" },
    do: { status: 404, says: "not_found", headers: ["no-store"] },
  },

  // On OIDC callback cancel/error in open mode (has chooser), clear sign-in cookie and return to chooser with canceled flag. [R10 | sure]
  {
    id: "oidc.callback.error.open",
    for: { open: true, idp: "oidc" },
    at: { signin: "good" },
    on: { host: "shell", route: "callback", method: "GET", phase: "entry", query: "error" },
    when: "query state equals sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 302, goes: "chooser", headers: ["no-store", "no-referrer"] },
  },

  // On OIDC callback cancel/error in SSO mode (no chooser), clear sign-in cookie and return terminal 403 so browser never loops to IdP. [R10, P12 | sure]
  {
    id: "oidc.callback.error.sso",
    for: { open: false, idp: "oidc" },
    at: { signin: "good" },
    on: { host: "shell", route: "callback", method: "GET", phase: "entry", query: "error" },
    when: "query state equals sign-in cookie state",
    to: { ends: ["sign-in"] },
    do: { status: 403, says: "access_denied", headers: ["no-store", "no-referrer"] },
  },

  // Verify browser-bound sign-in cookie state before asking the platform to exchange the OIDC code with PKCE verifier. [R10 | sure]
  {
    id: "oidc.callback.ask",
    for: { idp: "oidc" },
    at: { signin: "good" },
    on: { host: "shell", route: "callback", method: "GET", phase: "entry", query: "good" },
    when: "query state equals sign-in cookie state and RFC 9207 iss (if present) matches configured IdP",
    do: { ask: "oidc-exchange" },
  },

  // Reject OIDC callbacks with missing, expired, forged, or mismatched sign-in cookie/state (Login CSRF & mix-up defense) and clear cookie. [R10 | sure]
  {
    id: "oidc.callback.reject",
    for: { idp: "oidc" },
    on: { host: "shell", route: "callback", method: "GET", phase: "entry" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "bad_request", headers: ["no-store", "no-referrer"] },
  },

  // Block sign-in completion for a denied person in same-site mode, clearing sign-in, shell, and member cookies. [R10, R23 | sure]
  {
    id: "oidc.callback.denied.same",
    for: { idp: "oidc", site: "same" },
    at: { signin: "good", denied: true },
    on: { host: "shell", route: "callback", method: "GET", phase: "resumed", result: "ok" },
    to: { ends: ["sign-in", "shell", "member"] },
    do: { status: 403, says: "denied", headers: ["no-store", "no-referrer"] },
  },

  // Block sign-in completion for a denied person in cross-site mode, clearing sign-in, shell, and __Host-member cookies. [R10, R23 | sure]
  {
    id: "oidc.callback.denied.cross",
    for: { idp: "oidc", site: "cross" },
    at: { signin: "good", denied: true },
    on: { host: "shell", route: "callback", method: "GET", phase: "resumed", result: "ok" },
    to: { ends: ["sign-in", "shell", "shell-member"] },
    do: { status: 403, says: "denied", headers: ["no-store", "no-referrer"] },
  },

  // Complete same-site OIDC sign-in: re-verify state cookie & issuer, clear sign-in, mint host-only shell + domain member, redirect to local next. [R10, R13, R14 | sure]
  {
    id: "oidc.callback.ok.same",
    for: { idp: "oidc", site: "same" },
    at: { signin: "good", denied: false },
    on: { host: "shell", route: "callback", method: "GET", phase: "resumed", result: "ok" },
    when: "state cookie still matches query state, identity provider matches state.p, and identity sub is non-empty",
    to: { sets: ["shell", "member"], ends: ["sign-in"] },
    do: { status: 302, goes: "shell", headers: ["no-store", "no-referrer"] },
  },

  // Complete cross-site OIDC sign-in: re-verify state cookie & issuer, clear sign-in, mint host-only shell + __Host-member, redirect to local next. [R10, R13 | sure]
  {
    id: "oidc.callback.ok.cross",
    for: { idp: "oidc", site: "cross" },
    at: { signin: "good", denied: false },
    on: { host: "shell", route: "callback", method: "GET", phase: "resumed", result: "ok" },
    when: "state cookie still matches query state, identity provider matches state.p, and identity sub is non-empty",
    to: { sets: ["shell", "shell-member"], ends: ["sign-in"] },
    do: { status: 302, goes: "shell", headers: ["no-store", "no-referrer"] },
  },

  // Reject failed, unverified, or state-mismatched OIDC exchanges on resume and clear sign-in cookie. [R10 | sure]
  {
    id: "oidc.callback.failed",
    for: { idp: "oidc" },
    on: { host: "shell", route: "callback", method: "GET", phase: "resumed" },
    to: { ends: ["sign-in"] },
    do: { status: 400, says: "bad_request", headers: ["no-store", "no-referrer"] },
  },

  // ---- vouch (cross-site only)

  // Block any agent Bearer header on vouch so agents never mint browser handoff tickets. [R8, R16 | sure]
  {
    id: "vouch.no-bearer",
    for: { site: "cross" },
    at: { bearer: ["good", "bad"] },
    on: { host: "shell", route: "vouch", method: "GET" },
    do: { status: 403, says: "forbidden", headers: ["no-store"] },
  },

  // Block a denied person at vouch and clear __Host-member so removed people cannot mint new content tickets. [R16, R23 | sure]
  {
    id: "vouch.denied",
    for: { site: "cross" },
    at: { shellMember: true, bearer: "none", denied: true },
    on: { host: "shell", route: "vouch", method: "GET" },
    to: { ends: ["shell-member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // Redirect an unauthenticated OIDC page at vouch (missing __Host-member) to sign-in without revealing query validation. [R9, R16 | sure]
  {
    id: "vouch.unauth.oidc.page",
    for: { idp: "oidc", site: "cross" },
    at: { shellMember: false, bearer: "none" },
    on: { host: "shell", route: "vouch", method: "GET", page: true },
    do: { status: 302, goes: "sign-in", headers: ["no-store", "no-referrer"] },
  },

  // Reject unauthenticated non-page vouch requests under OIDC with 401. [R16 | sure]
  {
    id: "vouch.unauth.oidc.api",
    for: { idp: "oidc", site: "cross" },
    at: { shellMember: false, bearer: "none" },
    on: { host: "shell", route: "vouch", method: "GET", page: false },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Fail closed with 401 when vouch lacks __Host-member under Cloudflare Access (Access Bypass path). [R11, R16 | sure]
  {
    id: "vouch.unauth.access",
    for: { idp: "access", site: "cross" },
    at: { shellMember: false, bearer: "none" },
    on: { host: "shell", route: "vouch", method: "GET" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Mint a 60s signed handoff ticket (bound to nonce hash, target content URL, and member expiry) and hop to accept host. [R16, R25 | sure]
  {
    id: "vouch.ok",
    for: { site: "cross" },
    at: { shellMember: true, bearer: "none", denied: false },
    on: { host: "shell", route: "vouch", method: "GET", query: "good" },
    when: "n is 43-char base64url and back is a valid content origin URL (never accept host or external site)",
    to: { sends: ["ticket"] },
    do: { status: 200, goes: "accept", headers: ["no-store", "no-referrer", "frame-shell"] },
  },

  // Reject vouch requests with missing/malformed nonce hash or untrusted back URL. [R16 | sure]
  {
    id: "vouch.bad",
    for: { site: "cross" },
    at: { shellMember: true, bearer: "none", denied: false },
    on: { host: "shell", route: "vouch", method: "GET" },
    do: { status: 400, says: "bad_request", headers: ["no-store"] },
  },

  // ---------------------------------------------------------------- Group 6: Shell pass() routes (authorize, device, public, app)

  // Reject any invalid, expired, or wrong-kind Bearer header with 401 WWW-Authenticate; never fall back to cookies or redirect. [R7 | sure]
  {
    id: "shell.bearer.bad",
    at: { bearer: "bad" },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Reject a valid agent Bearer token if its authorizing person is on the deny list. [R7, R23 | sure]
  {
    id: "shell.bearer.denied",
    at: { bearer: "good", denied: true },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Block an agent carrying a valid Bearer token from accessing human-only /oauth/authorize or /oauth/device* routes. [R8, R20, R21 | sure]
  {
    id: "shell.agent.no-approve",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: ["authorize", "device-verify"] },
    do: { status: 403, says: "forbidden", headers: ["no-store"] },
  },

  // Block a denied OIDC person on shell routes in same-site mode, clearing shell and member cookies without looping. [R23 | sure]
  {
    id: "shell.person.denied.same",
    for: { idp: "oidc", site: "same" },
    at: { person: true, bearer: "none", denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // Block a denied OIDC person on shell routes in cross-site mode, clearing shell and __Host-member cookies without looping. [R23 | sure]
  {
    id: "shell.person.denied.cross",
    for: { idp: "oidc", site: "cross" },
    at: { person: true, bearer: "none", denied: true },
    on: { host: "shell" },
    to: { ends: ["shell", "shell-member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // Block a denied Cloudflare Access person on shell routes in same-site mode, clearing member cookie. [R11, R23 | sure]
  {
    id: "shell.access.denied.same",
    for: { idp: "access", site: "same" },
    at: { access: "good", bearer: "none", denied: true },
    on: { host: "shell" },
    to: { ends: ["member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // Block a denied Cloudflare Access person on shell routes in cross-site mode, clearing __Host-member cookie. [R11, R23 | sure]
  {
    id: "shell.access.denied.cross",
    for: { idp: "access", site: "cross" },
    at: { access: "good", bearer: "none", denied: true },
    on: { host: "shell" },
    to: { ends: ["shell-member"] },
    do: { status: 403, says: "denied", headers: ["no-store"] },
  },

  // ---- /oauth/authorize (when for.oauth is true; person-only & parameter-validated before forwarding to Erga)

  // Redirect unauthenticated OIDC page loads at /oauth/authorize to sign-in (or chooser in open mode). [R9, R20 | sure]
  {
    id: "authorize.unauth.oidc.page",
    for: { idp: "oidc", oauth: true },
    at: { person: false, bearer: "none" },
    on: { host: "shell", route: "authorize", method: "GET", page: true },
    do: { status: 302, goes: "sign-in", headers: ["no-store", "no-referrer"] },
  },

  // Reject unauthenticated non-page/non-GET requests at /oauth/authorize under OIDC with 401. [R20 | sure]
  {
    id: "authorize.unauth.oidc.api",
    for: { idp: "oidc", oauth: true },
    at: { person: false, bearer: "none" },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Fail closed with 401 when an unauthenticated request reaches /oauth/authorize under Cloudflare Access. [R11, R20 | sure]
  {
    id: "authorize.unauth.access",
    for: { idp: "access", oauth: true },
    at: { access: ["none", "bad"], bearer: "none" },
    on: { host: "shell", route: "authorize" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Forward a valid /oauth/authorize request for a signed-in OIDC person to Erga's consent handler. [R20 | sure]
  {
    id: "authorize.ok.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", query: "good" },
    when: "response_type is code, client_id <=200 chars, redirect_uri is allowlisted with no #, and PKCE S256 challenge is 43-char base64url",
    do: { forward: "person" },
  },

  // Forward a valid /oauth/authorize request for a signed-in Access person to Erga's consent handler. [R11, R20 | sure]
  {
    id: "authorize.ok.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell", route: "authorize", query: "good" },
    when: "response_type is code, client_id <=200 chars, redirect_uri is allowlisted with no #, and PKCE S256 challenge is 43-char base64url",
    do: { forward: "person" },
  },

  // Reject /oauth/authorize with invalid response_type, disallowed redirect_uri, or missing/plain PKCE directly (never redirect). [R20 | sure]
  {
    id: "authorize.bad",
    for: { oauth: true },
    at: { bearer: "none", denied: false },
    on: { host: "shell", route: "authorize" },
    do: { status: 400, says: "invalid_request", headers: ["no-store"] },
  },

  // ---- RFC 8628 headless device initiation & polling, plus public cold-agent bootstrap files (when for.oauth is true)

  // Forward POST /oauth/device_authorization and /poll as nobody so headless machines can initiate and poll device sign-in. [R21 | sure]
  {
    id: "device.post.open",
    for: { oauth: true },
    on: { host: "shell", route: "device", method: "POST" },
    do: { forward: "none" },
  },

  // Forward GET /llms.txt and /bridge/* publicly (preserving caller if authenticated) so cold agents can discover and install the bridge. [R5 | sure]
  {
    id: "shell.public.agent",
    for: { oauth: true },
    at: { bearer: "good", denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "agent" },
  },

  // Forward GET /llms.txt and /bridge/* for an authenticated OIDC person. [R5 | sure]
  {
    id: "shell.public.person.oidc",
    for: { idp: "oidc", oauth: true },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "person" },
  },

  // Forward GET /llms.txt and /bridge/* for an authenticated Access person. [R5, R11 | sure]
  {
    id: "shell.public.person.access",
    for: { idp: "access", oauth: true },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "person" },
  },

  // Forward unauthenticated GET /llms.txt and /bridge/* as nobody even in SSO mode. [R5 | sure]
  {
    id: "shell.public.open",
    for: { oauth: true },
    at: { bearer: "none" },
    on: { host: "shell", route: "public", method: "GET" },
    do: { forward: "none" },
  },

  // ---- Authenticated & unauthenticated shell app/API/MCP/device-verify routes (and oauth:false fallbacks)

  // Forward requests with a valid non-denied agent Bearer token strictly as agent (never person, even with cookies). [R6, R7 | sure]
  {
    id: "shell.bearer.ok",
    at: { bearer: "good", denied: false },
    on: { host: "shell" },
    do: { forward: "agent" },
  },

  // Forward an OIDC person's page load and lazily restore domain member cookie when missing (same-site memberFor). [R6, R14 | sure]
  {
    id: "shell.person.page.restore.same",
    for: { idp: "oidc", site: "same" },
    at: { person: true, shellMember: false, bearer: "none", denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Forward an OIDC person's page load and lazily restore __Host-member cookie when missing (cross-site memberFor). [R6, R15 | sure]
  {
    id: "shell.person.page.restore.cross",
    for: { idp: "oidc", site: "cross" },
    at: { person: true, shellMember: false, bearer: "none", denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["shell-member"] },
    do: { forward: "person" },
  },

  // Forward an Access person's page load and mint/restore domain member cookie when missing (same-site memberFor). [R6, R11, R14 | sure]
  {
    id: "shell.access.page.restore.same",
    for: { idp: "access", site: "same" },
    at: { access: "good", shellMember: false, bearer: "none", denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["member"] },
    do: { forward: "person" },
  },

  // Forward an Access person's page load and mint/restore __Host-member cookie when missing (cross-site memberFor). [R6, R11, R15 | sure]
  {
    id: "shell.access.page.restore.cross",
    for: { idp: "access", site: "cross" },
    at: { access: "good", shellMember: false, bearer: "none", denied: false },
    on: { host: "shell", method: "GET", page: true },
    to: { sets: ["shell-member"] },
    do: { forward: "person" },
  },

  // Forward all other authenticated non-denied OIDC shell requests as person without re-setting member cookies. [R6 | sure]
  {
    id: "shell.person.ok",
    for: { idp: "oidc" },
    at: { person: true, bearer: "none", denied: false },
    on: { host: "shell" },
    do: { forward: "person" },
  },

  // Forward all other authenticated non-denied Access shell requests as person without re-setting member cookies. [R6, R11 | sure]
  {
    id: "shell.access.ok",
    for: { idp: "access" },
    at: { access: "good", bearer: "none", denied: false },
    on: { host: "shell" },
    do: { forward: "person" },
  },

  // Forward unauthenticated shell requests in open deployments as nobody so Erga serves public pages and its sign-in chooser. [R4 | sure]
  {
    id: "shell.unauth.open",
    for: { open: true },
    at: { bearer: "none" },
    on: { host: "shell" },
    do: { forward: "none" },
  },

  // Redirect unauthenticated browser page loads on shell in OIDC SSO mode to /_edge/sign-in?next=... [R6, R9 | sure]
  {
    id: "shell.unauth.oidc.page",
    for: { open: false, idp: "oidc" },
    at: { person: false, bearer: "none" },
    on: { host: "shell", method: "GET", page: true },
    do: { status: 302, goes: "sign-in", headers: ["no-store", "no-referrer"] },
  },

  // Return 401 WWW-Authenticate for unauthenticated non-page or non-GET shell requests in OIDC SSO mode. [R6 | sure]
  {
    id: "shell.unauth.oidc.api",
    for: { open: false, idp: "oidc" },
    at: { person: false, bearer: "none" },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },

  // Fail closed with 401 WWW-Authenticate when an unauthenticated shell request reaches the gate under Cloudflare Access. [R6, R11 | sure]
  {
    id: "shell.unauth.access",
    for: { open: false, idp: "access" },
    at: { access: ["none", "bad"], bearer: "none" },
    on: { host: "shell" },
    do: { status: 401, says: "unauthorized", headers: ["no-store", "www-authenticate"] },
  },
] as const satisfies readonly GateRow[];

export type GateRowId = (typeof GATE_ROWS)[number]["id"];

export { ROW_META } from "./meta.ts";
